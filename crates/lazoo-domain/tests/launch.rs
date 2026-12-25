use std::path::Path;

use lazoo_domain::{
    LaunchFlagError, MAX_LAUNCH_FLAG_CHARS, MAX_LAUNCH_FLAGS, validate_launch_flags,
};

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

fn check(provider: &str, values: &[&str]) -> Result<(), LaunchFlagError> {
    validate_launch_flags(provider, None, &args(values))
}

#[test]
fn accepts_flags_that_lazoo_does_not_own() {
    for (provider, values) in [
        ("codex", &[][..]),
        (
            "claude-code",
            &["--append-system-prompt", "Be brief & clear"],
        ),
        ("claude-code", &["--disallowedTools", "WebSearch"]),
        ("claude-code", &["--disallowed-tools=Bash(rm *)"]),
        ("claude-code", &["--debug"]),
        ("codex", &["-c", "model_verbosity=\"low\""]),
        ("codex", &["--config=tui.animations=false"]),
        (
            "codex",
            &["-c=hide_agent_reasoning=true", "--strict-config"],
        ),
        ("github-copilot", &["--deny-tool", "shell(rm)"]),
        ("opencode", &["--log-level", "DEBUG", "--print-logs"]),
        ("antigravity", &["--log-file", "agy.log"]),
        ("antigravity", &["-log-file=agy.log"]),
        ("grok-build", &["--deny", "Bash(rm*)"]),
    ] {
        assert_eq!(check(provider, values), Ok(()), "{provider} {values:?}");
    }
}

#[test]
fn refuses_flags_that_lazoo_owns() {
    for (provider, values, flag) in [
        ("claude-code", &["--print"][..], "--print"),
        ("claude-code", &["-p"], "-p"),
        ("claude-code", &["--settings=x.json"], "--settings"),
        ("claude-code", &["--resume", "abc"], "--resume"),
        ("claude-code", &["-r", "abc"], "-r"),
        ("claude-code", &["-c"], "-c"),
        (
            "claude-code",
            &["--permission-mode=plan"],
            "--permission-mode",
        ),
        ("claude-code", &["--no-chrome"], "--no-chrome"),
        ("claude-code", &["--chrome"], "--chrome"),
        ("claude-code", &["--mcp-config", "x.json"], "--mcp-config"),
        ("claude-code", &["--bare"], "--bare"),
        ("claude-code", &["--safe-mode"], "--safe-mode"),
        ("claude-code", &["--worktree"], "--worktree"),
        ("codex", &["--listen", "stdio://"], "--listen"),
        ("codex", &["-C", "elsewhere"], "-C"),
        ("codex", &["--cd=elsewhere"], "--cd"),
        ("codex", &["--remote=ws://x"], "--remote"),
        ("opencode", &["--port=1"], "--port"),
        ("opencode", &["--no-pure"], "--no-pure"),
        ("opencode", &["--mdns"], "--mdns"),
        ("github-copilot", &["--acp"], "--acp"),
        ("github-copilot", &["--auto-update"], "--auto-update"),
        ("grok-build", &["--cwd", "elsewhere"], "--cwd"),
        ("antigravity", &["-print"], "-print"),
        ("antigravity", &["--new-project"], "--new-project"),
        ("antigravity", &["-add-dir", "elsewhere"], "-add-dir"),
        ("antigravity", &["-c"], "-c"),
    ] {
        assert_eq!(
            check(provider, values),
            Err(LaunchFlagError::Owned {
                flag: flag.to_owned()
            }),
            "{provider} {values:?}"
        );
    }
}

