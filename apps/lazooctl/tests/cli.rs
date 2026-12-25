use std::path::PathBuf;

use clap::Parser;
use lazoo_protocol::{CheckoutMode, MessageKind, RpcError};
use lazooctl::{
    Cli, Command, ConversationCommand, EmployeeCommand, InboxCommand, MessageCommand,
    ProjectCommand, RosterCommand, SessionCommand, SkillCommand, TurnCommand, adopt_plan,
    command_request, exit_code_for_rpc, render_result,
};
use serde_json::json;

const SENDER_ID: &str = "00000000-0000-4000-8000-000000000001";
const RECIPIENT_ID: &str = "00000000-0000-4000-8000-000000000002";
const MESSAGE_ID: &str = "00000000-0000-4000-8000-000000000003";
const ATTEMPT_ID: &str = "00000000-0000-4000-8000-000000000004";
const CONVERSATION_ID: &str = "00000000-0000-4000-8000-000000000005";
const TURN_ID: &str = "00000000-0000-4000-8000-000000000006";
const TASK_ID: &str = "00000000-0000-4000-8000-000000000007";
const ROOT_TASK_ID: &str = "00000000-0000-4000-8000-000000000008";
const SESSION_ID: &str = "00000000-0000-4000-8000-000000000009";

#[test]
fn skills_and_plugins_cli_map_public_extension_requests() {
    let skill = Cli::try_parse_from([
        "lazooctl",
        "skill",
        "install",
        "00000000-0000-4000-8000-000000000010",
        "--names",
        "fixture-a,fixture-b",
        "--providers",
        "claude-code,codex",
        "--mode",
        "copy",
        "--replace",
        "--expected-revision",
        "7",
    ])
    .unwrap();
    let request = command_request(&skill.command);
    assert_eq!(request.0, "skill.install");
    assert_eq!(
        request.1,
        json!({
            "previewId":"00000000-0000-4000-8000-000000000010",
            "names":["fixture-a","fixture-b"],
            "providers":["claude-code","codex"], "mode":"copy", "replace":true,
            "expectedRevision":7
        })
    );

    let plugin = Cli::try_parse_from([
        "lazooctl",
        "plugin",
        "preview",
        "--action",
        "install",
        "--target",
        "claude-code",
        "--target",
        "codex:00000000-0000-4000-8000-000000000011",
        "--name",
        "fixture@market",
        "--marketplace-name",
        "market",
        "--marketplace-source",
        "https://example.invalid/market.git",
    ])
    .unwrap();
    let request = command_request(&plugin.command);
    assert_eq!(request.0, "plugin.preview");
    assert_eq!(
        request.1,
        json!({
            "action":"install", "name":"fixture@market",
            "targets":[
                {"provider":"claude-code","accountId":null},
                {"provider":"codex","accountId":"00000000-0000-4000-8000-000000000011"}
            ],
            "marketplace":{"name":"market","source":"https://example.invalid/market.git"}
        })
    );
    assert!(!request.1.to_string().contains("secret"));
}

#[test]
fn project_register_defaults_to_isolated() {
    let cli = Cli::try_parse_from(["lazooctl", "project", "register", "C:\\repo"]).unwrap();
    let Command::Project(ProjectCommand::Register { checkout_mode, .. }) = cli.command else {
        panic!("expected register command");
    };
    assert_eq!(checkout_mode, CheckoutMode::Isolated);
}

#[test]
fn project_register_accepts_explicit_lead_main() {
    let cli = Cli::try_parse_from([
        "lazooctl",
        "--json",
        "project",
        "register",
        "C:\\repo",
        "--checkout-mode",
        "lead-main",
        "--idempotency-key",
        "same",
    ])
    .unwrap();
    let Command::Project(ProjectCommand::Register {
        path,
        checkout_mode,
        idempotency_key,
        ..
    }) = cli.command
    else {
        panic!("expected register command");
    };
    assert!(cli.json);
    assert_eq!(path, PathBuf::from("C:\\repo"));
    assert_eq!(checkout_mode, CheckoutMode::LeadMain);
    assert_eq!(idempotency_key.as_deref(), Some("same"));
}

#[test]
fn json_output_preserves_stable_protocol_keys() {
    let output = render_result(&json!({"protocolVersion": 1, "bootId": "boot"}), true).unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&output).unwrap()["protocolVersion"],
        1
    );
    assert!(!output.contains("\u{1b}["));
}

#[test]
fn rpc_error_families_have_stable_exit_codes() {
    let cases = [
        ("LZ-INVALID-PARAMS", 2),
        ("LZ-IPC", 3),
        ("LZ-PROTOCOL-INCOMPATIBLE", 4),
        ("LZ-IPC-AUTH", 5),
        ("LZ-PROJECT-CONFLICT", 6),
        ("LZ-STORE", 7),
        ("LZ-PROVIDER-TIMEOUT", 8),
        ("LZ-PROVIDER-NOT-DETECTED", 8),
        ("LZ-EMPLOYEE-STALE", 9),
        ("LZ-EMPLOYEE-NOT-FOUND", 9),
        ("LZ-SESSION-STALE", 10),
        ("LZ-MESSAGE-STALE", 11),
        ("LZ-UNEXPECTED", 10),
    ];
    for (code, expected) in cases {
        assert_eq!(
            exit_code_for_rpc(&RpcError {
                code: code.to_owned(),
                message: "failure".to_owned(),
                data: None
            }),
            expected
        );
    }
}

#[test]
fn message_cli_maps_send_envelope() {
    let send = Cli::try_parse_from([
        "lazooctl",
        "message",
        "send",
        SENDER_ID,
        RECIPIENT_ID,
        "--kind",
        "peer",
        "--body",
        r#"{"text":"Need the spacing token."}"#,
        "--references",
        r#"[{"kind":"file","target":"tokens.css","metadata":{}}]"#,
        "--max-attempts",
        "2",
        "--idempotency-key",
        "send-message",
    ])
    .unwrap();
    let Command::Message(MessageCommand::Send { kind, .. }) = &send.command else {
        panic!("expected message send command");
    };
    assert_eq!(*kind, MessageKind::Peer);
    assert_eq!(
        command_request(&send.command),
        (
            "message.send",
            json!({
                "sender": {"employeeId": SENDER_ID, "sessionId": null},
                "recipient": {"employeeId": RECIPIENT_ID, "sessionId": null},
                "projectId": null,
                "conversationId": null,
                "taskId": null,
                "correlationId": null,
                "causationId": null,
                "kind": "peer",
                "body": {"text": "Need the spacing token."},
                "references": [{"kind": "file", "target": "tokens.css", "metadata": {}}],
                "maxAttempts": 2,
                "priority": "normal",
                "idempotencyKey": "send-message"
            }),
            false
        )
    );

    let priority = Cli::try_parse_from([
        "lazooctl",
        "message",
        "send",
        SENDER_ID,
        RECIPIENT_ID,
        "--kind",
        "status",
        "--body",
        r#"{"text":"Deploy is blocked."}"#,
        "--priority",
        "--idempotency-key",
        "send-priority",
    ])
    .unwrap();
    let (method, params, _) = command_request(&priority.command);
    assert_eq!(method, "message.send");
    assert_eq!(params["priority"], "priority");
    assert_eq!(params["kind"], "status");
}

