use std::{
    future::poll_fn,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use lazoo_protocol::{
    AuthorityMode, CancelTurnParams, ConversationDetail, ConversationListParams,
    ConversationShowParams, CreateConversationParams, EmployeeAvailability, JsonRpcRequest,
    MessageSender, RenameConversationParams, RetryTurnParams, RpcError, SessionLifecycleState,
    SubmitTurnParams, TaskState, TurnListParams, TurnMutationResult, TurnShowParams, TurnState,
};
use lazoo_providers::{
    AdapterFuture, PermissionDecision, PermissionRequest, ProviderError, ProviderEvent,
    ProviderKind, ToolCall, ToolResult, TurnEventObserver, TurnRequest,
};
use lazoo_store::{
    BeginTurnSubmissionInput, BindPendingNativeSessionInput, CreateConversationInput,
    FailRecordedRootTurnBeforeProviderInput, FailTurnInput, FinishTurnCancelInput,
    MarkTurnUncertainInput, ObserveTurnInput, RecordTurnInput, RenameConversationInput,
    RequestTurnCancelInput, RetryTurnInput, StoreError,
};
use serde_json::{Value, json};
use tokio::time::{Duration, sleep};
use uuid::Uuid;

use super::{
    App, LiveTurn, ProviderIoState, incident::incident_code_for_provider_error, to_value,
    truncate_utf8,
};

struct AppTurnObserver {
    app: App,
    turn_id: Uuid,
    ordinal: AtomicU64,
    raw_frames: Mutex<RawFrameCapture>,
}

/// The adapter-redacted raw payloads of one live turn, kept until the turn ends. The buffer is
/// bounded by the inherited policy cap, so a long turn holds no more than its archive could keep.
struct RawFrameCapture {
    /// `None` when retention is off or the turn is an internal summary: nothing is kept.
    cap: Option<u64>,
    bytes: u64,
    frames: Vec<Value>,
    dropped: u64,
}

impl RawFrameCapture {
    fn push(&mut self, kind: &str, raw: Option<Value>) {
        let (Some(cap), Some(raw)) = (self.cap, raw) else {
            return;
        };
        // Adapters clone one native message into several events; keep each message once.
        if raw.is_null() || self.frames.last().is_some_and(|last| last["raw"] == raw) {
            return;
        }
        let sequence = self.frames.len() as u64 + self.dropped + 1;
        let frame = json!({"sequence": sequence, "type": kind, "raw": raw});
        let length = serde_json::to_vec(&frame).map_or(u64::MAX, |bytes| bytes.len() as u64);
        if self.bytes.saturating_add(length) > cap {
            self.dropped += 1;
            return;
        }
        self.bytes += length;
        self.frames.push(frame);
    }
}

struct DeliveryTarget {
    employee: lazoo_protocol::EmployeeRecord,
    provider: ProviderKind,
    session_id: Option<Uuid>,
}

impl AppTurnObserver {
    fn new(app: App, turn_id: Uuid, raw_cap: Option<u64>) -> Self {
        Self {
            app,
            turn_id,
            ordinal: AtomicU64::new(0),
            raw_frames: Mutex::new(RawFrameCapture {
                cap: raw_cap,
                bytes: 0,
                frames: Vec::new(),
                dropped: 0,
            }),
        }
    }

    fn command_identity(&self, action: &str) -> (String, String) {
        let ordinal = self.ordinal.fetch_add(1, Ordering::SeqCst) + 1;
        (
            format!("turn-provider-{}-{action}-{ordinal}", self.turn_id),
            format!("provider:{}:{action}:{ordinal}", self.turn_id),
        )
    }

    fn capture_raw_frame(&self, kind: &str, raw: Option<Value>) {
        if let Ok(mut capture) = self.raw_frames.lock() {
            capture.push(kind, raw);
        }
    }

    /// The buffered frames and the count dropped at the cap; a poisoned buffer keeps nothing.
    fn take_raw_frames(&self) -> (Vec<Value>, u64) {
        self.raw_frames
            .lock()
            .map_or((Vec::new(), 0), |mut capture| {
                (std::mem::take(&mut capture.frames), capture.dropped)
            })
    }
}

impl TurnEventObserver for AppTurnObserver {
    #[allow(clippy::too_many_lines)] // Correlate native identity before applying the durable event transition.
    fn observe(&self, event: &ProviderEvent) -> Result<(), ProviderError> {
        let current = self
            .app
            .store
            .get_turn(self.turn_id)
            .map_err(|error| observer_error(&error))?;
        if let ProviderEvent::SessionStarted {
            provider: ProviderKind::Antigravity,
            session_id,
            ..
        } = event
            && let Some(pending_native_session_id) = current.native_session_id.as_deref()
            && pending_native_session_id.starts_with("pending:")
        {
            let session = self
                .app
                .store
                .list_sessions()
                .map_err(|error| observer_error(&error))?
                .into_iter()
                .find(|candidate| {
                    candidate.owner_boot_id == Some(self.app.boot_id)
                        && candidate.state == SessionLifecycleState::Idle
                        && candidate.native_session_id.as_deref() == Some(pending_native_session_id)
                })
                .ok_or_else(|| {
                    ProviderError::Observer(
                        "pending Antigravity session binding is unavailable".to_owned(),
                    )
                })?;
            self.app
                .store
                .bind_pending_native_session(&BindPendingNativeSessionInput {
                    session_id: session.id,
                    expected_revision: session.revision,
                    owner_boot_id: self.app.boot_id,
                    expected_pending_native_session_id: pending_native_session_id.to_owned(),
                    native_session_id: session_id.clone(),
                })
                .map_err(|error| observer_error(&error))?;
        }
        let (payload, raw) = bounded_event_payload(event);
        let (kind, provider, native_session_id, native_turn_id) = event_identity(event, &payload);
        self.capture_raw_frame(&kind, raw);
        let cancellation_evidence = match event {
            ProviderEvent::Cancelled { .. } => true,
            ProviderEvent::TurnCompleted { status, .. } => {
                status == "interrupted" || status == "cancelled"
            }
            _ => false,
        };
        let result = match event {
            _ if cancellation_evidence && current.cancel_requested_at.is_some() => {
                let (request_id, idempotency_key) = self.command_identity("cancelled");
                self.app.store.finish_turn_cancel(&FinishTurnCancelInput {
                    request_id,
                    idempotency_key,
                    turn_id: self.turn_id,
                    expected_revision: current.revision,
                    provider,
                    native_session_id,
                    native_turn_id,
                    payload,
                })
            }
            _ => {
                let transition = match event {
                    ProviderEvent::TurnStarted { .. } => Some(TurnState::Accepted),
                    ProviderEvent::TurnCompleted { status, .. } if status == "completed" => {
                        Some(TurnState::Completed)
                    }
                    ProviderEvent::TurnCompleted { status, .. } if status == "failed" => {
                        Some(TurnState::TerminalFailed)
                    }
                    ProviderEvent::TurnCompleted { status, .. }
                        if status == "interrupted" || status == "cancelled" =>
                    {
                        Some(TurnState::Cancelled)
                    }
                    ProviderEvent::Cancelled { .. } => Some(TurnState::Cancelled),
                    _ => None,
                };
                let (request_id, idempotency_key) = self.command_identity("event");
                self.app.store.observe_turn(&ObserveTurnInput {
                    request_id,
                    idempotency_key,
                    turn_id: self.turn_id,
                    expected_revision: current.revision,
                    kind,
                    provider,
                    native_session_id,
                    native_turn_id,
                    payload,
                    transition,
                })
            }
        }
        .map_err(|error| observer_error(&error))?;
        let _ = result;
        self.app
            .publish_events()
            .map_err(|error| ProviderError::Observer(error.message))?;
        Ok(())
    }

    fn decide_permission<'a>(
        &'a self,
        request: &'a PermissionRequest,
    ) -> AdapterFuture<'a, PermissionDecision> {
        Box::pin(async move {
            self.app
                .govern_permission(self.turn_id, request)
                .await
                .map_err(|error| ProviderError::Observer(error.message))
        })
    }

    fn call_tool<'a>(&'a self, call: &'a ToolCall) -> AdapterFuture<'a, ToolResult> {
        Box::pin(async move {
            if self
                .app
                .store
                .is_memory_summary_turn(self.turn_id)
                .map_err(|error| observer_error(&error))?
            {
                return Ok(ToolResult {
                    success: false,
                    content: json!({"error": {"code": "LZ-MEMORY-WORKER-READ-ONLY", "message": "Summary workers use only their supplied source and cannot call tools"}}),
                });
            }
            Ok(self.app.call_collaboration_tool(self.turn_id, call).await)
        })
    }
}

