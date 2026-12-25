use std::{fmt::Write as _, fs, path::Path};

use lazoo_protocol::CheckoutMode;
use lazoo_runtime::DataRoot;
use lazoo_store::{RegisterProjectInput, Store, StoreError};
use tempfile::tempdir;

fn registration(key: &str, path: &Path) -> RegisterProjectInput {
    RegisterProjectInput {
        request_id: format!("request-{key}"),
        idempotency_key: key.to_owned(),
        repository_identity: format!("identity-{}", path.display()),
        canonical_path: path.to_path_buf(),
        display_name: "Example".to_owned(),
        checkout_mode: CheckoutMode::Isolated,
    }
}

fn assert_no_foreign_key_violations(database: &Path) {
    use rusqlite::Connection;

    let connection = Connection::open(database).unwrap();
    let violations: i64 = connection
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(violations, 0);
}

#[test]
fn store_enables_wal_foreign_keys_and_schema_version() {
    let temporary = tempdir().unwrap();
    let store = Store::open_path(temporary.path().join("lazoo.db")).unwrap();

    let status = store.status().unwrap();

    assert_eq!(status.schema_version, 25);
    assert_eq!(status.journal_mode.to_lowercase(), "wal");
    assert!(status.foreign_keys);
    assert_no_foreign_key_violations(&temporary.path().join("lazoo.db"));
}

#[test]
fn version_one_database_upgrades_to_version_eight_without_rewriting_version_one() {
    use rusqlite::{Connection, params};
    use sha2::{Digest, Sha256};

    let temporary = tempdir().unwrap();
    let database = temporary.path().join("lazoo.db");
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TEXT NOT NULL
            );",
        )
        .unwrap();
    let migration = include_str!("../../../migrations/0001_control_plane.sql");
    connection.execute_batch(migration).unwrap();
    let mut checksum = String::with_capacity(64);
    for byte in Sha256::digest(migration.as_bytes()) {
        write!(&mut checksum, "{byte:02x}").unwrap();
    }
    connection
        .execute(
            "INSERT INTO schema_migrations (version, checksum, applied_at)
             VALUES (1, ?1, '2026-08-28T00:00:00Z')",
            params![checksum],
        )
        .unwrap();
    drop(connection);

    let store = Store::open_path(&database).unwrap();

    assert_eq!(store.status().unwrap().schema_version, 25);
    store
        .execute_for_test(
            "INSERT INTO employees (
                id, name, provider, role, instructions, native_settings_json,
                authority_mode, checkout_policy, enabled, configuration_revision,
                created_at, updated_at
             ) VALUES (
                '00000000-0000-4000-8000-000000000001', 'Rhea', 'codex', '', '',
                '{}', 'ask', 'isolated', 1, 1,
                '2026-08-30T00:00:00Z', '2026-08-30T00:00:00Z'
             )",
        )
        .unwrap();
    assert_no_foreign_key_violations(&database);
}

#[test]
fn version_two_database_upgrades_to_version_seven_with_session_tables() {
    use rusqlite::{Connection, params};
    use sha2::{Digest, Sha256};

    let temporary = tempdir().unwrap();
    let database = temporary.path().join("lazoo.db");
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TEXT NOT NULL
            );",
        )
        .unwrap();
    for (version, migration) in [
        (
            1,
            include_str!("../../../migrations/0001_control_plane.sql"),
        ),
        (
            2,
            include_str!("../../../migrations/0002_employee_roster.sql"),
        ),
    ] {
        connection.execute_batch(migration).unwrap();
        let mut checksum = String::with_capacity(64);
        for byte in Sha256::digest(migration.as_bytes()) {
            write!(&mut checksum, "{byte:02x}").unwrap();
        }
        connection
            .execute(
                "INSERT INTO schema_migrations (version, checksum, applied_at)
                 VALUES (?1, ?2, '2026-08-30T00:00:00Z')",
                params![version, checksum],
            )
            .unwrap();
    }
    drop(connection);

    let store = Store::open_path(&database).unwrap();

    assert_eq!(store.status().unwrap().schema_version, 25);
    store
        .execute_for_test(
            "INSERT INTO employees (
                id, name, provider, role, instructions, native_settings_json,
                authority_mode, checkout_policy, enabled, configuration_revision,
                created_at, updated_at
             ) VALUES (
                '00000000-0000-4000-8000-000000000001', 'Rhea', 'codex', '', '',
                '{}', 'ask', 'isolated', 1, 1,
                '2026-08-31T00:00:00Z', '2026-08-31T00:00:00Z'
             );
             INSERT INTO employee_sessions (
                id, employee_id, employee_configuration_revision, provider, state,
                revision, owner_boot_id, created_at, updated_at
             ) VALUES (
                '00000000-0000-4000-8000-000000000002',
                '00000000-0000-4000-8000-000000000001', 1, 'codex', 'starting', 1,
                '00000000-0000-4000-8000-000000000003',
                '2026-08-31T00:00:00Z', '2026-08-31T00:00:00Z'
             )",
        )
        .unwrap();
    assert_no_foreign_key_violations(&database);
}