#[test]
fn message_cli_maps_delivery_outcomes() {
    let claim = Cli::try_parse_from([
        "lazooctl",
        "message",
        "claim",
        MESSAGE_ID,
        "--expected-revision",
        "1",
        "--idempotency-key",
        "claim-message",
    ])
    .unwrap();
    assert_eq!(command_request(&claim.command).0, "message.claim");

    let acknowledge = Cli::try_parse_from([
        "lazooctl",
        "message",
        "acknowledge",
        MESSAGE_ID,
        "--expected-revision",
        "2",
        "--attempt-id",
        ATTEMPT_ID,
        "--acknowledgement-key",
        "provider-ack-1",
        "--evidence",
        r#"{"progress":true}"#,
        "--idempotency-key",
        "ack-message",
    ])
    .unwrap();
    assert_eq!(
        command_request(&acknowledge.command),
        (
            "message.acknowledge",
            json!({
                "id": MESSAGE_ID,
                "expectedRevision": 2,
                "attemptId": ATTEMPT_ID,
                "acknowledgementKey": "provider-ack-1",
                "evidence": {"progress": true},
                "idempotencyKey": "ack-message"
            }),
            false
        )
    );

    let fail = Cli::try_parse_from([
        "lazooctl",
        "message",
        "fail",
        MESSAGE_ID,
        "--expected-revision",
        "2",
        "--attempt-id",
        ATTEMPT_ID,
        "--retryable",
        "true",
        "--failure-code",
        "LZ-MESSAGE-TIMEOUT",
        "--failure-message",
        "acknowledgement timed out",
        "--idempotency-key",
        "fail-message",
    ])
    .unwrap();
    assert_eq!(command_request(&fail.command).0, "message.fail");
}

#[test]
fn message_cli_maps_retry_cancel_and_reads() {
    for (arguments, method) in [
        (
            vec![
                "lazooctl",
                "message",
                "retry",
                MESSAGE_ID,
                "--expected-revision",
                "3",
                "--idempotency-key",
                "retry-message",
            ],
            "message.retry",
        ),
        (
            vec![
                "lazooctl",
                "message",
                "cancel",
                MESSAGE_ID,
                "--expected-revision",
                "3",
                "--idempotency-key",
                "cancel-message",
            ],
            "message.cancel",
        ),
        (
            vec!["lazooctl", "message", "list", "--after-sequence", "4"],
            "message.list",
        ),
        (
            vec!["lazooctl", "message", "show", MESSAGE_ID],
            "message.show",
        ),
    ] {
        let cli = Cli::try_parse_from(arguments).unwrap();
        assert_eq!(command_request(&cli.command).0, method);
    }

    let generated_key = Cli::try_parse_from([
        "lazooctl",
        "message",
        "claim",
        MESSAGE_ID,
        "--expected-revision",
        "1",
    ])
    .unwrap();
    assert!(
        command_request(&generated_key.command).1["idempotencyKey"]
            .as_str()
            .is_some_and(|value| !value.is_empty())
    );
}

#[test]
fn session_cli_maps_warm_list_show_and_stop() {
    let employee_id = "00000000-0000-4000-8000-000000000001";
    let session_id = "00000000-0000-4000-8000-000000000002";
    let warm = Cli::try_parse_from([
        "lazooctl",
        "session",
        "warm",
        employee_id,
        "--expected-employee-revision",
        "3",
        "--idempotency-key",
        "warm-rhea",
    ])
    .unwrap();
    assert!(matches!(
        warm.command,
        Command::Session(SessionCommand::Warm { .. })
    ));
    assert_eq!(
        command_request(&warm.command),
        (
            "session.warm",
            json!({
                "employeeId": employee_id,
                "expectedEmployeeRevision": 3,
                "idempotencyKey": "warm-rhea"
            }),
            false
        )
    );

    let list = Cli::try_parse_from(["lazooctl", "session", "list"]).unwrap();
    assert_eq!(
        command_request(&list.command),
        ("session.list", json!({}), false)
    );

    let show = Cli::try_parse_from(["lazooctl", "session", "show", session_id]).unwrap();
    assert_eq!(
        command_request(&show.command),
        ("session.show", json!({"id": session_id}), false)
    );

    let stop = Cli::try_parse_from([
        "lazooctl",
        "session",
        "stop",
        session_id,
        "--expected-revision",
        "2",
        "--idempotency-key",
        "stop-rhea",
    ])
    .unwrap();
    assert_eq!(
        command_request(&stop.command),
        (
            "session.stop",
            json!({
                "id": session_id,
                "expectedRevision": 2,
                "idempotencyKey": "stop-rhea"
            }),
            false
        )
    );
}

