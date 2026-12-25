use lazoo_store::{Store, StoreError};
use tempfile::tempdir;

#[test]
fn launch_flags_are_kept_per_provider_and_revision_fenced_with_an_audit_event() {
    let temporary = tempdir().unwrap();
    let path = temporary.path().join("lazoo.db");
    let store = Store::open_path(&path).unwrap();
    let unset = store.launch_flags("codex").unwrap();
    assert_eq!((unset.args.len(), unset.revision), (0, 0));

    let args = vec!["--strict-config".to_owned()];
    let saved = store.set_launch_flags("codex", &args, 0).unwrap();
    assert_eq!((&saved.args, saved.revision), (&args, 1));
    assert!(matches!(
        store.set_launch_flags("codex", &[], 0),
        Err(StoreError::LaunchFlagsStale {
            current_revision: 1,
            ..
        })
    ));
    let event = store.list_events(0, 100).unwrap().pop().unwrap();
    assert_eq!(event.event_type, "provider.launch.set");
    assert_eq!(event.payload["launch"]["args"][0], "--strict-config");

    drop(store);
    let store = Store::open_path(&path).unwrap();
    assert_eq!(store.launch_flags("codex").unwrap(), saved);
    assert_eq!(store.launch_flags("claude-code").unwrap().revision, 0);
    let cleared = store.set_launch_flags("codex", &[], 1).unwrap();
    assert_eq!((cleared.args.len(), cleared.revision), (0, 2));
}