#[test]
fn version_three_database_upgrades_to_version_seven_with_message_tables() {
    use rusqlite::{Connection, params};
    use sha2::{Digest, Sha256};

    let temporary = tempdir().unwrap();
    let database = temporary.path().join("lazoo.db");
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TEXT NOT NULL
            );",
        )
        .unwrap();
    for (version, migration) in [
        (
            1,
            include_str!("../../../migrations/0001_control_plane.sql"),
        ),
        (
            2,
            include_str!("../../../migrations/0002_employee_roster.sql"),
        ),
        (
            3,
            include_str!("../../../migrations/0003_employee_sessions.sql"),
        ),
    ] {
        connection.execute_batch(migration).unwrap();
        let mut checksum = String::with_capacity(64);
        for byte in Sha256::digest(migration.as_bytes()) {
            write!(&mut checksum, "{byte:02x}").unwrap();
        }
        connection
            .execute(
                "INSERT INTO schema_migrations (version, checksum, applied_at)
                 VALUES (?1, ?2, '2026-09-02T00:00:00Z')",
                params![version, checksum],
            )
            .unwrap();
    }
    drop(connection);

    let store = Store::open_path(&database).unwrap();

    assert_eq!(store.status().unwrap().schema_version, 25);
    store
        .execute_for_test(
            "INSERT INTO employees (
                id, name, provider, role, instructions, native_settings_json,
                authority_mode, checkout_policy, enabled, configuration_revision,
                created_at, updated_at
             ) VALUES (
                '00000000-0000-4000-8000-000000000001', 'Rhea', 'codex', '', '',
                '{}', 'ask', 'isolated', 1, 1,
                '2026-09-02T00:00:00Z', '2026-09-02T00:00:00Z'
             );
             INSERT INTO messages (
                id, envelope_version, idempotency_key, correlation_id,
                sender_kind, sender_employee_id, recipient_employee_id, kind, body_json,
                references_json, created_at
             ) VALUES (
                '00000000-0000-4000-8000-000000000002', 1, 'message-1',
                '00000000-0000-4000-8000-000000000002',
                'employee',
                '00000000-0000-4000-8000-000000000001',
                '00000000-0000-4000-8000-000000000001', 'peer', '{}', '[]',
                '2026-09-02T00:00:00Z'
             )",
        )
        .unwrap();
    assert_no_foreign_key_violations(&database);
}

#[test]
#[allow(clippy::too_many_lines)]
fn version_four_database_upgrades_to_version_seven_without_losing_message_history() {
    use lazoo_protocol::{MessageDeliveryState, MessageSender};
    use rusqlite::{Connection, params};
    use sha2::{Digest, Sha256};
    use uuid::Uuid;

    let temporary = tempdir().unwrap();
    let database = temporary.path().join("lazoo.db");
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TEXT NOT NULL
             );",
        )
        .unwrap();
    for (version, migration) in [
        (
            1,
            include_str!("../../../migrations/0001_control_plane.sql"),
        ),
        (
            2,
            include_str!("../../../migrations/0002_employee_roster.sql"),
        ),
        (
            3,
            include_str!("../../../migrations/0003_employee_sessions.sql"),
        ),
        (
            4,
            include_str!("../../../migrations/0004_collaboration_bus.sql"),
        ),
    ] {
        connection.execute_batch(migration).unwrap();
        let mut checksum = String::with_capacity(64);
        for byte in Sha256::digest(migration.as_bytes()) {
            write!(&mut checksum, "{byte:02x}").unwrap();
        }
        connection
            .execute(
                "INSERT INTO schema_migrations (version, checksum, applied_at)
                 VALUES (?1, ?2, '2026-09-03T00:00:00Z')",
                params![version, checksum],
            )
            .unwrap();
    }

    let employee_id = Uuid::parse_str("00000000-0000-4000-8000-000000000001").unwrap();
    let message_id = Uuid::parse_str("00000000-0000-4000-8000-000000000002").unwrap();
    let attempt_id = Uuid::parse_str("00000000-0000-4000-8000-000000000003").unwrap();
    connection
        .execute_batch(
            "INSERT INTO employees (
                id, name, provider, role, instructions, native_settings_json,
                authority_mode, checkout_policy, enabled, configuration_revision,
                created_at, updated_at
             ) VALUES (
                '00000000-0000-4000-8000-000000000001', 'Rhea', 'codex', '', '',
                '{}', 'ask', 'isolated', 1, 1,
                '2026-09-03T00:00:00Z', '2026-09-03T00:00:00Z'
             );
             INSERT INTO messages (
                id, envelope_version, idempotency_key, correlation_id,
                sender_employee_id, recipient_employee_id, kind, body_json,
                references_json, created_at
             ) VALUES (
                '00000000-0000-4000-8000-000000000002', 1, 'message-1',
                '00000000-0000-4000-8000-000000000002',
                '00000000-0000-4000-8000-000000000001',
                '00000000-0000-4000-8000-000000000001', 'peer',
                '{\"text\":\"hello\"}', '[]', '2026-09-03T00:00:00Z'
             );
             INSERT INTO message_deliveries (
                message_id, state, revision, attempt_count, max_attempts,
                acknowledged_at, updated_at
             ) VALUES (
                '00000000-0000-4000-8000-000000000002', 'acknowledged', 3, 1, 3,
                '2026-09-03T00:00:02Z', '2026-09-03T00:00:02Z'
             );
             INSERT INTO message_delivery_attempts (
                id, message_id, attempt_number, state, started_at, finished_at,
                acknowledgement_key, acknowledgement_evidence_json
             ) VALUES (
                '00000000-0000-4000-8000-000000000003',
                '00000000-0000-4000-8000-000000000002', 1, 'acknowledged',
                '2026-09-03T00:00:01Z', '2026-09-03T00:00:02Z', 'native-turn-1',
                '{\"progress\":true}'
             );
             INSERT INTO message_commands (
                scope, idempotency_key, request_id, message_id, created_at
             ) VALUES (
                'message.send', 'message-1', 'request-message-1',
                '00000000-0000-4000-8000-000000000002', '2026-09-03T00:00:00Z'
             );",
        )
        .unwrap();
    drop(connection);

    let store = Store::open_path(&database).unwrap();
    assert_eq!(store.status().unwrap().schema_version, 25);

    let message = store.get_message(message_id).unwrap();
    assert_eq!(message.envelope.version, 1);
    assert_eq!(
        message.envelope.sender,
        MessageSender::Employee(lazoo_protocol::MessageEndpoint {
            employee_id,
            session_id: None,
        })
    );
    assert_eq!(message.delivery.state, MessageDeliveryState::Acknowledged);
    assert_eq!(message.delivery.revision, 3);
    assert_eq!(message.attempts.len(), 1);
    assert_eq!(message.attempts[0].id, attempt_id);
    assert_eq!(
        message.attempts[0].acknowledgement_key.as_deref(),
        Some("native-turn-1")
    );
    assert_no_foreign_key_violations(&database);
}

