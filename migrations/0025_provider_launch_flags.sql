-- The flags the user added for one harness: a JSON array, one command-line argument each.
CREATE TABLE provider_launch_flags (
    provider TEXT PRIMARY KEY,
    args_json TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0)
);
