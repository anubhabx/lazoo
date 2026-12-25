use chrono::Utc;
use lazoo_protocol::ProviderLaunchFlags;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::json;

use crate::{Store, StoreError, employee};

impl Store {
    /// The flags the user added for `provider`; revision 0 when none were ever set.
    pub fn launch_flags(&self, provider: &str) -> Result<ProviderLaunchFlags, StoreError> {
        flags_for(&*self.lock()?, provider)
    }

    /// Replaces the flags, which the caller has already validated.
    pub fn set_launch_flags(
        &self,
        provider: &str,
        args: &[String],
        expected_revision: u64,
    ) -> Result<ProviderLaunchFlags, StoreError> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = flags_for(&transaction, provider)?;
        if current.revision != expected_revision {
            return Err(StoreError::LaunchFlagsStale {
                provider: provider.to_owned(),
                current_revision: current.revision,
            });
        }
        let updated = ProviderLaunchFlags {
            provider: provider.to_owned(),
            args: args.to_vec(),
            revision: expected_revision + 1,
        };
        transaction.execute(
            "INSERT INTO provider_launch_flags (provider, args_json, revision)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(provider) DO UPDATE
             SET args_json = excluded.args_json, revision = excluded.revision",
            params![
                provider,
                serde_json::to_string(args)?,
                i64::try_from(updated.revision).map_err(|_| StoreError::NegativeSequence)?
            ],
        )?;
        employee::insert_event(
            &transaction,
            "provider.launch.set",
            &json!({"launch": &updated}),
            &Utc::now().to_rfc3339(),
        )?;
        transaction.commit()?;
        Ok(updated)
    }
}

fn flags_for(connection: &Connection, provider: &str) -> Result<ProviderLaunchFlags, StoreError> {
    let row = connection
        .query_row(
            "SELECT args_json, revision FROM provider_launch_flags WHERE provider = ?1",
            [provider],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()?;
    let (args, revision) = match row {
        Some((args, revision)) => (
            serde_json::from_str(&args)?,
            u64::try_from(revision).map_err(|_| StoreError::NegativeSequence)?,
        ),
        None => (Vec::new(), 0),
    };
    Ok(ProviderLaunchFlags {
        provider: provider.to_owned(),
        args,
        revision,
    })
}