#[test]
#[allow(clippy::too_many_lines)]
fn version_five_turns_backfill_conservative_task_identity_and_state() {
    use rusqlite::{Connection, params};
    use sha2::{Digest, Sha256};
    use uuid::Uuid;

    let temporary = tempdir().unwrap();
    let database = temporary.path().join("lazoo.db");
    let connection = Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TEXT NOT NULL
             );",
        )
        .unwrap();
    for (version, migration) in [
        (
            1,
            include_str!("../../../migrations/0001_control_plane.sql"),
        ),
        (
            2,
            include_str!("../../../migrations/0002_employee_roster.sql"),
        ),
        (
            3,
            include_str!("../../../migrations/0003_employee_sessions.sql"),
        ),
        (
            4,
            include_str!("../../../migrations/0004_collaboration_bus.sql"),
        ),
        (
            5,
            include_str!("../../../migrations/0005_conversations.sql"),
        ),
    ] {
        connection.execute_batch(migration).unwrap();
        let mut checksum = String::with_capacity(64);
        for byte in Sha256::digest(migration.as_bytes()) {
            write!(&mut checksum, "{byte:02x}").unwrap();
        }
        connection
            .execute(
                "INSERT INTO schema_migrations (version, checksum, applied_at)
                 VALUES (?1, ?2, '2026-09-04T00:00:00Z')",
                params![version, checksum],
            )
            .unwrap();
    }

    let employee_id = Uuid::from_u128(1);
    let conversation_id = Uuid::from_u128(2);
    connection
        .execute(
            "INSERT INTO employees (
                id, name, provider, role, instructions, native_settings_json,
                authority_mode, checkout_policy, enabled, configuration_revision,
                created_at, updated_at
             ) VALUES (?1, 'Rhea', 'codex', 'Lead', '', '{}', 'full-autonomy',
                'isolated', 1, 7, ?2, ?2)",
            params![employee_id.to_string(), "2026-09-04T00:00:00Z"],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO conversations (
                id, contract_version, lead_employee_id,
                lead_employee_configuration_revision, revision, created_at, updated_at
             ) VALUES (?1, 1, ?2, 7, 1, ?3, ?3)",
            params![
                conversation_id.to_string(),
                employee_id.to_string(),
                "2026-09-04T00:00:00Z"
            ],
        )
        .unwrap();

    let mappings = [
        ("recorded", "accepted"),
        ("submitting", "running"),
        ("accepted", "running"),
        ("completed", "completed"),
        ("retryable-failed", "accepted"),
        ("terminal-failed", "failed"),
        ("cancelled", "cancelled"),
        ("uncertain", "uncertain"),
    ];
    let mut user_turn_ids = Vec::new();
    for (index, (turn_state, _)) in mappings.iter().enumerate() {
        for (author_offset, author_kind) in ["user", "employee"].iter().enumerate() {
            let ordinal = u128::try_from(index * 2 + author_offset + 10).unwrap();
            let turn_id = Uuid::from_u128(ordinal);
            let message_id = Uuid::from_u128(ordinal + 100);
            if *author_kind == "user" {
                user_turn_ids.push(turn_id);
            }
            connection
                .execute(
                    "INSERT INTO messages (
                        id, envelope_version, idempotency_key, correlation_id, sender_kind,
                        sender_employee_id, recipient_employee_id, conversation_id, task_id,
                        kind, body_json, references_json, created_at
                     ) VALUES (?1, 2, ?2, ?1, ?3, ?4, ?5, ?6, ?7, 'peer', '{}', '[]', ?8)",
                    params![
                        message_id.to_string(),
                        format!("legacy-message-{ordinal}"),
                        author_kind,
                        (*author_kind == "employee").then(|| employee_id.to_string()),
                        employee_id.to_string(),
                        conversation_id.to_string(),
                        turn_id.to_string(),
                        "2026-09-04T00:00:00Z",
                    ],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO conversation_turns (
                        id, contract_version, conversation_id, author_kind, author_employee_id,
                        recipient_employee_id, recipient_employee_configuration_revision, text,
                        message_id, correlation_id, state, revision, created_at, updated_at
                     ) VALUES (?1, 1, ?2, ?3, ?4, ?5, 7, ?6, ?7, ?7, ?8, 1, ?9, ?9)",
                    params![
                        turn_id.to_string(),
                        conversation_id.to_string(),
                        author_kind,
                        (*author_kind == "employee").then(|| employee_id.to_string()),
                        employee_id.to_string(),
                        format!("legacy {author_kind} {turn_state}"),
                        message_id.to_string(),
                        turn_state,
                        "2026-09-04T00:00:00Z",
                    ],
                )
                .unwrap();
        }
    }
    connection
        .execute(
            "INSERT INTO turn_commands (scope, idempotency_key, request_id, turn_id, created_at)
             VALUES ('turn.record', 'legacy-command', 'legacy-request', ?1, ?2)",
            params![user_turn_ids[0].to_string(), "2026-09-04T00:00:00Z"],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO audit_events (id, event_type, payload_json, created_at)
             VALUES (?1, 'legacy.event', '{}', ?2)",
            params![Uuid::from_u128(500).to_string(), "2026-09-04T00:00:00Z"],
        )
        .unwrap();
    drop(connection);

    let store = Store::open_path(&database).unwrap();
    assert_eq!(store.status().unwrap().schema_version, 25);
    drop(store);

    let connection = Connection::open(&database).unwrap();
    let task_count: i64 = connection
        .query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
        .unwrap();
    assert_eq!(task_count, 8);
    for (turn_state, task_state) in mappings {
        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*)
                 FROM conversation_turns turn
                 JOIN tasks task ON task.id = turn.task_id
                 JOIN messages message ON message.id = turn.message_id
                 WHERE turn.author_kind = 'user' AND turn.state = ?1
                   AND task.id = turn.id AND task.root_task_id = turn.id
                   AND task.state = ?2
                   AND task.requested_authority = 'ask'
                   AND task.effective_authority = 'ask'
                   AND message.task_id = turn.id",
                params![turn_state, task_state],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "missing user backfill for {turn_state}");
    }
    let employee_links: i64 = connection
        .query_row(
            "SELECT COUNT(*)
             FROM conversation_turns turn
             JOIN messages message ON message.id = turn.message_id
             WHERE turn.author_kind = 'employee'
               AND (turn.task_id IS NOT NULL OR message.task_id IS NOT NULL)",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(employee_links, 0);
    let command_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM turn_commands WHERE idempotency_key = 'legacy-command'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(command_count, 1);
    let event_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM audit_events WHERE event_type = 'legacy.event'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(event_count, 1);
    assert_no_foreign_key_violations(&database);
}