#[test]
fn session_cli_maps_attach_with_default_terminal_size_and_session_exit_codes() {
    let request = |args: &[&str]| {
        let mut argv = vec!["lazooctl", "session", "attach"];
        argv.extend_from_slice(args);
        command_request(&Cli::try_parse_from(argv).unwrap().command)
    };
    assert_eq!(
        request(&[
            SESSION_ID,
            "--expected-revision",
            "4",
            "--idempotency-key",
            "attach-rhea"
        ]),
        (
            "session.terminal.attach",
            json!({
                "id": SESSION_ID,
                "expectedRevision": 4,
                "columns": 80,
                "rows": 25,
                "idempotencyKey": "attach-rhea"
            }),
            false
        )
    );
    let (method, params, _) = request(&[
        SESSION_ID,
        "--expected-revision",
        "4",
        "--columns",
        "132",
        "--rows",
        "50",
    ]);
    assert_eq!(method, "session.terminal.attach");
    assert_eq!(params["columns"], 132);
    assert_eq!(params["rows"], 50);
    assert!(
        !params["idempotencyKey"].as_str().unwrap().is_empty(),
        "a key is generated when none is given"
    );
    assert!(
        Cli::try_parse_from(["lazooctl", "session", "attach", SESSION_ID]).is_err(),
        "the session revision is required"
    );
    for code in [
        "LZ-SESSION-ATTACHED",
        "LZ-SESSION-ATTACH-UNSUPPORTED",
        "LZ-SESSION-ATTACH-FAILED",
        "LZ-SESSION-STATE",
    ] {
        let error = RpcError {
            code: code.to_owned(),
            message: String::new(),
            data: None,
        };
        assert_eq!(exit_code_for_rpc(&error), 10, "{code}");
    }
}

#[test]
fn session_cli_maps_view_with_the_attach_revision_and_terminal_fences() {
    let session_id = "00000000-0000-4000-8000-000000000002";
    let command = Cli::try_parse_from([
        "lazooctl",
        "session",
        "view",
        session_id,
        "--expected-revision",
        "4",
        "--columns",
        "120",
        "--rows",
        "40",
        "--idempotency-key",
        "view-rhea",
    ])
    .unwrap()
    .command;
    assert_eq!(
        command_request(&command),
        (
            "session.terminal.view",
            json!({
                "id": session_id, "expectedRevision": 4, "columns": 120, "rows": 40,
                "idempotencyKey": "view-rhea"
            }),
            false
        )
    );
}

#[test]
fn provider_cli_maps_list_probe_and_explicit_smoke_commands() {
    let list = Cli::try_parse_from(["lazooctl", "provider", "list"]).unwrap();
    assert_eq!(
        command_request(&list.command),
        ("provider.list", json!({}), false)
    );

    let probe = Cli::try_parse_from(["lazooctl", "provider", "probe", "codex"]).unwrap();
    assert_eq!(
        command_request(&probe.command),
        ("provider.probe", json!({"provider": "codex"}), false)
    );

    let smoke = Cli::try_parse_from([
        "lazooctl",
        "provider",
        "smoke",
        "grok-build",
        "--prompt",
        "Reply OK",
    ])
    .unwrap();
    assert_eq!(
        command_request(&smoke.command),
        (
            "provider.smoke",
            json!({"provider": "grok-build", "prompt": "Reply OK"}),
            false
        )
    );
    let selected_model = Cli::try_parse_from([
        "lazooctl",
        "provider",
        "smoke",
        "opencode",
        "--prompt",
        "Reply OK",
        "--model",
        "anthropic/claude-sonnet-4-6",
    ])
    .unwrap();
    assert_eq!(
        command_request(&selected_model.command),
        (
            "provider.smoke",
            json!({"provider":"opencode","prompt":"Reply OK","model":"anthropic/claude-sonnet-4-6"}),
            false,
        )
    );
}

#[test]
fn provider_cli_maps_describe_with_an_optional_account_and_refresh() {
    let own = Cli::try_parse_from(["lazooctl", "provider", "describe", "codex"]).unwrap();
    assert_eq!(
        command_request(&own.command),
        (
            "provider.describe",
            json!({"provider":"codex","accountId":null,"refresh":false}),
            false
        )
    );
    let account = Cli::try_parse_from([
        "lazooctl",
        "provider",
        "describe",
        "claude-code",
        "--account-id",
        SENDER_ID,
        "--refresh",
    ])
    .unwrap();
    assert_eq!(
        command_request(&account.command),
        (
            "provider.describe",
            json!({"provider":"claude-code","accountId":SENDER_ID,"refresh":true}),
            false
        )
    );
}

#[test]
fn employee_cli_maps_mutations_and_roster_refresh() {
    let create = Cli::try_parse_from([
        "lazooctl",
        "employee",
        "create",
        "Rhea",
        "--provider",
        "codex",
    ])
    .unwrap();
    let Command::Employee(EmployeeCommand::Create {
        authority_mode,
        checkout_policy,
        activation_policy,
        ..
    }) = &create.command
    else {
        panic!("expected employee create");
    };
    assert_eq!(*authority_mode, lazoo_protocol::AuthorityMode::Ask);
    assert_eq!(
        *checkout_policy,
        lazoo_protocol::EmployeeCheckoutPolicy::Isolated
    );
    assert_eq!(*activation_policy, lazoo_protocol::ActivationPolicy::Manual);
    let (method, params, follows) = command_request(&create.command);
    assert_eq!(method, "employee.create");
    assert_eq!(params["nativeSettings"], json!({}));
    assert_eq!(params["activationPolicy"], "manual");
    assert_eq!(
        params["idleTimeoutSeconds"], 0,
        "a new employee never idles out"
    );
    assert!(!follows);

    let employee_id = "00000000-0000-4000-8000-000000000001";
    let update = Cli::try_parse_from([
        "lazooctl",
        "employee",
        "update",
        employee_id,
        "--expected-revision",
        "1",
        "--role",
        "Lead",
        "--activation-policy",
        "notice-turns",
        "--idle-timeout-seconds",
        "900",
    ])
    .unwrap();
    let (method, params, _) = command_request(&update.command);
    assert_eq!(method, "employee.update");
    assert_eq!(params["activationPolicy"], "notice-turns");
    assert_eq!(params["idleTimeoutSeconds"], 900);
    let unchanged = Cli::try_parse_from([
        "lazooctl",
        "employee",
        "update",
        employee_id,
        "--expected-revision",
        "2",
        "--role",
        "Lead",
    ])
    .unwrap();
    assert!(
        command_request(&unchanged.command).1["idleTimeoutSeconds"].is_null(),
        "an update without the flag keeps the timeout"
    );

    let disable = Cli::try_parse_from([
        "lazooctl",
        "employee",
        "disable",
        employee_id,
        "--expected-revision",
        "2",
    ])
    .unwrap();
    assert_eq!(command_request(&disable.command).0, "employee.disable");

    let refresh = Cli::try_parse_from(["lazooctl", "roster", "refresh"]).unwrap();
    assert!(matches!(
        refresh.command,
        Command::Roster(RosterCommand::Refresh { .. })
    ));
    assert_eq!(command_request(&refresh.command).0, "roster.refresh");
}