impl App {
    pub(super) fn create_conversation(&self, request: &JsonRpcRequest) -> Result<Value, RpcError> {
        let params: CreateConversationParams = serde_json::from_value(request.params.clone())
            .map_err(|error| conversation_invalid(error.to_string()))?;
        let result = self
            .store
            .create_conversation(&CreateConversationInput {
                request_id: request.id.clone(),
                idempotency_key: params.idempotency_key,
                project_id: params.project_id,
                lead_employee_id: params.lead_employee_id,
                title: params.title,
            })
            .map_err(conversation_store_error)?;
        self.publish_events()?;
        Ok(to_value(result))
    }

    pub(super) fn rename_conversation(&self, request: &JsonRpcRequest) -> Result<Value, RpcError> {
        let params: RenameConversationParams = serde_json::from_value(request.params.clone())
            .map_err(|error| conversation_invalid(error.to_string()))?;
        if params.expected_revision == 0 {
            return Err(conversation_invalid(
                "expectedRevision must be greater than zero",
            ));
        }
        let result = self
            .store
            .rename_conversation(&RenameConversationInput {
                conversation_id: params.id,
                expected_revision: params.expected_revision,
                title: params.title,
            })
            .map_err(conversation_store_error)?;
        self.publish_events()?;
        Ok(to_value(result))
    }

    pub(super) fn conversation_list(&self, value: Value) -> Result<Value, RpcError> {
        let params: ConversationListParams = serde_json::from_value(value)
            .map_err(|error| conversation_invalid(error.to_string()))?;
        self.store
            .list_conversations(params.after_sequence, params.limit)
            .map(to_value)
            .map_err(conversation_store_error)
    }

    pub(super) fn conversation_show(&self, value: Value) -> Result<Value, RpcError> {
        let params: ConversationShowParams = serde_json::from_value(value)
            .map_err(|error| conversation_invalid(error.to_string()))?;
        let conversation = self
            .store
            .get_conversation(params.id)
            .map_err(conversation_store_error)?;
        let turns = self
            .store
            .list_turns(params.id, 0, 100)
            .map_err(conversation_store_error)?;
        Ok(to_value(ConversationDetail {
            conversation,
            turns,
        }))
    }

    pub(super) async fn submit_turn(&self, request: &JsonRpcRequest) -> Result<Value, RpcError> {
        let params: SubmitTurnParams = serde_json::from_value(request.params.clone())
            .map_err(|error| turn_invalid(error.to_string()))?;
        let activate_if_needed = params.activate_if_needed;
        let recorded = self
            .store
            .record_turn(&RecordTurnInput {
                request_id: request.id.clone(),
                idempotency_key: params.idempotency_key,
                conversation_id: params.conversation_id,
                author: params.author,
                recipient: params.recipient,
                task_id: params.task_id,
                authority_mode: params.authority_mode,
                text: params.text,
                activate_if_needed: params.activate_if_needed,
                max_attempts: params.max_attempts,
            })
            .map_err(turn_store_error)?;
        self.publish_events()?;
        if recorded.turn.state != TurnState::Recorded {
            return Ok(to_value(recorded));
        }
        require_task_delivery_available(&recorded)?;
        if activate_if_needed || recorded.turn.recipient.session_id.is_some() {
            self.store
                .queue_user_turn(recorded.turn.id)
                .map_err(turn_store_error)?;
            self.publish_events()?;
        }
        match Box::pin(self.deliver_recorded_turn(request, recorded.clone(), activate_if_needed))
            .await
        {
            Err(error) if error.code == "LZ-TASK-AUTHORITY-UNSUPPORTED" => {
                self.settle_permanently_refused_recorded_root(request, &recorded, &error)?;
                Err(error)
            }
            outcome => outcome,
        }
    }