#[test]
fn project_registration_is_atomic_and_idempotent() {
    let temporary = tempdir().unwrap();
    let store = Store::open_path(temporary.path().join("lazoo.db")).unwrap();
    let input = registration("same-key", temporary.path());

    let first = store.register_project(&input).unwrap();
    let second = store.register_project(&input).unwrap();

    assert_eq!(first, second);
    assert_eq!(store.list_projects().unwrap().len(), 1);
    assert_eq!(store.list_events(0, 100).unwrap().len(), 1);
    assert_eq!(store.status().unwrap().outbox_pending, 1);
}

#[test]
fn same_repository_with_a_new_command_is_a_conflict() {
    let temporary = tempdir().unwrap();
    let store = Store::open_path(temporary.path().join("lazoo.db")).unwrap();
    store
        .register_project(&registration("first", temporary.path()))
        .unwrap();

    let error = store
        .register_project(&registration("second", temporary.path()))
        .unwrap_err();

    assert!(matches!(error, StoreError::ProjectConflict { .. }));
}

#[test]
fn audit_sequence_continues_after_reopen_and_outbox_replays() {
    let temporary = tempdir().unwrap();
    let database = temporary.path().join("lazoo.db");
    let store = Store::open_path(&database).unwrap();
    let first = store
        .register_project(&registration("first", temporary.path()))
        .unwrap();
    assert_eq!(first.event_sequence, 1);
    drop(store);

    let store = Store::open_path(&database).unwrap();
    let published = store.publish_pending_outbox().unwrap();

    assert_eq!(published.len(), 1);
    assert_eq!(published[0].sequence, 1);
    assert_eq!(store.status().unwrap().outbox_pending, 0);
}

#[test]
fn changed_applied_migration_checksum_is_rejected() {
    let temporary = tempdir().unwrap();
    let database = temporary.path().join("lazoo.db");
    let store = Store::open_path(&database).unwrap();
    store
        .execute_for_test("UPDATE schema_migrations SET checksum = 'changed' WHERE version = 1")
        .unwrap();
    drop(store);

    let error = Store::open_path(database).unwrap_err();

    assert!(matches!(
        error,
        StoreError::MigrationChecksum { version: 1 }
    ));
}