#[test]
fn refuses_model_and_effort_flags() {
    for (provider, values, flag) in [
        ("claude-code", &["--model", "opus"][..], "--model"),
        ("claude-code", &["--model=opus"], "--model"),
        ("claude-code", &["--effort=high"], "--effort"),
        (
            "claude-code",
            &["--fallback-model", "x"],
            "--fallback-model",
        ),
        ("codex", &["-m", "gpt"], "-m"),
        ("codex", &["-mgpt"], "-mgpt"),
        ("codex", &["-c", "model=\"x\""], "-c model"),
        (
            "codex",
            &["--config=model_reasoning_effort=high"],
            "--config model_reasoning_effort",
        ),
        (
            "grok-build",
            &["--reasoning-effort", "low"],
            "--reasoning-effort",
        ),
        ("antigravity", &["-model", "x"], "-model"),
    ] {
        assert_eq!(
            check(provider, values),
            Err(LaunchFlagError::Employee {
                flag: flag.to_owned()
            }),
            "{provider} {values:?}"
        );
    }
}

#[test]
fn refuses_flags_that_widen_permissions_and_points_to_full_access() {
    for (provider, values, flag) in [
        (
            "claude-code",
            &["--dangerously-skip-permissions"][..],
            "--dangerously-skip-permissions",
        ),
        (
            "claude-code",
            &["--allow-dangerously-skip-permissions"],
            "--allow-dangerously-skip-permissions",
        ),
        ("claude-code", &["--allowedTools", "Bash"], "--allowedTools"),
        ("claude-code", &["--allowed-tools=Bash"], "--allowed-tools"),
        (
            "claude-code",
            &["--permission-prompt-tool", "x"],
            "--permission-prompt-tool",
        ),
        ("claude-code", &["--plugin-dir", "x"], "--plugin-dir"),
        (
            "github-copilot",
            &["--allow-all-tools"],
            "--allow-all-tools",
        ),
        ("github-copilot", &["--allow-all"], "--allow-all"),
        ("github-copilot", &["--yolo"], "--yolo"),
        ("github-copilot", &["--allow-tool=shell"], "--allow-tool"),
        (
            "github-copilot",
            &["--allow-url", "example.com"],
            "--allow-url",
        ),
        (
            "github-copilot",
            &["--additional-mcp-config", "@x.json"],
            "--additional-mcp-config",
        ),
        ("codex", &["-s", "danger-full-access"], "-s"),
        ("codex", &["-sdanger-full-access"], "-sdanger-full-access"),
        ("codex", &["--sandbox=workspace-write"], "--sandbox"),
        ("codex", &["-a", "never"], "-a"),
        ("codex", &["--ask-for-approval=never"], "--ask-for-approval"),
        ("codex", &["--approve-for-me"], "--approve-for-me"),
        ("codex", &["--profile", "loose"], "--profile"),
        ("codex", &["--enable", "hooks"], "--enable"),
        (
            "codex",
            &["-c", "sandbox_mode=\"danger-full-access\""],
            "-c sandbox_mode",
        ),
        (
            "codex",
            &["-c", "approval_policy=never"],
            "-c approval_policy",
        ),
        ("codex", &["-capproval_policy=never"], "-c approval_policy"),
        (
            "codex",
            &["-c", " sandbox_workspace_write.network_access =true"],
            "-c sandbox_workspace_write.network_access",
        ),
        (
            "codex",
            &["--config", "model_providers.x.base_url=y"],
            "--config model_providers.x.base_url",
        ),
        (
            "codex",
            &["--config=mcp_servers.x.command=y"],
            "--config mcp_servers.x.command",
        ),
        ("codex", &["-c=hooks.stop=y"], "-c hooks.stop"),
        (
            "codex",
            &["-c", "features.hooks=false"],
            "-c features.hooks",
        ),
        ("opencode", &["--auto"], "--auto"),
        ("grok-build", &["--always-approve"], "--always-approve"),
        ("grok-build", &["--allow", "Bash"], "--allow"),
        (
            "antigravity",
            &["-dangerously-skip-permissions"],
            "-dangerously-skip-permissions",
        ),
    ] {
        let refusal = check(provider, values).expect_err("a widening flag");
        assert_eq!(
            refusal,
            LaunchFlagError::Widens {
                flag: flag.to_owned()
            },
            "{provider} {values:?}"
        );
        let message = refusal.to_string();
        assert!(message.contains(flag), "{message}");
        assert!(message.contains("Full access"), "{message}");
    }
}