    fn settle_permanently_refused_recorded_root(
        &self,
        request: &JsonRpcRequest,
        recorded: &TurnMutationResult,
        refusal: &RpcError,
    ) -> Result<(), RpcError> {
        match self.store.fail_recorded_root_turn_before_provider(
            &FailRecordedRootTurnBeforeProviderInput {
                request_id: format!("{}:refused-before-provider", request.id),
                idempotency_key: format!("turn:{}:refused-before-provider", recorded.turn.id),
                turn_id: recorded.turn.id,
                expected_revision: recorded.turn.revision,
                failure_code: refusal.code.clone(),
                failure_message: refusal.message.clone(),
            },
        ) {
            Ok(_) => self.publish_events(),
            Err(
                StoreError::TurnStale { .. }
                | StoreError::TurnState { .. }
                | StoreError::TaskState { .. }
                | StoreError::TaskTurnLink { .. }
                | StoreError::MessageStale { .. }
                | StoreError::MessageState { .. },
            ) => Ok(()),
            Err(error) => Err(turn_store_error(error)),
        }
    }

    pub(super) async fn deliver_recorded_turn(
        &self,
        request: &JsonRpcRequest,
        recorded: TurnMutationResult,
        activate_if_needed: bool,
    ) -> Result<Value, RpcError> {
        let gate = self
            .delivery_gate(recorded.turn.recipient.employee_id)
            .await;
        let Ok(guard) = gate.try_lock_owned() else {
            return self.hold_recorded_turn(recorded.turn.id);
        };
        let current = self
            .store
            .get_turn(recorded.turn.id)
            .map_err(turn_store_error)?;
        if current.state != TurnState::Recorded {
            return self.turn_result(current, None);
        }
        let turn = &recorded.turn;
        let target = self.delivery_target(turn)?;
        let (session_id, session) =
            Box::pin(self.resolve_delivery_session(&request.id, turn, target, activate_if_needed))
                .await?;
        if self
            .store
            .turn_recipient_is_busy(current.id)
            .map_err(turn_store_error)?
        {
            return self.hold_recorded_turn(current.id);
        }
        let submitting = self
            .store
            .begin_turn_submission(&BeginTurnSubmissionInput {
                request_id: format!("{}:begin", request.id),
                idempotency_key: format!("turn:{}:begin", turn.id),
                turn_id: turn.id,
                expected_revision: turn.revision,
                owner_boot_id: self.boot_id,
                recipient_session_id: session_id,
            })
            .map_err(turn_store_error)?;
        self.publish_events()?;
        if submitting.event_sequence.is_none() {
            return Ok(to_value(submitting));
        }
        let result = self.deliver_submitting_turn(&request.id, submitting, session);
        let result = Box::pin(result).await;
        drop(guard);
        self.delivery_notify.notify_one();
        result
    }

    pub(super) async fn delivery_gate(&self, employee_id: Uuid) -> Arc<tokio::sync::Mutex<()>> {
        Arc::clone(
            self.delivery_gates
                .lock()
                .await
                .entry(employee_id)
                .or_default(),
        )
    }

    fn hold_recorded_turn(&self, turn_id: Uuid) -> Result<Value, RpcError> {
        let result = self
            .store
            .queue_user_turn(turn_id)
            .map_err(turn_store_error)?;
        self.publish_events()?;
        Ok(to_value(result))
    }

    pub(super) async fn deliver_pending_user_turns_once(&self) -> Result<(), RpcError> {
        for recorded in self
            .store
            .pending_user_turns(128)
            .map_err(turn_store_error)?
        {
            let request = JsonRpcRequest {
                jsonrpc: "2.0".to_owned(),
                id: format!("queued-user-turn:{}", recorded.turn.id),
                method: "turn.deliver".to_owned(),
                params: Value::Null,
            };
            // A queued turn never auto-activates a replacement session. After host loss or a
            // daemon restart it waits for an explicit warm/user activation. Because this pass
            // cannot activate, it must not take the delivery gate of a recipient without an
            // idle session: the submission that activates it would find the gate taken, park
            // its turn as queued, and nothing would ever start the session.
            if matches!(self.delivery_target(&recorded.turn), Ok(target) if target.session_id.is_none())
            {
                continue;
            }
            if let Err(error) =
                Box::pin(self.deliver_recorded_turn(&request, recorded.clone(), false)).await
            {
                if matches!(
                    error.code.as_str(),
                    "LZ-TURN-EMPLOYEE-STALE"
                        | "LZ-TURN-EMPLOYEE-DISABLED"
                        | "LZ-TASK-AUTHORITY-UNSUPPORTED"
                ) {
                    self.settle_permanently_refused_recorded_root(&request, &recorded, &error)?;
                } else {
                    tracing::debug!(turn_id = %recorded.turn.id, code = %error.code, "queued user turn delivery deferred or settled");
                }
            }
        }
        Ok(())
    }