#[test]
fn emergency_segments_import_exactly_once_and_reconcile() {
    let temporary = tempdir().unwrap();
    let root = DataRoot::from_path(temporary.path());
    root.ensure().unwrap();
    let pending = root.spool_pending().join("incident-1.ndjson");
    fs::write(
        &pending,
        concat!(
            r#"{"incident_id":"incident-1","code":"LZ-DAEMON-UNAVAILABLE","#,
            r#""message":"restart budget exhausted","occurred_at":"2026-08-28T00:00:00Z"}"#,
            "\n"
        ),
    )
    .unwrap();
    let store = Store::open_path(root.state_db()).unwrap();

    assert_eq!(store.import_pending_incidents(&root).unwrap(), 1);
    assert_eq!(store.import_pending_incidents(&root).unwrap(), 0);
    assert_eq!(store.status().unwrap().emergency_incident_count, 1);
    assert!(!pending.exists());
    assert!(root.spool_reconciled().join("incident-1.ndjson").exists());
}

/// A database with exactly these migrations applied and recorded, as an older Lazoo left it.
fn database_at(
    migrations: &[&str],
) -> (tempfile::TempDir, std::path::PathBuf, rusqlite::Connection) {
    use rusqlite::params;
    use sha2::{Digest, Sha256};

    let temporary = tempdir().unwrap();
    let database = temporary.path().join("lazoo.db");
    let connection = rusqlite::Connection::open(&database).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TEXT NOT NULL
            );",
        )
        .unwrap();
    for (index, migration) in migrations.iter().enumerate() {
        connection.execute_batch(migration).unwrap();
        let mut checksum = String::with_capacity(64);
        for byte in Sha256::digest(migration.as_bytes()) {
            write!(&mut checksum, "{byte:02x}").unwrap();
        }
        connection
            .execute(
                "INSERT INTO schema_migrations (version, checksum, applied_at)
                 VALUES (?1, ?2, '2026-10-10T00:00:00Z')",
                params![i64::try_from(index + 1).unwrap(), checksum],
            )
            .unwrap();
    }
    (temporary, database, connection)
}

#[test]
fn version_eleven_priority_incidents_upgrade_straight_to_the_user() {
    use lazoo_protocol::{IncidentEscalation, IncidentEscalationReason};
    use rusqlite::params;

    let migrations = [
        include_str!("../../../migrations/0001_control_plane.sql"),
        include_str!("../../../migrations/0002_employee_roster.sql"),
        include_str!("../../../migrations/0003_employee_sessions.sql"),
        include_str!("../../../migrations/0004_collaboration_bus.sql"),
        include_str!("../../../migrations/0005_conversations.sql"),
        include_str!("../../../migrations/0006_task_graph.sql"),
        include_str!("../../../migrations/0007_task_dispatch.sql"),
        include_str!("../../../migrations/0008_approvals.sql"),
        include_str!("../../../migrations/0009_incidents.sql"),
        include_str!("../../../migrations/0010_activation_policy.sql"),
        include_str!("../../../migrations/0011_idle_suspension.sql"),
    ];
    let (_temporary, database, connection) = database_at(&migrations);
    for (id, priority, state) in [
        (1, "priority", "open"),
        (2, "priority", "resolved"),
        (3, "normal", "open"),
    ] {
        connection
            .execute(
                "INSERT INTO incidents (
                    id, contract_version, code, fingerprint, title, explanation, next_action,
                    source, detail_json, occurrences, window_occurrences, first_occurred_at,
                    last_occurred_at, window_started_at, priority, state, revision, created_at,
                    updated_at, resolved_at
                 ) VALUES (
                    ?1, 1, 'LZ-PROCESS-EXIT', ?1, 'Exit', 'Exited.', 'Inspect.', 'daemon', '{}',
                    3, 3, ?2, ?2, ?2, ?3, ?4, 1, ?2, ?2,
                    CASE WHEN ?4 = 'resolved' THEN ?2 END
                 )",
                params![
                    uuid::Uuid::from_u128(id).to_string(),
                    "2026-10-09T00:00:00+00:00",
                    priority,
                    state,
                ],
            )
            .unwrap();
    }
    drop(connection);

    let store = Store::open_path(&database).unwrap();
    assert_eq!(store.status().unwrap().schema_version, 25);
    let open_priority = store.get_incident(uuid::Uuid::from_u128(1)).unwrap();
    assert_eq!(open_priority.escalation, IncidentEscalation::User);
    assert_eq!(
        open_priority.escalation_reason,
        Some(IncidentEscalationReason::SchemaUpgrade)
    );
    assert_eq!(
        open_priority.escalated_at.as_deref(),
        Some("2026-10-09T00:00:00+00:00")
    );
    assert!(open_priority.remedies.is_empty());
    // Unannounced until the daemon's first pass, which names them in one notification.
    assert!(open_priority.user_notified_at.is_none());
    for untouched in [2, 3] {
        let incident = store
            .get_incident(uuid::Uuid::from_u128(untouched))
            .unwrap();
        assert_eq!(incident.escalation, IncidentEscalation::None);
        assert!(incident.escalation_reason.is_none());
    }
    drop(store);
    assert_no_foreign_key_violations(&database);
}