#[test]
fn conversation_cli_maps_create_list_and_show() {
    let create = Cli::try_parse_from([
        "lazooctl",
        "--json",
        "conversation",
        "create",
        RECIPIENT_ID,
        "--title",
        "First task",
        "--idempotency-key",
        "create-conversation",
    ])
    .unwrap();
    assert!(create.json);
    assert!(matches!(
        create.command,
        Command::Conversation(ConversationCommand::Create { .. })
    ));
    assert_eq!(
        command_request(&create.command),
        (
            "conversation.create",
            json!({
                "projectId": null,
                "leadEmployeeId": RECIPIENT_ID,
                "title": "First task",
                "idempotencyKey": "create-conversation"
            }),
            false
        )
    );

    let list = Cli::try_parse_from([
        "lazooctl",
        "conversation",
        "list",
        "--after-sequence",
        "0",
        "--limit",
        "100",
    ])
    .unwrap();
    assert_eq!(
        command_request(&list.command),
        (
            "conversation.list",
            json!({"afterSequence": 0, "limit": 100}),
            false
        )
    );

    let show = Cli::try_parse_from(["lazooctl", "conversation", "show", CONVERSATION_ID]).unwrap();
    assert_eq!(
        command_request(&show.command),
        ("conversation.show", json!({"id": CONVERSATION_ID}), false)
    );

    let generated =
        Cli::try_parse_from(["lazooctl", "conversation", "create", RECIPIENT_ID]).unwrap();
    let generated_key = command_request(&generated.command).1["idempotencyKey"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(uuid::Uuid::parse_str(&generated_key).is_ok());
}

#[test]
fn turn_cli_maps_user_and_employee_submission() {
    let user = Cli::try_parse_from([
        "lazooctl",
        "turn",
        "submit",
        CONVERSATION_ID,
        "--text",
        "Reply with exactly READY",
        "--activate-if-needed",
        "--idempotency-key",
        "submit-user-turn",
    ])
    .unwrap();
    assert!(matches!(
        user.command,
        Command::Turn(TurnCommand::Submit { .. })
    ));
    assert_eq!(
        command_request(&user.command),
        (
            "turn.submit",
            json!({
                "conversationId": CONVERSATION_ID,
                "author": {"kind": "user"},
                "recipient": null,
                "taskId": null,
                "authorityMode": "ask",
                "text": "Reply with exactly READY",
                "activateIfNeeded": true,
                "maxAttempts": 3,
                "idempotencyKey": "submit-user-turn"
            }),
            false
        )
    );

    let employee = Cli::try_parse_from([
        "lazooctl",
        "turn",
        "submit",
        CONVERSATION_ID,
        "--author-employee",
        SENDER_ID,
        "--recipient-employee",
        RECIPIENT_ID,
        "--text",
        "status",
        "--idempotency-key",
        "submit-employee-turn",
    ])
    .unwrap();
    assert_eq!(
        command_request(&employee.command),
        (
            "turn.submit",
            json!({
                "conversationId": CONVERSATION_ID,
                "author": {"employeeId": SENDER_ID, "sessionId": null},
                "recipient": {"employeeId": RECIPIENT_ID, "sessionId": null},
                "taskId": null,
                "authorityMode": "ask",
                "text": "status",
                "activateIfNeeded": false,
                "maxAttempts": 3,
                "idempotencyKey": "submit-employee-turn"
            }),
            false
        )
    );

    let missing_recipient = Cli::try_parse_from([
        "lazooctl",
        "turn",
        "submit",
        CONVERSATION_ID,
        "--author-employee",
        SENDER_ID,
        "--text",
        "status",
    ]);
    assert!(missing_recipient.is_err());
}

#[test]
fn turn_cli_maps_retry_cancel_list_and_show() {
    for (arguments, method, expected) in [
        (
            vec![
                "lazooctl",
                "turn",
                "retry",
                TURN_ID,
                "--expected-revision",
                "3",
                "--idempotency-key",
                "retry-turn",
            ],
            "turn.retry",
            json!({
                "id": TURN_ID,
                "expectedRevision": 3,
                "idempotencyKey": "retry-turn"
            }),
        ),
        (
            vec![
                "lazooctl",
                "turn",
                "cancel",
                TURN_ID,
                "--expected-revision",
                "2",
                "--idempotency-key",
                "cancel-turn",
            ],
            "turn.cancel",
            json!({
                "id": TURN_ID,
                "expectedRevision": 2,
                "idempotencyKey": "cancel-turn"
            }),
        ),
        (
            vec![
                "lazooctl",
                "turn",
                "list",
                CONVERSATION_ID,
                "--after-sequence",
                "0",
                "--limit",
                "100",
            ],
            "turn.list",
            json!({
                "conversationId": CONVERSATION_ID,
                "afterSequence": 0,
                "limit": 100
            }),
        ),
        (
            vec!["lazooctl", "turn", "show", TURN_ID],
            "turn.show",
            json!({"id": TURN_ID}),
        ),
    ] {
        let cli = Cli::try_parse_from(arguments).unwrap();
        assert_eq!(command_request(&cli.command), (method, expected, false));
    }

    let generated = Cli::try_parse_from([
        "lazooctl",
        "turn",
        "retry",
        TURN_ID,
        "--expected-revision",
        "3",
    ])
    .unwrap();
    let generated_key = command_request(&generated.command).1["idempotencyKey"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(uuid::Uuid::parse_str(&generated_key).is_ok());
}

#[test]
fn conversation_and_turn_errors_use_exit_code_twelve() {
    for code in [
        "LZ-CONVERSATION-NOT-FOUND",
        "LZ-CONVERSATION-INVALID",
        "LZ-TURN-STALE",
        "LZ-TURN-UNCERTAIN",
    ] {
        assert_eq!(
            exit_code_for_rpc(&RpcError {
                code: code.to_owned(),
                message: "failure".to_owned(),
                data: None,
            }),
            12
        );
    }
}

#[test]
#[allow(clippy::too_many_lines)]
fn task_cli_maps_the_complete_workflow_and_turn_authority() {
    let cases = [
        (
            vec![
                "lazooctl",
                "task",
                "delegate",
                ROOT_TASK_ID,
                "--actor-employee",
                SENDER_ID,
                "--actor-session",
                SESSION_ID,
                "--assigned-employee",
                RECIPIENT_ID,
                "--objective",
                "inspect parser",
                "--references",
                "[]",
                "--requested-authority",
                "self-decision",
                "--roster-revision",
                "7",
                "--idempotency-key",
                "delegate-task",
            ],
            "task.delegate",
            json!({
                "parentTaskId": ROOT_TASK_ID,
                "actor": {"employeeId": SENDER_ID, "sessionId": SESSION_ID},
                "assignedEmployeeId": RECIPIENT_ID,
                "objective": "inspect parser",
                "references": [],
                "requestedAuthority": "self-decision",
                "rosterRevision": 7,
                "idempotencyKey": "delegate-task"
            }),
        ),
        (
            vec![
                "lazooctl",
                "task",
                "accept",
                TASK_ID,
                "--expected-revision",
                "1",
                "--idempotency-key",
                "accept-task",
            ],
            "task.accept",
            json!({"id": TASK_ID, "expectedRevision": 1, "idempotencyKey": "accept-task"}),
        ),
        (
            vec![
                "lazooctl",
                "task",
                "start",
                TASK_ID,
                "--expected-revision",
                "2",
                "--actor-employee",
                RECIPIENT_ID,
                "--actor-session",
                SESSION_ID,
                "--turn-id",
                TURN_ID,
                "--evidence",
                "{\"native\":true}",
                "--idempotency-key",
                "start-task",
            ],
            "task.start",
            json!({"id": TASK_ID, "expectedRevision": 2, "actor": {"employeeId": RECIPIENT_ID, "sessionId": SESSION_ID}, "turnId": TURN_ID, "evidence": {"native": true}, "idempotencyKey": "start-task"}),
        ),
        (
            vec![
                "lazooctl",
                "task",
                "report",
                TASK_ID,
                "--expected-revision",
                "3",
                "--actor-employee",
                RECIPIENT_ID,
                "--actor-session",
                SESSION_ID,
                "--kind",
                "failed",
                "--evidence",
                "{\"exitCode\":1}",
                "--failure-code",
                "worker-failed",
                "--failure-message",
                "worker failed",
                "--idempotency-key",
                "report-task",
            ],
            "task.report",
            json!({"id": TASK_ID, "expectedRevision": 3, "actor": {"employeeId": RECIPIENT_ID, "sessionId": SESSION_ID}, "kind": "failed", "evidence": {"exitCode": 1}, "failureCode": "worker-failed", "failureMessage": "worker failed", "idempotencyKey": "report-task"}),
        ),
        (
            vec![
                "lazooctl",
                "task",
                "cancel",
                TASK_ID,
                "--expected-revision",
                "3",
                "--evidence",
                "{\"reason\":\"stop\"}",
                "--idempotency-key",
                "cancel-task",
            ],
            "task.cancel",
            json!({"id": TASK_ID, "expectedRevision": 3, "actor": {"kind": "user"}, "evidence": {"reason": "stop"}, "idempotencyKey": "cancel-task"}),
        ),
        (
            vec![
                "lazooctl",
                "task",
                "resolve",
                TASK_ID,
                "--expected-revision",
                "4",
                "--resolution",
                "completed",
                "--evidence",
                "{\"verified\":true}",
                "--idempotency-key",
                "resolve-task",
            ],
            "task.resolve",
            json!({"id": TASK_ID, "expectedRevision": 4, "resolution": "completed", "evidence": {"verified": true}, "failureCode": null, "failureMessage": null, "idempotencyKey": "resolve-task"}),
        ),
        (
            vec![
                "lazooctl",
                "task",
                "list",
                "--after-sequence",
                "5",
                "--limit",
                "20",
                "--root-task-id",
                ROOT_TASK_ID,
                "--conversation-id",
                CONVERSATION_ID,
                "--assigned-employee-id",
                RECIPIENT_ID,
                "--state",
                "running",
            ],
            "task.list",
            json!({"afterSequence": 5, "limit": 20, "rootTaskId": ROOT_TASK_ID, "parentTaskId": null, "conversationId": CONVERSATION_ID, "projectId": null, "assignedEmployeeId": RECIPIENT_ID, "state": "running"}),
        ),
        (
            vec!["lazooctl", "task", "show", TASK_ID],
            "task.show",
            json!({"id": TASK_ID}),
        ),
    ];
    for (arguments, method, expected) in cases {
        let cli = Cli::try_parse_from(arguments).unwrap();
        assert!(matches!(cli.command, Command::Task(_)));
        assert_eq!(command_request(&cli.command), (method, expected, false));
    }

    let turn = Cli::try_parse_from([
        "lazooctl",
        "turn",
        "submit",
        CONVERSATION_ID,
        "--task-id",
        TASK_ID,
        "--authority-mode",
        "self-decision",
        "--text",
        "continue",
    ])
    .unwrap();
    let params = command_request(&turn.command).1;
    assert_eq!(params["taskId"], TASK_ID);
    assert_eq!(params["authorityMode"], "self-decision");

    let full_access = Cli::try_parse_from([
        "lazooctl",
        "turn",
        "submit",
        CONVERSATION_ID,
        "--authority-mode",
        "full-access",
        "--text",
        "continue",
    ])
    .unwrap();
    assert_eq!(
        command_request(&full_access.command).1["authorityMode"],
        "full-access"
    );

    let default_turn = Cli::try_parse_from([
        "lazooctl",
        "turn",
        "submit",
        CONVERSATION_ID,
        "--text",
        "begin",
    ])
    .unwrap();
    assert_eq!(
        command_request(&default_turn.command).1["authorityMode"],
        "ask"
    );
}

#[test]
fn task_errors_use_exit_code_thirteen() {
    for code in [
        "LZ-TASK-NOT-FOUND",
        "LZ-TASK-STALE",
        "LZ-TASK-STATE",
        "LZ-TASK-AUTHORITY-UNSUPPORTED",
        "LZ-TASK-INVALID",
    ] {
        assert_eq!(
            exit_code_for_rpc(&RpcError {
                code: code.to_owned(),
                message: "failure".to_owned(),
                data: None,
            }),
            13
        );
    }
}

#[test]
fn approval_cli_maps_list_show_and_bound_decisions() {
    const APPROVAL_ID: &str = "00000000-0000-4000-8000-00000000000a";
    let cases = [
        (
            vec![
                "lazooctl",
                "approval",
                "list",
                "--state",
                "pending",
                "--task-id",
                TASK_ID,
                "--limit",
                "5",
            ],
            "approval.list",
            json!({
                "afterSequence": 0,
                "limit": 5,
                "state": "pending",
                "turnId": null,
                "taskId": TASK_ID,
                "conversationId": null,
                "employeeId": null
            }),
        ),
        (
            vec!["lazooctl", "approval", "show", APPROVAL_ID],
            "approval.show",
            json!({"id": APPROVAL_ID}),
        ),
        (
            vec![
                "lazooctl",
                "approval",
                "approve",
                APPROVAL_ID,
                "--expected-revision",
                "1",
                "--idempotency-key",
                "approve-once",
            ],
            "approval.decide",
            json!({
                "id": APPROVAL_ID,
                "expectedRevision": 1,
                "decision": "approve",
                "idempotencyKey": "approve-once"
            }),
        ),
        (
            vec![
                "lazooctl",
                "approval",
                "decline",
                APPROVAL_ID,
                "--expected-revision",
                "1",
                "--idempotency-key",
                "decline-once",
            ],
            "approval.decide",
            json!({
                "id": APPROVAL_ID,
                "expectedRevision": 1,
                "decision": "decline",
                "idempotencyKey": "decline-once"
            }),
        ),
    ];
    for (arguments, method, params) in cases {
        let cli = Cli::try_parse_from(arguments).unwrap();
        let (actual_method, actual_params, follows) = command_request(&cli.command);
        assert_eq!(actual_method, method);
        assert_eq!(actual_params, params);
        assert!(!follows);
    }
    assert!(Cli::try_parse_from(["lazooctl", "approval", "list", "--state", "granted"]).is_err());
    assert!(
        Cli::try_parse_from(["lazooctl", "approval", "approve", APPROVAL_ID]).is_err(),
        "a decision must cite the approval revision it is bound to"
    );
}

#[test]
fn approval_errors_use_exit_code_fourteen() {
    for code in [
        "LZ-APPROVAL-INVALID",
        "LZ-APPROVAL-NOT-FOUND",
        "LZ-APPROVAL-STALE",
        "LZ-APPROVAL-STATE",
        "LZ-APPROVAL-OWNERSHIP",
    ] {
        assert_eq!(
            exit_code_for_rpc(&RpcError {
                code: code.to_owned(),
                message: String::new(),
                data: None,
            }),
            14
        );
    }
}

#[test]
fn incident_cli_maps_list_show_acknowledge_and_resolve() {
    const INCIDENT_ID: &str = "00000000-0000-4000-8000-00000000000b";
    let cases = [
        (
            vec![
                "lazooctl",
                "incident",
                "list",
                "--state",
                "open",
                "--priority",
                "priority",
                "--code",
                "LZ-SESSION-STALLED",
                "--limit",
                "5",
            ],
            "incident.list",
            json!({
                "afterSequence": 0,
                "limit": 5,
                "state": "open",
                "priority": "priority",
                "code": "LZ-SESSION-STALLED",
                "employeeId": null,
                "projectId": null,
                "escalation": null
            }),
        ),
        (
            vec!["lazooctl", "incident", "list", "--escalation", "user"],
            "incident.list",
            json!({
                "afterSequence": 0,
                "limit": 100,
                "state": null,
                "priority": null,
                "code": null,
                "employeeId": null,
                "projectId": null,
                "escalation": "user"
            }),
        ),
        (
            vec!["lazooctl", "incident", "show", INCIDENT_ID],
            "incident.show",
            json!({"id": INCIDENT_ID}),
        ),
        (
            vec![
                "lazooctl",
                "incident",
                "acknowledge",
                INCIDENT_ID,
                "--expected-revision",
                "2",
                "--idempotency-key",
                "ack-once",
            ],
            "incident.acknowledge",
            json!({
                "id": INCIDENT_ID,
                "expectedRevision": 2,
                "idempotencyKey": "ack-once"
            }),
        ),
        (
            vec![
                "lazooctl",
                "incident",
                "resolve",
                INCIDENT_ID,
                "--expected-revision",
                "3",
                "--idempotency-key",
                "resolve-once",
            ],
            "incident.resolve",
            json!({
                "id": INCIDENT_ID,
                "expectedRevision": 3,
                "idempotencyKey": "resolve-once"
            }),
        ),
    ];
    for (arguments, method, params) in cases {
        let cli = Cli::try_parse_from(arguments).unwrap();
        let (actual_method, actual_params, follows) = command_request(&cli.command);
        assert_eq!(actual_method, method);
        assert_eq!(actual_params, params);
        assert!(!follows);
    }
    assert!(Cli::try_parse_from(["lazooctl", "incident", "list", "--state", "closed"]).is_err());
    assert!(
        Cli::try_parse_from(["lazooctl", "incident", "list", "--escalation", "lead-only"]).is_err()
    );
    assert!(
        Cli::try_parse_from(["lazooctl", "incident", "resolve", INCIDENT_ID]).is_err(),
        "a resolution must cite the incident revision it is bound to"
    );
}

#[test]
fn incident_errors_use_exit_code_fifteen() {
    for code in [
        "LZ-INCIDENT-INVALID",
        "LZ-INCIDENT-NOT-FOUND",
        "LZ-INCIDENT-STALE",
        "LZ-INCIDENT-STATE",
        "LZ-INCIDENT-IDEMPOTENCY-CONFLICT",
    ] {
        assert_eq!(
            exit_code_for_rpc(&RpcError {
                code: code.to_owned(),
                message: String::new(),
                data: None,
            }),
            15
        );
    }
}

#[test]
fn incident_cli_maps_threshold_list_set_and_reset() {
    let request = |args: &[&str]| {
        let mut argv = vec!["lazooctl", "incident", "threshold"];
        argv.extend_from_slice(args);
        command_request(&Cli::try_parse_from(argv).unwrap().command)
    };
    assert_eq!(
        request(&["list"]),
        ("incident.threshold.list", json!({}), false)
    );
    assert_eq!(
        request(&["set", "LZ-SESSION-STALLED", "--occurrences", "2"]),
        (
            "incident.threshold.set",
            json!({"code": "LZ-SESSION-STALLED", "occurrences": 2, "windowSeconds": 300}),
            false
        )
    );
    assert_eq!(
        request(&[
            "set",
            "LZ-MESSAGE-TIMEOUT",
            "--occurrences",
            "5",
            "--window-seconds",
            "900"
        ]),
        (
            "incident.threshold.set",
            json!({"code": "LZ-MESSAGE-TIMEOUT", "occurrences": 5, "windowSeconds": 900}),
            false
        )
    );
    assert_eq!(
        request(&["reset", "LZ-SESSION-STALLED"]),
        (
            "incident.threshold.reset",
            json!({"code": "LZ-SESSION-STALLED"}),
            false
        )
    );
    assert!(
        Cli::try_parse_from([
            "lazooctl",
            "incident",
            "threshold",
            "set",
            "LZ-SESSION-STALLED"
        ])
        .is_err(),
        "--occurrences is required"
    );
}

#[test]
fn inbox_cli_maps_list_and_counts() {
    let request = |args: &[&str]| {
        let mut argv = vec!["lazooctl", "inbox"];
        argv.extend_from_slice(args);
        command_request(&Cli::try_parse_from(argv).unwrap().command)
    };
    assert_eq!(
        request(&["list"]),
        (
            "inbox.list",
            json!({"filter": "all", "limit": 200, "before": null}),
            false
        )
    );
    assert_eq!(
        request(&[
            "list",
            "--filter",
            "resolved",
            "--limit",
            "20",
            "--before",
            "2026-10-13T00:00:00Z|00000000-0000-4000-8000-000000000001"
        ]),
        (
            "inbox.list",
            json!({
                "filter": "resolved",
                "limit": 20,
                "before": "2026-10-13T00:00:00Z|00000000-0000-4000-8000-000000000001"
            }),
            false
        )
    );
    assert_eq!(request(&["counts"]), ("inbox.counts", json!({}), false));
    assert!(
        Cli::try_parse_from(["lazooctl", "inbox", "list", "--filter", "everything"]).is_err(),
        "the filter is one of the five Inbox filters"
    );
    let Command::Inbox(InboxCommand::List { filter, .. }) =
        Cli::try_parse_from(["lazooctl", "inbox", "list", "--filter", "incidents"])
            .unwrap()
            .command
    else {
        panic!("expected inbox list");
    };
    assert_eq!(filter, lazoo_protocol::InboxFilter::Incidents);
}

#[test]
fn session_and_system_cli_map_resources() {
    let request = |args: &[&str]| {
        let mut argv = vec!["lazooctl"];
        argv.extend_from_slice(args);
        command_request(&Cli::try_parse_from(argv).unwrap().command)
    };
    assert_eq!(
        request(&["session", "resources", SESSION_ID]),
        ("session.resources", json!({"id": SESSION_ID}), false)
    );
    assert_eq!(
        request(&["system", "resources"]),
        ("system.resources", json!({}), false)
    );
    assert!(
        Cli::try_parse_from(["lazooctl", "session", "resources"]).is_err(),
        "the session id is required"
    );
}

#[test]
fn conversation_cli_maps_rename_with_and_without_a_title() {
    let request = |args: &[&str]| {
        let mut argv = vec!["lazooctl", "conversation", "rename"];
        argv.extend_from_slice(args);
        command_request(&Cli::try_parse_from(argv).unwrap().command)
    };
    assert_eq!(
        request(&[
            CONVERSATION_ID,
            "--expected-revision",
            "2",
            "--title",
            "Parser fix"
        ]),
        (
            "conversation.rename",
            json!({"id": CONVERSATION_ID, "expectedRevision": 2, "title": "Parser fix"}),
            false
        )
    );
    assert_eq!(
        request(&[CONVERSATION_ID, "--expected-revision", "3"]),
        (
            "conversation.rename",
            json!({"id": CONVERSATION_ID, "expectedRevision": 3, "title": null}),
            false
        )
    );
    assert!(
        Cli::try_parse_from(["lazooctl", "conversation", "rename", CONVERSATION_ID]).is_err(),
        "--expected-revision is required"
    );
}

#[test]
fn provider_cli_maps_config() {
    let cli = Cli::try_parse_from(["lazooctl", "provider", "config"]).unwrap();
    assert_eq!(
        command_request(&cli.command),
        ("provider.config", json!({}), false)
    );
}

#[test]
fn provider_cli_maps_preview() {
    let cli = Cli::try_parse_from(["lazooctl", "provider", "preview"]).unwrap();
    assert_eq!(
        command_request(&cli.command),
        ("provider.config.preview", json!({}), false)
    );
}

#[test]
fn workspace_cli_maps_conversations_and_launcher() {
    let request = |args: &[&str]| {
        let mut argv = vec!["lazooctl", "workspace"];
        argv.extend_from_slice(args);
        command_request(&Cli::try_parse_from(argv).unwrap().command)
    };
    assert_eq!(
        request(&["conversations"]),
        (
            "workspace.conversations",
            json!({"projectId": null, "limit": 200, "before": null}),
            false
        )
    );
    assert_eq!(
        request(&[
            "conversations",
            "--project-id",
            CONVERSATION_ID,
            "--limit",
            "20",
            "--before",
            "x|y"
        ]),
        (
            "workspace.conversations",
            json!({"projectId": CONVERSATION_ID, "limit": 20, "before": "x|y"}),
            false
        )
    );
    assert_eq!(
        request(&["launcher"]),
        ("workspace.launcher", json!({"projectId": null}), false)
    );
    assert_eq!(
        request(&["launcher", "--project-id", CONVERSATION_ID]),
        (
            "workspace.launcher",
            json!({"projectId": CONVERSATION_ID}),
            false
        )
    );
}

#[test]
fn workspace_cli_maps_show() {
    let request = |args: &[&str]| {
        let mut argv = vec!["lazooctl", "workspace", "show"];
        argv.extend_from_slice(args);
        command_request(&Cli::try_parse_from(argv).unwrap().command)
    };
    assert_eq!(
        request(&[CONVERSATION_ID]),
        (
            "workspace.conversation",
            json!({"id": CONVERSATION_ID, "turnLimit": 50, "beforeTurnSequence": null}),
            false
        )
    );
    assert_eq!(
        request(&[CONVERSATION_ID, "--turn-limit", "5"]),
        (
            "workspace.conversation",
            json!({"id": CONVERSATION_ID, "turnLimit": 5, "beforeTurnSequence": null}),
            false
        )
    );
    assert_eq!(
        request(&[CONVERSATION_ID, "--before-turn-sequence", "42"]),
        (
            "workspace.conversation",
            json!({"id": CONVERSATION_ID, "turnLimit": 50, "beforeTurnSequence": 42}),
            false
        )
    );
}

fn adopt_args(arguments: &[&str]) -> lazooctl::SkillAdoptArgs {
    let mut line = vec!["lazooctl", "skill", "adopt"];
    line.extend_from_slice(arguments);
    match Cli::try_parse_from(line).unwrap().command {
        Command::Skill(SkillCommand::Adopt(args)) => args,
        other => panic!("{other:?}"),
    }
}

fn listed(name: &str, path: &str, checksum: &str, modified: &str) -> serde_json::Value {
    json!({"name":name,"path":path,"canonicalPath":path,"checksum":checksum,"modifiedAt":modified,
        "adoptable":true,"managed":false,"origin":"personal","kind":"real-dir","problems":[]})
}

#[test]
fn skill_adopt_needs_all_or_names_and_keeps_the_newest_copy_unless_told_otherwise() {
    assert!(Cli::try_parse_from(["lazooctl", "skill", "adopt"]).is_err());
    assert!(Cli::try_parse_from(["lazooctl", "skill", "adopt", "--all", "--name", "a"]).is_err());
    assert!(adopt_args(&["--all", "--dry-run"]).dry_run);
    assert_eq!(
        adopt_args(&["--name", "a", "b", "--name", "c"]).name,
        ["a", "b", "c"]
    );

    let list = json!({"revision": 4, "inventory": [
        listed("alpha", r"C:\h\.agents\skills\alpha", "x", "2026-01-02T00:00:00Z"),
        listed("beta", r"C:\h\.agents\skills\beta", "y", "2026-01-01T00:00:00Z"),
        listed("beta", r"C:\h\.claude\skills\beta", "z", "2026-01-03T00:00:00Z"),
        {"name":"gamma","path":r"C:\h\.agents\skills\gamma","canonicalPath":r"C:\h\.agents\skills\gamma",
         "checksum":null,"adoptable":false,"managed":false,"origin":"personal","kind":"real-dir",
         "problems":["source contains a symlink or junction"]},
        {"name":"managed","path":"C:/m","canonicalPath":"C:/m","checksum":"m","adoptable":false,
         "managed":true,"origin":"personal","kind":"link","problems":[]},
        {"name":"builtin","path":"C:/b","canonicalPath":"C:/b","checksum":"b","adoptable":false,
         "managed":false,"origin":"harness","kind":"real-dir","problems":[]},
    ]});
    let plan = adopt_plan(&list, &adopt_args(&["--all"])).unwrap();
    assert_eq!(
        plan.items,
        [
            json!({"name":"alpha","path":r"C:\h\.agents\skills\alpha","checksum":"x","seen":["x"]}),
            json!({"name":"beta","path":r"C:\h\.claude\skills\beta","checksum":"z","seen":["y","z"]}),
        ]
    );
    assert_eq!(plan.report["adopt"][1]["differs"], true);
    assert_eq!(plan.report["adopt"][0]["differs"], false);
    assert_eq!(
        plan.report["skipped"],
        json!([{"name":"gamma","reason":"source contains a symlink or junction"}])
    );

    let kept = adopt_plan(
        &list,
        &adopt_args(&["--name", "beta", "--keep", r"beta=c:/h/.agents/skills/beta"]),
    )
    .unwrap();
    assert_eq!(
        kept.items,
        [json!({"name":"beta","path":r"C:\h\.agents\skills\beta","checksum":"y","seen":["y","z"]})]
    );
    let twice = adopt_plan(
        &list,
        &adopt_args(&[
            "--name",
            "beta",
            "--keep",
            r"beta=c:/h/.agents/skills/beta",
            "--keep",
            "beta=C:/elsewhere",
        ]),
    )
    .unwrap_err();
    assert!(twice.contains("more than once"), "{twice}");
    // A copy that differs from the library's is not adoptable: skipped with --all, refused by name.
    let conflict = json!({"revision": 4, "inventory": [
        listed("alpha", r"C:\h\.agents\skills\alpha", "x", "2026-01-02T00:00:00Z"),
        {"name":"taken","path":"C:/t","canonicalPath":"C:/t","checksum":"t","adoptable":false,
         "managed":false,"origin":"personal","kind":"real-dir",
         "problems":["a different version of this skill is already in the library"]},
    ]});
    let plan = adopt_plan(&conflict, &adopt_args(&["--all"])).unwrap();
    assert_eq!(plan.items.len(), 1);
    assert_eq!(plan.report["skipped"][0]["name"], "taken");
    let named = adopt_plan(&conflict, &adopt_args(&["--name", "taken"])).unwrap_err();
    assert!(named.contains("already in the library"), "{named}");

    let refused = adopt_plan(&list, &adopt_args(&["--name", "gamma"])).unwrap_err();
    assert!(refused.contains("gamma cannot be adopted") && refused.contains("symlink"));
    assert!(adopt_plan(&list, &adopt_args(&["--name", "builtin"])).is_err());
    assert!(
        adopt_plan(
            &list,
            &adopt_args(&["--all", "--keep", "beta=C:/elsewhere"])
        )
        .is_err()
    );
    assert!(
        adopt_plan(
            &list,
            &adopt_args(&["--name", "alpha", "--keep", "beta=C:/x"])
        )
        .is_err()
    );
    assert_eq!(
        command_request(
            &Cli::try_parse_from(["lazooctl", "skill", "adopt", "--all"])
                .unwrap()
                .command
        )
        .0,
        "skill.list"
    );
}

#[test]
fn launch_flags_after_the_separator_are_sent_as_written() {
    let cli = Cli::try_parse_from([
        "lazooctl",
        "provider",
        "launch",
        "set",
        "codex",
        "--expected-revision",
        "2",
        "--",
        "--strict-config",
        "--enable",
        "a b",
    ])
    .unwrap();
    let (method, params, _) = command_request(&cli.command);
    assert_eq!(method, "provider.launch.set");
    assert_eq!(
        params,
        serde_json::json!({
            "provider": "codex",
            "args": ["--strict-config", "--enable", "a b"],
            "expectedRevision": 2
        })
    );

    let cli =
        Cli::try_parse_from(["lazooctl", "provider", "launch", "show", "claude-code"]).unwrap();
    let (method, params, _) = command_request(&cli.command);
    assert_eq!(method, "provider.launch.show");
    assert_eq!(params, serde_json::json!({"provider": "claude-code"}));
}