    fn delivery_target(
        &self,
        turn: &lazoo_protocol::ConversationTurnRecord,
    ) -> Result<DeliveryTarget, RpcError> {
        let employee = self
            .store
            .get_employee(turn.recipient.employee_id)
            .map_err(turn_store_error)?;
        if !employee.enabled {
            return Err(turn_failure(
                "LZ-TURN-EMPLOYEE-DISABLED",
                "the recipient employee is disabled",
                turn.id,
            ));
        }
        if employee.configuration_revision != turn.recipient_employee_configuration_revision {
            return Err(RpcError {
                code: "LZ-TURN-EMPLOYEE-STALE".to_owned(),
                message: "the recipient employee configuration changed before delivery".to_owned(),
                data: Some(json!({
                    "turnId": turn.id,
                    "currentRevision": employee.configuration_revision
                })),
            });
        }
        let roster = self.store.roster_snapshot().map_err(turn_store_error)?;
        let roster_entry = roster
            .entries
            .into_iter()
            .find(|entry| entry.employee.id == employee.id)
            .ok_or_else(|| {
                turn_failure(
                    "LZ-TURN-EMPLOYEE-NOT-FOUND",
                    "the recipient employee is no longer in the roster",
                    turn.id,
                )
            })?;
        let (route_availability, _) = lazoo_domain::derive_availability(
            employee.enabled,
            roster_entry.provider_observation.as_ref(),
        );
        if route_availability != EmployeeAvailability::Dormant {
            return Err(turn_failure(
                "LZ-TURN-EMPLOYEE-NOT-READY",
                "the recipient employee is not route ready",
                turn.id,
            ));
        }
        let provider = employee
            .provider
            .parse::<ProviderKind>()
            .map_err(|_| turn_invalid("the recipient employee has an unknown provider"))?;
        // A turn runs under its task's effective authority (a user turn's root task, a
        // dispatch turn's child, a notice turn's recipient task); with no task it fails closed.
        let authority = turn
            .task_id
            .map(|task_id| self.store.get_task(task_id))
            .transpose()
            .map_err(turn_store_error)?
            .map_or(AuthorityMode::Ask, |detail| detail.task.effective_authority);
        if !super::session_serves_authority(provider, authority, employee.authority_mode) {
            return Err(turn_failure(
                if turn.task_id.is_some() {
                    "LZ-TASK-AUTHORITY-UNSUPPORTED"
                } else {
                    "LZ-TURN-PROVIDER-UNSUPPORTED"
                },
                if turn.task_id.is_some() {
                    "the selected provider cannot enforce this task authority ceiling"
                } else {
                    "conversation turn delivery requires a governed Codex, OpenCode, Claude Code, or Antigravity session"
                },
                turn.id,
            ));
        }
        // Deliver on the recipient's current idle session. A turn names the session that was
        // active when it was recorded, and that session may have stopped since (idle
        // suspension, a user stop); the turn must not be stranded on it.
        let current_session_id = roster_entry.session.as_ref().and_then(|session| {
            (session.state == SessionLifecycleState::Idle
                && session.owner_boot_id == Some(self.boot_id)
                && session.employee_configuration_revision == employee.configuration_revision)
                .then_some(session.id)
        });
        // Summary source data must never share native context with an employee's normal work,
        // or with another project's summary. Every summary starts a fresh session.
        if let Some(session_id) = current_session_id
            && (self
                .store
                .is_memory_summary_turn(turn.id)
                .map_err(turn_store_error)?
                || self
                    .store
                    .is_memory_summary_session(session_id)
                    .map_err(turn_store_error)?)
        {
            return Err(turn_failure(
                "LZ-MEMORY-SESSION-RESERVED",
                "memory summaries require a fresh dedicated employee session",
                turn.id,
            ));
        }
        Ok(DeliveryTarget {
            employee,
            provider,
            session_id: current_session_id,
        })
    }

    async fn resolve_delivery_session(
        &self,
        request_id: &str,
        turn: &lazoo_protocol::ConversationTurnRecord,
        target: DeliveryTarget,
        activate_if_needed: bool,
    ) -> Result<(Uuid, std::sync::Arc<dyn super::ManagedSession>), RpcError> {
        let session_id = if let Some(session_id) = target.session_id {
            session_id
        } else if activate_if_needed && matches!(turn.author, MessageSender::User(_)) {
            let starting = self
                .store
                .begin_session(&super::BeginSessionInput {
                    request_id: format!("{request_id}:activate"),
                    idempotency_key: format!("turn-activation:{}", turn.id),
                    employee_id: target.employee.id,
                    expected_employee_revision: target.employee.configuration_revision,
                    owner_boot_id: self.boot_id,
                })
                .map_err(turn_store_error)?;
            if self
                .store
                .is_memory_summary_turn(turn.id)
                .map_err(turn_store_error)?
            {
                self.store
                    .reserve_memory_summary_session(turn.id, starting.session.id, self.boot_id)
                    .map_err(turn_store_error)?;
            }
            self.publish_events()?;
            let ready = if starting.event_sequence.is_some() {
                self.start_new_session(target.employee, target.provider, starting, None)
                    .await
                    .map_err(|error| {
                        turn_failure(
                            "LZ-TURN-ACTIVATION-FAILED",
                            &format!(
                                "the recipient session could not be activated: {}",
                                error.message
                            ),
                            turn.id,
                        )
                    })?
            } else {
                starting
            };
            ready.session.id
        } else {
            return Err(turn_failure(
                "LZ-TURN-SESSION-NOT-READY",
                "the recipient employee has no active session",
                turn.id,
            ));
        };
        let session = self
            .live_sessions
            .lock()
            .await
            .get(&session_id)
            .cloned()
            .ok_or_else(|| {
                turn_failure(
                    "LZ-TURN-SESSION-HANDLE-MISSING",
                    "the daemon does not own the recipient session",
                    turn.id,
                )
            })?;
        Ok((session_id, session))
    }

    pub(super) async fn deliver_submitting_turn(
        &self,
        request_id: &str,
        submitting: TurnMutationResult,
        session: std::sync::Arc<dyn super::ManagedSession>,
    ) -> Result<Value, RpcError> {
        let live_turn = Arc::new(LiveTurn::new(session));
        self.live_turns
            .lock()
            .await
            .insert(submitting.turn.id, live_turn.clone());
        self.deliver_registered_submitting_turn(request_id, submitting, live_turn)
            .await
    }

    pub(super) async fn deliver_registered_submitting_turn(
        &self,
        request_id: &str,
        submitting: TurnMutationResult,
        live_turn: Arc<LiveTurn>,
    ) -> Result<Value, RpcError> {
        let turn_id = submitting.turn.id;
        let session_id = submitting.turn.recipient.session_id;
        let reaps_failed_native_host = matches!(
            submitting.turn.provider.as_deref(),
            Some("opencode" | "claude-code" | "antigravity")
        );
        let result = self
            .run_registered_submitting_turn(request_id, submitting, live_turn.clone())
            .await;
        if let Some(session_id) = session_id {
            // Native cancellation/recovery can reap the canonical host. Retire its durable
            // session as well, so a later prompt can wake/resume instead of reusing a dead host.
            let failed_or_cancelled = result.is_err()
                || self
                    .store
                    .get_turn(turn_id)
                    .is_ok_and(|turn| turn.state == TurnState::Cancelled);
            if reaps_failed_native_host
                && failed_or_cancelled
                && !live_turn.session.native_view_available()
                && let Ok(session) = self.store.get_session(session_id)
                && session.state == lazoo_protocol::SessionLifecycleState::Idle
            {
                let key = format!("native-terminal-ended:{session_id}:{turn_id}");
                if let Err(error) = Box::pin(self.stop_session_command(
                    session_id,
                    session.revision,
                    key.clone(),
                    key,
                ))
                .await
                {
                    tracing::warn!(%session_id, code = %error.code, "ended native terminal could not be suspended");
                }
            }
            self.stop_resumed_session_after_failed_first_turn(turn_id, session_id)
                .await;
        }
        result
    }

