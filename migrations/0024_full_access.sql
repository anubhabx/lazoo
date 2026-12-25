-- `full-access` joins the authority CHECKs on tasks and approvals. SQLite cannot alter a CHECK, so
-- both tables are rebuilt under their own names: the rows wait in a copy while the table is
-- replaced, and foreign keys stay on but are checked at commit, once every referenced row is back.
PRAGMA defer_foreign_keys = ON;

-- Dropping and refilling `tasks` looks up its referencing rows once per task.
CREATE INDEX messages_task_v24 ON messages(task_id);
CREATE INDEX incidents_task_v24 ON incidents(task_id);
CREATE INDEX tasks_parent_v24 ON tasks(parent_task_id);

CREATE TABLE approvals_v23 AS SELECT * FROM approvals;
DROP TABLE approvals;
CREATE TABLE approvals (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    contract_version INTEGER NOT NULL CHECK (contract_version = 1),
    turn_id TEXT NOT NULL REFERENCES conversation_turns(id),
    task_id TEXT REFERENCES tasks(id),
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    project_id TEXT REFERENCES projects(id),
    employee_id TEXT NOT NULL REFERENCES employees(id),
    session_id TEXT REFERENCES employee_sessions(id),
    owner_boot_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    native_session_id TEXT,
    native_turn_id TEXT,
    native_request_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('command-execution', 'file-change')),
    action TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    authority TEXT NOT NULL CHECK (authority IN ('ask', 'self-decision', 'full-autonomy', 'full-access')),
    scope_expansion INTEGER NOT NULL CHECK (scope_expansion IN (0, 1)),
    state TEXT NOT NULL CHECK (state IN (
        'pending', 'approved', 'declined', 'expired', 'cancelled'
    )),
    decider TEXT CHECK (decider IN ('policy', 'user', 'system')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    failure_code TEXT,
    failure_message TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    decided_at TEXT,
    CHECK (
        (state = 'pending' AND decider IS NULL AND decided_at IS NULL) OR
        (state <> 'pending' AND decider IS NOT NULL AND decided_at IS NOT NULL)
    ),
    CHECK (
        (failure_code IS NULL AND failure_message IS NULL) OR
        (failure_code IS NOT NULL AND failure_message IS NOT NULL)
    )
);
INSERT INTO approvals (
    sequence, id, contract_version, turn_id, task_id, conversation_id, project_id,
    employee_id, session_id, owner_boot_id, provider, native_session_id, native_turn_id,
    native_request_id, kind, action, detail_json, fingerprint, authority, scope_expansion,
    state, decider, revision, failure_code, failure_message, created_at, expires_at,
    updated_at, decided_at
)
SELECT
    sequence, id, contract_version, turn_id, task_id, conversation_id, project_id,
    employee_id, session_id, owner_boot_id, provider, native_session_id, native_turn_id,
    native_request_id, kind, action, detail_json, fingerprint, authority, scope_expansion,
    state, decider, revision, failure_code, failure_message, created_at, expires_at,
    updated_at, decided_at
FROM approvals_v23;
DROP TABLE approvals_v23;
CREATE INDEX approvals_state_order ON approvals(state, sequence);
CREATE INDEX approvals_turn_order ON approvals(turn_id, sequence);
CREATE INDEX approvals_task_order ON approvals(task_id, sequence);
CREATE INDEX approvals_owner_state ON approvals(owner_boot_id, state);

CREATE TABLE tasks_v23 AS SELECT * FROM tasks;
DROP TABLE tasks;
CREATE TABLE tasks (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    contract_version INTEGER NOT NULL CHECK (contract_version = 1),
    root_task_id TEXT NOT NULL REFERENCES tasks(id),
    parent_task_id TEXT REFERENCES tasks(id),
    depth INTEGER NOT NULL CHECK (depth BETWEEN 0 AND 4),
    project_id TEXT REFERENCES projects(id),
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    creation_turn_id TEXT,
    delegation_message_id TEXT,
    creator_kind TEXT NOT NULL CHECK (creator_kind IN ('employee', 'user')),
    creator_employee_id TEXT REFERENCES employees(id),
    creator_session_id TEXT REFERENCES employee_sessions(id),
    assigned_employee_id TEXT NOT NULL REFERENCES employees(id),
    role TEXT NOT NULL CHECK (role IN ('lead', 'worker')),
    objective TEXT NOT NULL,
    references_json TEXT NOT NULL,
    requested_authority TEXT NOT NULL CHECK (requested_authority IN (
        'ask', 'self-decision', 'full-autonomy', 'full-access'
    )),
    effective_authority TEXT NOT NULL CHECK (effective_authority IN (
        'ask', 'self-decision', 'full-autonomy', 'full-access'
    )),
    employee_configuration_revision INTEGER NOT NULL CHECK (
        employee_configuration_revision > 0
    ),
    roster_revision INTEGER NOT NULL CHECK (roster_revision > 0),
    state TEXT NOT NULL CHECK (state IN (
        'proposed', 'accepted', 'running', 'cancel-requested',
        'completed', 'failed', 'cancelled', 'uncertain'
    )),
    revision INTEGER NOT NULL CHECK (revision > 0),
    active_turn_id TEXT,
    active_session_id TEXT REFERENCES employee_sessions(id),
    failure_code TEXT,
    failure_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    terminal_at TEXT,
    CHECK (
        (creator_kind = 'employee' AND creator_employee_id IS NOT NULL) OR
        (creator_kind = 'user' AND creator_employee_id IS NULL AND creator_session_id IS NULL)
    ),
    CHECK (
        (depth = 0 AND id = root_task_id AND parent_task_id IS NULL AND role = 'lead') OR
        (depth > 0 AND id <> root_task_id AND parent_task_id IS NOT NULL AND role = 'worker')
    )
);
INSERT INTO tasks (
    sequence, id, contract_version, root_task_id, parent_task_id, depth, project_id,
    conversation_id, creation_turn_id, delegation_message_id, creator_kind,
    creator_employee_id, creator_session_id, assigned_employee_id, role, objective,
    references_json, requested_authority, effective_authority,
    employee_configuration_revision, roster_revision, state, revision, active_turn_id,
    active_session_id, failure_code, failure_message, created_at, updated_at, terminal_at
)
SELECT
    sequence, id, contract_version, root_task_id, parent_task_id, depth, project_id,
    conversation_id, creation_turn_id, delegation_message_id, creator_kind,
    creator_employee_id, creator_session_id, assigned_employee_id, role, objective,
    references_json, requested_authority, effective_authority,
    employee_configuration_revision, roster_revision, state, revision, active_turn_id,
    active_session_id, failure_code, failure_message, created_at, updated_at, terminal_at
FROM tasks_v23;
DROP TABLE tasks_v23;
CREATE INDEX tasks_root_parent_order
ON tasks(root_task_id, parent_task_id, sequence);
CREATE INDEX tasks_conversation_order
ON tasks(conversation_id, sequence);
CREATE INDEX tasks_assignee_state_order
ON tasks(assigned_employee_id, state, sequence);

DROP INDEX messages_task_v24;
DROP INDEX incidents_task_v24;