#[test]
fn version_thirteen_incident_notices_upgrade_as_priority_messages() {
    use lazoo_protocol::MessagePriority;
    use rusqlite::params;

    let migrations = [
        include_str!("../../../migrations/0001_control_plane.sql"),
        include_str!("../../../migrations/0002_employee_roster.sql"),
        include_str!("../../../migrations/0003_employee_sessions.sql"),
        include_str!("../../../migrations/0004_collaboration_bus.sql"),
        include_str!("../../../migrations/0005_conversations.sql"),
        include_str!("../../../migrations/0006_task_graph.sql"),
        include_str!("../../../migrations/0007_task_dispatch.sql"),
        include_str!("../../../migrations/0008_approvals.sql"),
        include_str!("../../../migrations/0009_incidents.sql"),
        include_str!("../../../migrations/0010_activation_policy.sql"),
        include_str!("../../../migrations/0011_idle_suspension.sql"),
        include_str!("../../../migrations/0012_lead_remediation.sql"),
        include_str!("../../../migrations/0013_user_notifications.sql"),
    ];
    let (_temporary, database, connection) = database_at(&migrations);
    connection
        .execute(
            "INSERT INTO employees (
                id, name, provider, role, instructions, native_settings_json,
                authority_mode, checkout_policy, enabled, configuration_revision,
                created_at, updated_at
             ) VALUES (?1, 'Rhea', 'codex', '', '', '{}', 'ask', 'isolated', 1, 1, ?2, ?2)",
            params![uuid::Uuid::from_u128(1).to_string(), "2026-10-11T00:00:00Z"],
        )
        .unwrap();
    // An incident notice, a result notice, and a peer message written before schema 14.
    for (id, kind, body) in [
        (
            2,
            "status",
            r#"{"kind":"incident-notice","text":"Priority incident"}"#,
        ),
        (3, "result", r#"{"kind":"task-result","text":"Done"}"#),
        (
            4,
            "peer",
            r#"{"kind":"peer-message","text":"Which token?"}"#,
        ),
    ] {
        let message_id = uuid::Uuid::from_u128(id).to_string();
        connection
            .execute(
                "INSERT INTO messages (
                    id, envelope_version, idempotency_key, correlation_id, sender_kind,
                    sender_employee_id, recipient_employee_id, kind, body_json,
                    references_json, created_at
                 ) VALUES (?1, 1, ?1, ?1, 'employee', ?2, ?2, ?3, ?4, '[]', ?5)",
                params![
                    message_id,
                    uuid::Uuid::from_u128(1).to_string(),
                    kind,
                    body,
                    "2026-10-11T00:00:00Z"
                ],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO message_deliveries (
                    message_id, state, revision, attempt_count, max_attempts, updated_at
                 ) VALUES (?1, 'queued', 1, 0, 3, ?2)",
                params![message_id, "2026-10-11T00:00:00Z"],
            )
            .unwrap();
    }
    drop(connection);

    let store = Store::open_path(&database).unwrap();
    assert_eq!(store.status().unwrap().schema_version, 25);
    for (id, priority) in [
        (2, MessagePriority::Priority),
        (3, MessagePriority::Normal),
        (4, MessagePriority::Normal),
    ] {
        let message = store.get_message(uuid::Uuid::from_u128(id)).unwrap();
        assert_eq!(message.envelope.priority, priority, "message {id}");
    }
    drop(store);
    assert_no_foreign_key_violations(&database);
}

/// Two completed Home turns with the schema-18 archive rows: one archive and one error intent,
/// both inserted positionally as that schema laid them out.
fn seed_schema_eighteen_archives(connection: &rusqlite::Connection) {
    use rusqlite::params;

    let at = "2026-10-17T00:00:00Z";
    let employee = uuid::Uuid::from_u128(1).to_string();
    let conversation = uuid::Uuid::from_u128(2).to_string();
    let archived_turn = uuid::Uuid::from_u128(3).to_string();
    let pending_turn = uuid::Uuid::from_u128(4).to_string();
    connection
        .execute(
            "INSERT INTO employees (
                id, name, provider, role, instructions, native_settings_json,
                authority_mode, checkout_policy, enabled, configuration_revision,
                created_at, updated_at
             ) VALUES (?1, 'Rhea', 'codex', '', '', '{}', 'ask', 'isolated', 1, 1, ?2, ?2)",
            params![employee, at],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO conversations (
                id, contract_version, project_id, lead_employee_id,
                lead_employee_configuration_revision, revision, created_at, updated_at
             ) VALUES (?1, 1, NULL, ?2, 1, 1, ?3, ?3)",
            params![conversation, employee, at],
        )
        .unwrap();
    for turn in [&archived_turn, &pending_turn] {
        connection
            .execute(
                "INSERT INTO messages (
                    id, envelope_version, idempotency_key, correlation_id, sender_kind,
                    sender_employee_id, recipient_employee_id, kind, body_json,
                    references_json, created_at
                 ) VALUES (?1, 1, ?1, ?1, 'employee', ?2, ?2, 'peer', '{}', '[]', ?3)",
                params![turn, employee, at],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO conversation_turns (
                    id, contract_version, conversation_id, author_kind, recipient_employee_id,
                    recipient_employee_configuration_revision, text, message_id, correlation_id,
                    state, revision, transcript_bytes, transcript_truncated, created_at, updated_at
                 ) VALUES (?1, 1, ?2, 'user', ?3, 1, 'archived', ?1, ?1, 'completed', 1, 0, 0, ?4, ?4)",
                params![turn, conversation, employee, at],
            )
            .unwrap();
    }
    connection
        .execute(
            "INSERT INTO memory_archives VALUES (?1, 'turnhash', NULL, '', 'home-turnhash.zst', 10, 20, 0, ?2)",
            params![archived_turn, at],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO memory_archive_intents VALUES (?1, 'pendinghash', NULL, '', 'home-pendinghash.zst', 5, 9, 1, 'error', ?2)",
            params![pending_turn, at],
        )
        .unwrap();
}