    async fn run_registered_submitting_turn(
        &self,
        request_id: &str,
        submitting: TurnMutationResult,
        live_turn: Arc<LiveTurn>,
    ) -> Result<Value, RpcError> {
        let turn = &submitting.turn;
        let permission_mode = submitting
            .task
            .as_ref()
            .map(|task| super::authority_permission_mode(task.effective_authority).to_owned());
        if let Err(error) = live_turn.session.ready_for_turn().await {
            self.live_turns.lock().await.remove(&turn.id);
            return self.fail_provider_delivery(turn.id, request_id, &error);
        }
        if !live_turn.begin_provider_poll() {
            self.live_turns.lock().await.remove(&turn.id);
            let current = self.store.get_turn(turn.id).map_err(turn_store_error)?;
            return self.turn_result(current, None);
        }
        let read_only = self
            .store
            .is_memory_summary_turn(turn.id)
            .map_err(turn_store_error)?;
        // Internal summary turns are never sources; otherwise the inherited policy sets the cap.
        let raw_cap = if read_only {
            None
        } else {
            self.raw_frame_cap(turn.conversation_id)
        };
        let observer = AppTurnObserver::new(self.clone(), turn.id, raw_cap);
        let mut prompt = self.prompt_with_memory(turn);
        if let Some(task) = submitting.task.as_ref()
            && task.parent_task_id.is_some()
        {
            // Only the provider sees this; the stored turn keeps the text as written.
            let provider = turn.provider.as_deref().unwrap_or_default();
            prompt = format!(
                "{}\n\n{prompt}",
                delegated_preamble(task.effective_authority, provider)
            );
        }
        let turn_request = TurnRequest {
            correlation_id: turn.correlation_id,
            prompt,
            permission_mode,
            read_only,
        };
        let mut provider_future = live_turn.session.turn_observed(&turn_request, &observer);
        let provider_result = poll_fn(|context| {
            let result = provider_future.as_mut().poll(context);
            if live_turn.provider_io_state() == ProviderIoState::Polling {
                live_turn.finish_provider_poll();
            }
            result
        })
        .await;
        self.live_turns.lock().await.remove(&turn.id);
        self.archive_raw_frames(turn.id, observer.take_raw_frames())
            .await;

        match provider_result {
            Ok(_) => self.finish_provider_delivery(turn.id, request_id),
            Err(error) => self.fail_provider_delivery(turn.id, request_id, &error),
        }
    }

    fn finish_provider_delivery(&self, turn_id: Uuid, request_id: &str) -> Result<Value, RpcError> {
        let current = self.store.get_turn(turn_id).map_err(turn_store_error)?;
        if matches!(
            current.state,
            TurnState::Completed
                | TurnState::Cancelled
                | TurnState::RetryableFailed
                | TurnState::TerminalFailed
                | TurnState::Uncertain
        ) {
            return self.turn_result(current, None);
        }
        let uncertain = self
            .store
            .mark_turn_uncertain(&MarkTurnUncertainInput {
                request_id: format!("{request_id}:uncertain"),
                idempotency_key: format!("turn:{turn_id}:no-evidence"),
                turn_id,
                expected_revision: current.revision,
                failure_code: "LZ-TURN-NO-ACCEPTANCE-EVIDENCE".to_owned(),
                failure_message: "provider returned without durable completion evidence".to_owned(),
            })
            .map_err(turn_store_error)?;
        self.publish_events()?;
        self.note_provider_incident(
            &current,
            "turn-no-evidence",
            "LZ-SESSION-STALLED",
            None,
            "LZ-TURN-NO-ACCEPTANCE-EVIDENCE",
            "provider returned without durable completion evidence",
        );
        Err(turn_failure(
            "LZ-TURN-UNCERTAIN",
            "provider delivery outcome is uncertain",
            uncertain.turn.id,
        ))
    }

    fn fail_provider_delivery(
        &self,
        turn_id: Uuid,
        request_id: &str,
        error: &ProviderError,
    ) -> Result<Value, RpcError> {
        let current = self.store.get_turn(turn_id).map_err(turn_store_error)?;
        if current.state == TurnState::Submitting && !matches!(error, ProviderError::Observer(_)) {
            let retryable = provider_error_is_retryable(error);
            self.store
                .fail_turn(&FailTurnInput {
                    request_id: format!("{request_id}:failed"),
                    idempotency_key: format!("turn:{turn_id}:provider-failed"),
                    turn_id,
                    expected_revision: current.revision,
                    retryable,
                    failure_code: "LZ-TURN-PROVIDER".to_owned(),
                    failure_message: "provider rejected the turn before acceptance".to_owned(),
                })
                .map_err(turn_store_error)?;
            self.publish_events()?;
            self.note_provider_incident(
                &current,
                "turn-failure",
                incident_code_for_provider_error(error),
                Some(error),
                "LZ-TURN-PROVIDER",
                "provider rejected the turn before acceptance",
            );
            return Err(turn_failure(
                "LZ-TURN-PROVIDER",
                "provider rejected the turn before acceptance",
                turn_id,
            ));
        }
        if matches!(current.state, TurnState::Submitting | TurnState::Accepted) {
            self.store
                .mark_turn_uncertain(&MarkTurnUncertainInput {
                    request_id: format!("{request_id}:uncertain"),
                    idempotency_key: format!("turn:{turn_id}:provider-uncertain"),
                    turn_id,
                    expected_revision: current.revision,
                    failure_code: "LZ-TURN-PROVIDER-UNCERTAIN".to_owned(),
                    failure_message: "provider delivery could not be proven after input began"
                        .to_owned(),
                })
                .map_err(turn_store_error)?;
            self.publish_events()?;
            self.note_provider_incident(
                &current,
                "turn-uncertain",
                incident_code_for_provider_error(error),
                Some(error),
                "LZ-TURN-PROVIDER-UNCERTAIN",
                "provider delivery could not be proven after input began",
            );
            return Err(turn_failure(
                "LZ-TURN-UNCERTAIN",
                "provider delivery outcome is uncertain",
                turn_id,
            ));
        }
        self.turn_result(current, None)
    }

