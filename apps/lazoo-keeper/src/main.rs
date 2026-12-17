use std::io::Write;

use lazoo_keeper::{KeeperError, open_log};
use lazoo_runtime::{DataRoot, RuntimeError};

#[tokio::main]
async fn main() {
    match lazoo_keeper::run().await {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            eprintln!("keeper failed: {error}");
            // The desktop starts the keeper without a console, so leave the reason in a file.
            // Every desktop launch starts a keeper, so "already running" is the normal case.
            if !matches!(
                error,
                KeeperError::Runtime(RuntimeError::AlreadyRunning { .. })
            ) && let Ok(root) = DataRoot::resolve()
                && let Ok(mut log) = open_log(&root.keeper_logs(), "keeper")
            {
                let _ = writeln!(log, "{} keeper failed: {error}", chrono::Utc::now());
            }
            std::process::exit(21);
        }
    }
}