#[test]
fn refuses_a_subcommand_a_prompt_and_the_separator() {
    for (values, value) in [
        (&["exec"][..], "exec"),
        (&["fix the tests"], "fix the tests"),
        (&["--debug=1", "exec"], "exec"),
        (&["--log-level", "debug", "exec"], "exec"),
        (&["-"], "-"),
        (&[""], ""),
    ] {
        assert_eq!(
            check("codex", values),
            Err(LaunchFlagError::NotAFlag {
                value: value.to_owned()
            }),
            "{values:?}"
        );
    }
    for values in [&["--"][..], &["--debug", "--", "x"]] {
        assert_eq!(
            check("claude-code", values),
            Err(LaunchFlagError::Separator)
        );
    }
}

#[test]
fn refuses_a_short_flag_it_cannot_check() {
    for (provider, flag) in [
        ("claude-code", "-d"),
        ("codex", "-xc"),
        ("github-copilot", "-y"),
    ] {
        assert_eq!(
            check(provider, &[flag]),
            Err(LaunchFlagError::ShortForm {
                flag: flag.to_owned()
            }),
            "{provider} {flag}"
        );
    }
}

#[test]
fn bounds_the_count_and_length_and_refuses_control_characters() {
    let most = vec!["--debug".to_owned(); MAX_LAUNCH_FLAGS];
    assert_eq!(validate_launch_flags("codex", None, &most), Ok(()));
    let too_many = vec!["--debug".to_owned(); MAX_LAUNCH_FLAGS + 1];
    assert_eq!(
        validate_launch_flags("codex", None, &too_many),
        Err(LaunchFlagError::TooMany)
    );
    let longest = ["--note".to_owned(), "n".repeat(MAX_LAUNCH_FLAG_CHARS)];
    assert_eq!(validate_launch_flags("codex", None, &longest), Ok(()));
    let too_long = ["--note".to_owned(), "n".repeat(MAX_LAUNCH_FLAG_CHARS + 1)];
    assert_eq!(
        validate_launch_flags("codex", None, &too_long),
        Err(LaunchFlagError::TooLong { position: 2 })
    );
    for value in ["a\nb", "a\tb", "a\0b", "a\u{1b}b"] {
        assert_eq!(
            check("codex", &["--note", value]),
            Err(LaunchFlagError::ControlCharacter { position: 2 }),
            "{value:?}"
        );
    }
}

#[test]
fn refuses_shell_characters_only_for_a_cmd_or_bat_launcher() {
    for character in ['&', '|', '<', '>', '^', '%', '"'] {
        let values = args(&["--note", &format!("a{character}b")]);
        for shim in [r"C:\tools\copilot.cmd", r"C:\tools\copilot.BAT"] {
            assert_eq!(
                validate_launch_flags("github-copilot", Some(Path::new(shim)), &values),
                Err(LaunchFlagError::ShimCharacter {
                    position: 2,
                    character
                }),
                "{shim} {character}"
            );
        }
        assert_eq!(
            validate_launch_flags(
                "github-copilot",
                Some(Path::new(r"C:\tools\copilot.exe")),
                &values
            ),
            Ok(()),
            "{character}"
        );
    }
}

#[test]
fn refuses_a_flag_and_its_value_typed_as_one_argument() {
    for (provider, value) in [
        ("claude-code", "--model opus"),
        ("codex", "--log-level debug"),
        ("antigravity", "-log-file agy.log"),
    ] {
        let refusal = check(provider, &[value]).expect_err("one argument");
        assert_eq!(
            refusal,
            LaunchFlagError::SpaceInFlag {
                flag: value.to_owned()
            },
            "{provider} {value}"
        );
        assert!(refusal.to_string().contains("next line"), "{refusal}");
    }
}