    fn turn_result(
        &self,
        turn: lazoo_protocol::ConversationTurnRecord,
        event_sequence: Option<u64>,
    ) -> Result<Value, RpcError> {
        let message = self
            .store
            .get_message(turn.message_id)
            .map_err(turn_store_error)?;
        let task = turn
            .task_id
            .map(|task_id| {
                self.store
                    .get_task(task_id)
                    .map(|detail| detail.task)
                    .map_err(turn_store_error)
            })
            .transpose()?;
        Ok(to_value(TurnMutationResult {
            turn,
            message,
            task,
            event_sequence,
        }))
    }

    pub(super) async fn retry_turn(&self, request: &JsonRpcRequest) -> Result<Value, RpcError> {
        let params: RetryTurnParams = serde_json::from_value(request.params.clone())
            .map_err(|error| turn_invalid(error.to_string()))?;
        let current = self.store.get_turn(params.id).map_err(turn_store_error)?;
        let gate = self.delivery_gate(current.recipient.employee_id).await;
        let guard = gate.try_lock_owned().map_err(|_| {
            turn_failure(
                "LZ-TURN-RECIPIENT-BUSY",
                "recipient is still running another turn",
                current.id,
            )
        })?;
        let target = self.delivery_target(&current)?;
        let session_id = target.session_id.ok_or_else(|| {
            turn_failure(
                "LZ-TURN-SESSION-NOT-READY",
                "the recipient employee has no active session",
                current.id,
            )
        })?;
        let session = self
            .live_sessions
            .lock()
            .await
            .get(&session_id)
            .cloned()
            .ok_or_else(|| {
                turn_failure(
                    "LZ-TURN-SESSION-HANDLE-MISSING",
                    "the daemon does not own the recipient session",
                    current.id,
                )
            })?;
        let submitting = self
            .store
            .retry_turn(&RetryTurnInput {
                request_id: request.id.clone(),
                idempotency_key: params.idempotency_key,
                turn_id: params.id,
                expected_revision: params.expected_revision,
                owner_boot_id: self.boot_id,
                recipient_session_id: session_id,
            })
            .map_err(turn_store_error)?;
        self.publish_events()?;
        if submitting.event_sequence.is_none() {
            return Ok(to_value(submitting));
        }
        let result = self
            .deliver_submitting_turn(&request.id, submitting, session)
            .await;
        drop(guard);
        self.delivery_notify.notify_one();
        result
    }

    pub(super) async fn cancel_turn(&self, request: &JsonRpcRequest) -> Result<Value, RpcError> {
        let params: CancelTurnParams = serde_json::from_value(request.params.clone())
            .map_err(|error| turn_invalid(error.to_string()))?;
        let requested = self
            .store
            .request_turn_cancel(&RequestTurnCancelInput {
                request_id: request.id.clone(),
                idempotency_key: params.idempotency_key,
                turn_id: params.id,
                expected_revision: params.expected_revision,
            })
            .map_err(turn_store_error)?;
        self.publish_events()?;
        // A pending approval on this turn must observe the cancellation without waiting for expiry.
        self.approval_notify.notify_waiters();
        if requested.turn.state == TurnState::Cancelled || requested.event_sequence.is_none() {
            return Ok(to_value(requested));
        }
        let Some(live_turn) = self.live_turns.lock().await.get(&params.id).cloned() else {
            return self.mark_cancel_uncertain(
                params.id,
                requested.turn.revision,
                &request.id,
                "the daemon no longer owns the in-flight provider turn",
            );
        };
        loop {
            match live_turn.provider_io_state() {
                ProviderIoState::Ready if live_turn.cancel_before_provider_io() => {
                    return self.finish_cancel_before_provider_io(&requested, &request.id);
                }
                ProviderIoState::Ready | ProviderIoState::Polling => {
                    tokio::task::yield_now().await;
                }
                ProviderIoState::Started => break,
                ProviderIoState::Cancelled => {
                    let current = self.store.get_turn(params.id).map_err(turn_store_error)?;
                    return self.turn_result(current, None);
                }
            }
        }
        if live_turn.session.cancel().await.is_err() {
            return self.mark_cancel_uncertain(
                params.id,
                requested.turn.revision,
                &request.id,
                "the provider cancellation request could not be confirmed",
            );
        }
        for _ in 0..200 {
            let current = self.store.get_turn(params.id).map_err(turn_store_error)?;
            if current.state == TurnState::Cancelled {
                return self.turn_result(current, None);
            }
            if matches!(
                current.state,
                TurnState::Completed | TurnState::TerminalFailed
            ) {
                return self.turn_result(current, None);
            }
            if current.state == TurnState::Uncertain {
                return Err(turn_failure(
                    "LZ-TURN-UNCERTAIN",
                    "provider cancellation outcome is uncertain",
                    params.id,
                ));
            }
            sleep(Duration::from_millis(10)).await;
        }
        let current = self.store.get_turn(params.id).map_err(turn_store_error)?;
        self.mark_cancel_uncertain(
            params.id,
            current.revision,
            &request.id,
            "the provider did not emit cancellation evidence before the deadline",
        )
    }

    fn finish_cancel_before_provider_io(
        &self,
        requested: &TurnMutationResult,
        request_id: &str,
    ) -> Result<Value, RpcError> {
        let provider = requested.turn.provider.clone().ok_or_else(|| {
            turn_failure(
                "LZ-TURN-PROVIDER-MISSING",
                "the submitting turn has no provider identity",
                requested.turn.id,
            )
        })?;
        let cancelled = self
            .store
            .finish_turn_cancel(&FinishTurnCancelInput {
                request_id: format!("{request_id}:before-provider-io"),
                idempotency_key: format!("turn:{}:cancel-before-provider-io", requested.turn.id),
                turn_id: requested.turn.id,
                expected_revision: requested.turn.revision,
                provider,
                native_session_id: requested.turn.native_session_id.clone(),
                native_turn_id: None,
                payload: json!({"source": "daemon", "beforeProviderIo": true}),
            })
            .map_err(turn_store_error)?;
        self.publish_events()?;
        Ok(to_value(cancelled))
    }