#[test]
fn version_eighteen_archives_upgrade_as_canonical_turn_archives() {
    let migrations = [
        include_str!("../../../migrations/0001_control_plane.sql"),
        include_str!("../../../migrations/0002_employee_roster.sql"),
        include_str!("../../../migrations/0003_employee_sessions.sql"),
        include_str!("../../../migrations/0004_collaboration_bus.sql"),
        include_str!("../../../migrations/0005_conversations.sql"),
        include_str!("../../../migrations/0006_task_graph.sql"),
        include_str!("../../../migrations/0007_task_dispatch.sql"),
        include_str!("../../../migrations/0008_approvals.sql"),
        include_str!("../../../migrations/0009_incidents.sql"),
        include_str!("../../../migrations/0010_activation_policy.sql"),
        include_str!("../../../migrations/0011_idle_suspension.sql"),
        include_str!("../../../migrations/0012_lead_remediation.sql"),
        include_str!("../../../migrations/0013_user_notifications.sql"),
        include_str!("../../../migrations/0014_message_priority.sql"),
        include_str!("../../../migrations/0015_incident_thresholds.sql"),
        include_str!("../../../migrations/0016_memory.sql"),
        include_str!("../../../migrations/0017_configuration.sql"),
        include_str!("../../../migrations/0018_memory_worker.sql"),
    ];
    let (_temporary, database, connection) = database_at(&migrations);
    seed_schema_eighteen_archives(&connection);
    drop(connection);

    let store = Store::open_path(&database).unwrap();
    assert_eq!(store.status().unwrap().schema_version, 25);
    let preview = store
        .preview_memory_cleanup(None, "9999-01-01T00:00:00Z")
        .unwrap();
    assert_eq!(preview.archive_names, vec!["home-turnhash.zst".to_owned()]);
    assert_eq!(preview.bytes, 10);
    let errors = store.list_memory_archive_errors(None).unwrap();
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].archive_name, "home-pendinghash.zst");
    drop(store);

    let connection = rusqlite::Connection::open(&database).unwrap();
    for table in ["memory_archives", "memory_archive_intents"] {
        let kinds: Vec<String> = connection
            .prepare(&format!("SELECT source_kind FROM {table}"))
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(kinds, vec!["turn".to_owned()], "{table}");
    }
    let index_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='memory_archive_intents_name'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(index_count, 1);
    drop(connection);
    assert_no_foreign_key_violations(&database);
}