    fn mark_cancel_uncertain(
        &self,
        turn_id: Uuid,
        expected_revision: u64,
        request_id: &str,
        reason: &str,
    ) -> Result<Value, RpcError> {
        let uncertain = self
            .store
            .mark_turn_uncertain(&MarkTurnUncertainInput {
                request_id: format!("{request_id}:uncertain"),
                idempotency_key: format!("turn:{turn_id}:cancel-uncertain"),
                turn_id,
                expected_revision,
                failure_code: "LZ-TURN-CANCEL-UNCERTAIN".to_owned(),
                failure_message: reason.to_owned(),
            })
            .map_err(turn_store_error)?;
        self.publish_events()?;
        self.note_provider_incident(
            &uncertain.turn,
            "turn-cancel-uncertain",
            "LZ-SESSION-STALLED",
            None,
            "LZ-TURN-CANCEL-UNCERTAIN",
            reason,
        );
        Err(turn_failure(
            "LZ-TURN-UNCERTAIN",
            "provider cancellation outcome is uncertain",
            turn_id,
        ))
    }

    pub(super) fn turn_list(&self, value: Value) -> Result<Value, RpcError> {
        let params: TurnListParams =
            serde_json::from_value(value).map_err(|error| turn_invalid(error.to_string()))?;
        self.store
            .list_turns(params.conversation_id, params.after_sequence, params.limit)
            .map(to_value)
            .map_err(turn_store_error)
    }

    pub(super) fn turn_show(&self, value: Value) -> Result<Value, RpcError> {
        let params: TurnShowParams =
            serde_json::from_value(value).map_err(|error| turn_invalid(error.to_string()))?;
        self.store
            .get_turn(params.id)
            .map(to_value)
            .map_err(turn_store_error)
    }
}

fn require_task_delivery_available(recorded: &TurnMutationResult) -> Result<(), RpcError> {
    let Some(task) = &recorded.task else {
        return Ok(());
    };
    let delivery_eligible = matches!(task.state, TaskState::Accepted | TaskState::Running);
    let another_turn_is_active = task
        .active_turn_id
        .is_some_and(|active_turn_id| active_turn_id != recorded.turn.id);
    if !delivery_eligible || another_turn_is_active {
        Err(RpcError {
            code: "LZ-TURN-TASK-SCOPE".to_owned(),
            message: "the linked task cannot accept this turn".to_owned(),
            data: Some(json!({"taskId": task.id, "turnId": recorded.turn.id})),
        })
    } else {
        Ok(())
    }
}

fn observer_error(error: &StoreError) -> ProviderError {
    ProviderError::Observer(error.to_string())
}

fn event_identity(
    event: &ProviderEvent,
    payload: &Value,
) -> (String, String, Option<String>, Option<String>) {
    let kind = payload
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("provider-event")
        .to_owned();
    let (provider, session_id, turn_id) = match event {
        ProviderEvent::SessionStarted {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::TurnStarted {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::TextDelta {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::ThoughtDelta {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::ToolUpdate {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::TerminalUpdate {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::PermissionRequested {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::Progress {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::Quota {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::Usage {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::TurnCompleted {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::Cancelled {
            provider,
            session_id,
            ..
        } => (*provider, Some(session_id.clone()), event_turn_id(event)),
        ProviderEvent::Error {
            provider,
            session_id,
            ..
        }
        | ProviderEvent::ProcessExited {
            provider,
            session_id,
            ..
        } => (*provider, session_id.clone(), None),
    };
    (kind, provider.to_string(), session_id, turn_id)
}

fn event_turn_id(event: &ProviderEvent) -> Option<String> {
    match event {
        ProviderEvent::TurnStarted { turn_id, .. }
        | ProviderEvent::TextDelta { turn_id, .. }
        | ProviderEvent::ThoughtDelta { turn_id, .. }
        | ProviderEvent::ToolUpdate { turn_id, .. }
        | ProviderEvent::TurnCompleted { turn_id, .. }
        | ProviderEvent::Cancelled { turn_id, .. } => turn_id.clone(),
        _ => None,
    }
}

/// The bounded canonical payload and, separately, the adapter-redacted `raw` payload it never
/// carries; the raw payload goes to the raw-frame capture instead of the turn transcript.
fn bounded_event_payload(event: &ProviderEvent) -> (Value, Option<Value>) {
    const MAX_EVENT_STRING_BYTES: usize = 60 * 1024;
    const MAX_EVENT_PAYLOAD_BYTES: usize = 64 * 1024;
    let mut payload = to_value(event);
    let mut raw = None;
    if let Some(object) = payload.as_object_mut() {
        raw = object.remove("raw");
        for field in ["text", "output", "message"] {
            if let Some(Value::String(value)) = object.get_mut(field)
                && value.len() > MAX_EVENT_STRING_BYTES
            {
                truncate_utf8(value, MAX_EVENT_STRING_BYTES);
                object.insert("truncated".to_owned(), Value::Bool(true));
            }
        }
    }
    if serde_json::to_vec(&payload).is_ok_and(|bytes| bytes.len() <= MAX_EVENT_PAYLOAD_BYTES) {
        (payload, raw)
    } else {
        let (kind, provider, native_session_id, native_turn_id) = event_identity(event, &payload);
        (
            json!({
                "type": kind,
                "provider": provider,
                "sessionId": native_session_id,
                "turnId": native_turn_id,
                "truncated": true
            }),
            raw,
        )
    }
}

/// What a delegated employee cannot otherwise know: its authority and what its parent reads.
fn delegated_preamble(authority: AuthorityMode, provider: &str) -> String {
    let (name, meaning) = match authority {
        AuthorityMode::Ask => ("ask", "actions that need permission wait for the user"),
        AuthorityMode::SelfDecision => (
            "self-decision",
            "actions inside your workspace are approved for you, and anything wider waits for \
             the user",
        ),
        AuthorityMode::FullAutonomy => (
            "full-autonomy",
            "actions are approved without asking the user",
        ),
    };
    let has_tools = provider
        .parse::<ProviderKind>()
        .is_ok_and(super::provider_has_collaboration_tools);
    let result = if has_tools {
        "Finish with task_report; its evidence is what the agent that delegated this task \
         receives."
    } else {
        "Your final reply is what the agent that delegated this task receives."
    };
    format!("[Lazoo delegated task] Your authority is {name}: {meaning}. {result}")
}

fn provider_error_is_retryable(error: &ProviderError) -> bool {
    matches!(
        error,
        ProviderError::Timeout { .. }
            | ProviderError::Stalled { .. }
            | ProviderError::ProcessExited { .. }
            | ProviderError::Io(_)
            | ProviderError::Runtime(_)
    )
}

pub(super) fn turn_failure(code: &str, message: &str, turn_id: Uuid) -> RpcError {
    RpcError {
        code: code.to_owned(),
        message: message.to_owned(),
        data: Some(json!({"turnId": turn_id})),
    }
}

fn turn_invalid(message: impl Into<String>) -> RpcError {
    RpcError {
        code: "LZ-TURN-INVALID".to_owned(),
        message: message.into(),
        data: None,
    }
}

fn conversation_invalid(message: impl Into<String>) -> RpcError {
    RpcError {
        code: "LZ-CONVERSATION-INVALID".to_owned(),
        message: message.into(),
        data: None,
    }
}

#[allow(clippy::needless_pass_by_value)]
fn conversation_store_error(error: StoreError) -> RpcError {
    let (code, data, public_message) = match &error {
        StoreError::EmployeeNotFound { employee_id } => (
            "LZ-CONVERSATION-LEAD-NOT-FOUND",
            Some(json!({"employeeId": employee_id})),
            error.to_string(),
        ),
        StoreError::EmployeeDisabled { employee_id } => (
            "LZ-CONVERSATION-LEAD-DISABLED",
            Some(json!({"employeeId": employee_id})),
            error.to_string(),
        ),
        StoreError::SessionProviderNotReady { employee_id, .. } => (
            "LZ-CONVERSATION-LEAD-NOT-READY",
            Some(json!({"employeeId": employee_id})),
            error.to_string(),
        ),
        StoreError::MessageProjectNotFound { project_id } => (
            "LZ-CONVERSATION-PROJECT-NOT-FOUND",
            Some(json!({"projectId": project_id})),
            error.to_string(),
        ),
        StoreError::ConversationNotFound { conversation_id } => (
            "LZ-CONVERSATION-NOT-FOUND",
            Some(json!({"conversationId": conversation_id})),
            error.to_string(),
        ),
        StoreError::ConversationStale {
            conversation_id,
            current_revision,
        } => (
            "LZ-CONVERSATION-STALE",
            Some(json!({"conversationId": conversation_id, "currentRevision": current_revision})),
            error.to_string(),
        ),
        StoreError::ConversationValidation(_) => {
            ("LZ-CONVERSATION-INVALID", None, error.to_string())
        }
        _ => (
            "LZ-CONVERSATION-STORE",
            None,
            "conversation store operation failed".to_owned(),
        ),
    };
    RpcError {
        code: code.to_owned(),
        message: public_message,
        data,
    }
}

#[allow(clippy::needless_pass_by_value)]
pub(super) fn turn_store_error(error: StoreError) -> RpcError {
    let (code, data, public_message) = match &error {
        StoreError::TurnRecipientBusy { employee_id } => (
            "LZ-TURN-RECIPIENT-BUSY",
            Some(json!({"employeeId": employee_id})),
            error.to_string(),
        ),
        StoreError::TurnNotFound { turn_id } => (
            "LZ-TURN-NOT-FOUND",
            Some(json!({"turnId": turn_id})),
            error.to_string(),
        ),
        StoreError::ConversationNotFound { conversation_id } => (
            "LZ-TURN-CONVERSATION-NOT-FOUND",
            Some(json!({"conversationId": conversation_id})),
            error.to_string(),
        ),
        StoreError::TurnStale {
            turn_id,
            current_revision,
        } => (
            "LZ-TURN-STALE",
            Some(json!({"turnId": turn_id, "currentRevision": current_revision})),
            error.to_string(),
        ),
        StoreError::TurnState { turn_id, .. } => (
            "LZ-TURN-STATE",
            Some(json!({"turnId": turn_id})),
            error.to_string(),
        ),
        StoreError::TurnAcceptanceEvidence { turn_id } => (
            "LZ-TURN-ACCEPTANCE-EVIDENCE",
            Some(json!({"turnId": turn_id})),
            error.to_string(),
        ),
        StoreError::TaskNotFound { task_id } => (
            "LZ-TURN-TASK-NOT-FOUND",
            Some(json!({"taskId": task_id})),
            error.to_string(),
        ),
        StoreError::TurnTaskScope { task_id } => (
            "LZ-TURN-TASK-SCOPE",
            Some(json!({"taskId": task_id})),
            error.to_string(),
        ),
        StoreError::TaskTurnLink { task_id, turn_id } => (
            "LZ-TURN-TASK-SCOPE",
            Some(json!({"taskId": task_id, "turnId": turn_id})),
            error.to_string(),
        ),
        StoreError::ConversationValidation(_) | StoreError::MessageValidation(_) => {
            ("LZ-TURN-INVALID", None, error.to_string())
        }
        StoreError::MessageRetryNotDue {
            message_id,
            next_attempt_at,
        } => (
            "LZ-TURN-RETRY-NOT-DUE",
            Some(json!({"messageId": message_id, "nextAttemptAt": next_attempt_at})),
            error.to_string(),
        ),
        StoreError::SessionNotFound { session_id }
        | StoreError::MessageSessionNotFound { session_id, .. } => (
            "LZ-TURN-SESSION-NOT-FOUND",
            Some(json!({"sessionId": session_id})),
            error.to_string(),
        ),
        StoreError::SessionOwnership { session_id } => (
            "LZ-TURN-SESSION-OWNERSHIP",
            Some(json!({"sessionId": session_id})),
            error.to_string(),
        ),
        StoreError::SessionState { session_id, .. } => (
            "LZ-TURN-SESSION-STATE",
            Some(json!({"sessionId": session_id})),
            error.to_string(),
        ),
        _ => (
            "LZ-TURN-STORE",
            None,
            "turn store operation failed".to_owned(),
        ),
    };
    RpcError {
        code: code.to_owned(),
        message: public_message,
        data,
    }
}

#[cfg(test)]
mod tests {
    use super::{AuthorityMode, delegated_preamble};

    #[test]
    fn only_a_session_with_lazoo_tools_is_told_to_report() {
        let with_tools = delegated_preamble(AuthorityMode::Ask, "codex");
        assert!(with_tools.contains("task_report"), "{with_tools}");
        let without = delegated_preamble(AuthorityMode::Ask, "grok-build");
        assert!(!without.contains("task_report"), "{without}");
        assert!(without.contains("final reply"), "{without}");
    }
}