/// Every row of a table, in rowid order, for a before-and-after comparison.
fn table_rows(connection: &rusqlite::Connection, table: &str) -> Vec<Vec<rusqlite::types::Value>> {
    let mut statement = connection
        .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
        .unwrap();
    let columns = statement.column_count();
    statement
        .query_map([], |row| (0..columns).map(|index| row.get(index)).collect())
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// The stored definition of every table, index and trigger, by name.
fn schema_objects(connection: &rusqlite::Connection) -> Vec<(String, Option<String>)> {
    connection
        .prepare("SELECT name, sql FROM sqlite_master ORDER BY name")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// One lead task with a worker child, and one row in every table that references a task or an
/// approval. The task sequences have a gap so a renumbering copy would show.
fn seed_schema_twenty_three_task_graph(connection: &rusqlite::Connection) {
    connection
        .execute_batch(
            "INSERT INTO employees (id, name, provider, role, instructions, native_settings_json,
                authority_mode, checkout_policy, enabled, configuration_revision, created_at,
                updated_at)
             VALUES ('lead', 'Rhea', 'codex', '', '', '{}', '\"full-autonomy\"', '\"isolated\"', 1, 1, 't', 't'),
                    ('worker', 'Mira', 'codex', '', '', '{}', '\"ask\"', '\"isolated\"', 1, 1, 't', 't');
             INSERT INTO conversations (id, contract_version, lead_employee_id,
                lead_employee_configuration_revision, revision, created_at, updated_at)
             VALUES ('talk', 1, 'lead', 1, 1, 't', 't');
             INSERT INTO tasks (sequence, id, contract_version, root_task_id, parent_task_id, depth,
                conversation_id, creator_kind, creator_employee_id, assigned_employee_id, role,
                objective, references_json, requested_authority, effective_authority,
                employee_configuration_revision, roster_revision, state, revision, failure_code,
                created_at, updated_at)
             VALUES (3, 'root', 1, 'root', NULL, 0, 'talk', 'user', NULL, 'lead', 'lead', 'Ship',
                        '[]', 'full-autonomy', 'full-autonomy', 1, 1, 'running', 4, NULL, 't', 'u'),
                    (7, 'child', 1, 'root', 'root', 1, 'talk', 'employee', 'lead', 'worker',
                        'worker', 'Test', '[1]', 'ask', 'ask', 1, 1, 'failed', 2, 'LZ-X', 't', 'u');
             INSERT INTO messages (id, envelope_version, idempotency_key, correlation_id, sender_kind,
                recipient_employee_id, task_id, kind, body_json, references_json, created_at)
             VALUES ('message', 2, 'message', 'message', 'user', 'lead', 'root', 'peer', '{}', '[]', 't');
             INSERT INTO conversation_turns (id, contract_version, conversation_id, task_id,
                author_kind, recipient_employee_id, recipient_employee_configuration_revision, text,
                message_id, correlation_id, state, revision, created_at, updated_at)
             VALUES ('turn', 1, 'talk', 'root', 'user', 'lead', 1, 'go', 'message', 'message',
                'completed', 1, 't', 't');
             INSERT INTO task_evidence (id, task_id, task_revision, kind, actor_kind, detail_json,
                created_at)
             VALUES ('evidence', 'child', 1, 'failed', 'user', '{}', 't');
             INSERT INTO task_commands VALUES ('task.delegate', 'key', 'request', 'child', 't');
             INSERT INTO task_dispatches (task_id, message_id, owner_boot_id, state, revision,
                created_at, updated_at)
             VALUES ('child', 'message', 'boot', 'failed', 1, 't', 't');
             INSERT INTO approvals (sequence, id, contract_version, turn_id, task_id,
                conversation_id, employee_id, owner_boot_id, provider, kind, action, detail_json,
                fingerprint, authority, scope_expansion, state, decider, revision, created_at,
                expires_at, updated_at, decided_at)
             VALUES (5, 'approval', 1, 'turn', 'root', 'talk', 'lead', 'boot', 'codex',
                'file-change', 'edit', '{}', 'print', 'full-autonomy', 1, 'approved', 'policy', 2,
                't', 'e', 'u', 'd');
             INSERT INTO approval_commands VALUES ('approval.request', 'key', 'request', 'approval', 't');
             INSERT INTO incidents (id, contract_version, code, fingerprint, title, explanation,
                next_action, task_id, source, detail_json, occurrences, window_occurrences,
                first_occurred_at, last_occurred_at, window_started_at, priority, state, revision,
                created_at, updated_at)
             VALUES ('incident', 1, 'LZ-X', 'print', 't', 'e', 'n', 'child', 'daemon', '{}', 1, 1,
                't', 't', 't', 'normal', 'open', 1, 't', 't');
             INSERT INTO incident_remedies (id, incident_id, attempt, kind, idempotency_key,
                request_id, lead_employee_id, lead_task_id, turn_id, target_task_id,
                result_task_id, occurrences_at_remedy, note, created_at)
             VALUES ('remedy', 'incident', 1, 'cancel-task', 'key', 'request', 'lead', 'root',
                'turn', 'child', 'child', 1, '', 't');",
        )
        .unwrap();
}

#[test]
fn version_twenty_three_tasks_and_approvals_survive_the_full_access_rebuild() {
    let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../migrations");
    let mut files: Vec<_> = fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    files.sort();
    let shipped: Vec<String> = files[..23]
        .iter()
        .map(|path| fs::read_to_string(path).unwrap())
        .collect();
    let shipped: Vec<&str> = shipped.iter().map(String::as_str).collect();
    let (_temporary, database, connection) = database_at(&shipped);
    seed_schema_twenty_three_task_graph(&connection);
    let objects = schema_objects(&connection);
    let tables = [
        "tasks",
        "approvals",
        "task_evidence",
        "task_commands",
        "task_dispatches",
        "messages",
        "conversation_turns",
        "approval_commands",
        "incidents",
        "incident_remedies",
    ];
    let rows: Vec<_> = tables
        .iter()
        .map(|table| table_rows(&connection, table))
        .collect();
    assert!(rows.iter().all(|rows| !rows.is_empty()));
    drop(connection);

    let store = Store::open_path(&database).unwrap();
    assert_eq!(store.status().unwrap().schema_version, 25);
    drop(store);

    let connection = rusqlite::Connection::open(&database).unwrap();
    for (table, before) in tables.iter().zip(rows) {
        assert_eq!(table_rows(&connection, table), before, "{table}");
    }
    // Only the authority CHECKs change: every other column, constraint, index and trigger stays.
    let widen = |sql: String| {
        sql.replace(
            "'ask', 'self-decision', 'full-autonomy'",
            "'ask', 'self-decision', 'full-autonomy', 'full-access'",
        )
    };
    let widened: Vec<_> = objects
        .into_iter()
        .map(|(name, sql)| (name, sql.map(widen)))
        .collect();
    // Later migrations only add objects of their own.
    let mut migrated = schema_objects(&connection);
    migrated.retain(|(name, _)| !name.contains("provider_launch_flags"));
    assert_eq!(migrated, widened);

    connection
        .execute_batch(
            "UPDATE tasks SET requested_authority = 'full-access', effective_authority = 'full-access';
             UPDATE approvals SET authority = 'full-access';",
        )
        .unwrap();
    for update in [
        "UPDATE tasks SET requested_authority = 'root'",
        "UPDATE tasks SET effective_authority = 'root'",
        "UPDATE approvals SET authority = 'root'",
    ] {
        assert!(connection.execute(update, []).is_err(), "{update}");
    }
    drop(connection);
    assert_no_foreign_key_violations(&database);
}
