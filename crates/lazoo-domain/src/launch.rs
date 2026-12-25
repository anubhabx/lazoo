//! What a user may add to a harness's command line.

use std::path::Path;

use thiserror::Error;

pub const MAX_LAUNCH_FLAGS: usize = 32;
pub const MAX_LAUNCH_FLAG_CHARS: usize = 1024;
/// What `cmd.exe` acts on even inside an argument.
const SHIM_CHARACTERS: [char; 7] = ['&', '|', '<', '>', '^', '%', '"'];

// ponytail: a deny list, so a flag a harness adds later that widens authority passes until it is
// named here. Names are compared without dashes, case or a `no-` prefix, so both spellings and
// both directions of a switch are caught.
/// Transport, identity, and what keeps a session governed.
const OWNED: &[&str] = &[
    "acp",
    "adddir",
    "agentprofile",
    "altscreen",
    "attachment",
    "autoupdate",
    "background",
    "bare",
    "bg",
    "cd",
    "chrome",
    "configdir",
    "continue",
    "conversation",
    "cors",
    "cwd",
    "daemon",
    "dir",
    "disable",
    "fork",
    "forksession",
    "frompr",
    "headless",
    "host",
    "hostname",
    "image",
    "includepartialmessages",
    "inputformat",
    "interactive",
    "last",
    "leader",
    "listen",
    "localprovider",
    "mcpconfig",
    "mdns",
    "mdnsdomain",
    "mode",
    "newproject",
    "oss",
    "outputformat",
    "password",
    "permissionmode",
    "permissionprompts",
    "port",
    "print",
    "printtimeout",
    "project",
    "prompt",
    "promptfile",
    "promptinteractive",
    "promptjson",
    "pure",
    "rc",
    "reauth",
    "remote",
    "remoteauthtokenenv",
    "remotecontrol",
    "remoteexport",
    "replayusermessages",
    "restricted",
    "resume",
    "safemode",
    "server",
    "session",
    "sessionid",
    "sessionpersistence",
    "settings",
    "settingsources",
    "share",
    "sharegist",
    "single",
    "standalone",
    "stdio",
    "strictmcpconfig",
    "teleport",
    "tmux",
    "tools",
    "username",
    "verbose",
    "worktree",
];
/// Flags that let the agent do more, besides those `refusal` matches by prefix.
const WIDENS: &[&str] = &[
    "addgithubmcptool",
    "addgithubmcptoolset",
    "additionalmcpconfig",
    "agents",
    "allow",
    "allowedtools",
    "allowtool",
    "allowurl",
    "alwaysapprove",
    "approveforme",
    "askforapproval",
    "auto",
    "autopilot",
    "channels",
    "enable",
    "enableallgithubmcptools",
    "enableautomode",
    "extensionsdkpath",
    "fullauto",
    "permissionprompttool",
    "plugindir",
    "pluginurl",
    "profile",
    "search",
    "yolo",
];
const EMPLOYEE: &[&str] = &["effort", "fallbackmodel", "model", "reasoningeffort"];
/// Codex `-c` tables that widen, besides the keys [`CODEX_WIDENS_WORDS`] matches.
const CODEX_WIDENS_TABLES: &[&str] = &[
    "apps",
    "chatgpt_base_url",
    "features",
    "marketplaces",
    "network",
    "notify",
    "openai_base_url",
    "plugins",
    "profile",
    "profiles",
    "projects",
    "shell_environment_policy",
    "tools",
    "web_search",
];
const CODEX_WIDENS_WORDS: &[&str] = &[
    "approv",
    "hook",
    "mcp",
    "permission",
    "provider",
    "sandbox",
    "trust",
];
const CODEX_EMPLOYEE_KEYS: &[&str] = &[
    "model",
    "model_reasoning_effort",
    "plan_mode_reasoning_effort",
    "review_model",
];

/// What the command line expects after a flag.
enum Following<'a> {
    Nothing,
    Value,
    /// Codex's `-c` or `--config`: a `key=value` whose key decides.
    CodexConfig(&'a str),
}

#[derive(Clone, Debug, Eq, Error, PartialEq)]
pub enum LaunchFlagError {
    #[error("at most 32 launch flags can be set")]
    TooMany,
    #[error("launch flag line {position} is longer than 1024 characters")]
    TooLong { position: usize },
    #[error("launch flag line {position} contains a control character")]
    ControlCharacter { position: usize },
    #[error(
        "launch flag line {position} contains `{character}`, which the .cmd launcher of this \
         harness would run as a shell command; remove it"
    )]
    ShimCharacter { position: usize, character: char },
    #[error(
        "`{value}` is not a flag: a subcommand or prompt cannot be added, and a value goes on \
         the line after its flag"
    )]
    NotAFlag { value: String },
    #[error("`--` is not allowed: what follows it would be read as a prompt")]
    Separator,
    #[error("`{flag}` has a space in the flag; put its value on the next line")]
    SpaceInFlag { flag: String },
    #[error("`{flag}` is a short flag; write its long form so that Lazoo can check it")]
    ShortForm { flag: String },
    #[error("`{flag}` is set by Lazoo to run and govern the session; remove it")]
    Owned { flag: String },
    #[error("`{flag}` chooses the model or effort; set these on the employee")]
    Employee { flag: String },
    #[error(
        "`{flag}` widens what the agent may do; to run without restrictions give the employee \
         Full access instead"
    )]
    Widens { flag: String },
}

/// Checks the flags a user added for `provider`, one command-line argument each. `executable` is
/// what will be started: a `.cmd` or `.bat` launcher hands the arguments to `cmd.exe`.
pub fn validate_launch_flags(
    provider: &str,
    executable: Option<&Path>,
    args: &[String],
) -> Result<(), LaunchFlagError> {
    if args.len() > MAX_LAUNCH_FLAGS {
        return Err(LaunchFlagError::TooMany);
    }
    let shim = executable
        .and_then(Path::extension)
        .is_some_and(|extension| {
            extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
        });
    // ponytail: the arity of a flag is unknown here, so one bare word may follow any flag, a
    // switch included.
    let mut following = Following::Nothing;
    for (position, arg) in (1..).zip(args) {
        if arg.chars().count() > MAX_LAUNCH_FLAG_CHARS {
            return Err(LaunchFlagError::TooLong { position });
        }
        if arg.chars().any(char::is_control) {
            return Err(LaunchFlagError::ControlCharacter { position });
        }
        if shim && let Some(character) = arg.chars().find(|c| SHIM_CHARACTERS.contains(c)) {
            return Err(LaunchFlagError::ShimCharacter {
                position,
                character,
            });
        }
        if arg == "--" {
            return Err(LaunchFlagError::Separator);
        }
        following = if arg.len() > 1 && arg.starts_with('-') {
            check_flag(provider, arg)?
        } else {
            match following {
                Following::Nothing => {
                    return Err(LaunchFlagError::NotAFlag { value: arg.clone() });
                }
                Following::Value => {}
                Following::CodexConfig(flag) => check_codex_key(flag, arg)?,
            }
            Following::Nothing
        };
    }
    Ok(())
}

fn check_flag<'a>(provider: &str, arg: &'a str) -> Result<Following<'a>, LaunchFlagError> {
    let (flag, inline) = arg
        .split_once('=')
        .map_or((arg, None), |(flag, value)| (flag, Some(value)));
    let word = flag.trim_start_matches('-');
    // Antigravity reads its flags as Go does, where one dash and two are the same.
    let long = arg.starts_with("--") || (provider == "antigravity" && word.len() > 1);
    let (shown, name) = if long && word.len() > 1 {
        if flag.contains(char::is_whitespace) {
            return Err(LaunchFlagError::SpaceInFlag {
                flag: arg.to_owned(),
            });
        }
        let word = word.to_ascii_lowercase();
        let word = word.strip_prefix("no-").unwrap_or(&word);
        (flag, word.replace(['-', '_'], ""))
    } else {
        // Every short flag is refused, so that a cluster or an attached value cannot hide one.
        // Codex's `-c` is the exception: it has a key to judge.
        let mut letters = arg.trim_start_matches('-').chars();
        let letter = letters.next();
        if provider == "codex" && letter == Some('c') && !long {
            let value = letters.as_str().trim_start_matches('=');
            if value.is_empty() {
                return Ok(Following::CodexConfig("-c"));
            }
            check_codex_key("-c", value)?;
            return Ok(Following::Nothing);
        }
        let name = match letter {
            Some('a') => "askforapproval",
            Some('c') => "continue",
            Some('C') => "cd",
            Some('i') => "interactive",
            Some('m') => "model",
            Some('p') => "print",
            Some('r') => "resume",
            Some('s') if provider == "codex" => "sandbox",
            Some('s') => "session",
            Some('u') => "username",
            Some('w') => "worktree",
            _ => {
                return Err(LaunchFlagError::ShortForm {
                    flag: arg.to_owned(),
                });
            }
        };
        (arg, name.to_owned())
    };
    if let Some(refusal) = refusal(provider, &name, shown.to_owned()) {
        return Err(refusal);
    }
    if provider == "codex" && name == "config" {
        return match inline {
            Some(value) => check_codex_key(flag, value).map(|()| Following::Nothing),
            None => Ok(Following::CodexConfig(flag)),
        };
    }
    Ok(if inline.is_some() {
        Following::Nothing
    } else {
        Following::Value
    })
}

fn refusal(provider: &str, name: &str, flag: String) -> Option<LaunchFlagError> {
    if EMPLOYEE.contains(&name) {
        Some(LaunchFlagError::Employee { flag })
    } else if WIDENS.contains(&name)
        || ["allowall", "allowdangerously", "dangerously"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
        // Antigravity's `--sandbox` is a switch that only restricts.
        || (name == "sandbox" && provider != "antigravity")
    {
        Some(LaunchFlagError::Widens { flag })
    } else if OWNED.contains(&name) {
        Some(LaunchFlagError::Owned { flag })
    } else {
        None
    }
}

fn check_codex_key(flag: &str, setting: &str) -> Result<(), LaunchFlagError> {
    let key = setting.split('=').next().unwrap_or_default().trim();
    let lower = key.to_ascii_lowercase();
    let table = lower.split('.').next().unwrap_or_default().trim();
    let flag = format!("{flag} {key}");
    if CODEX_EMPLOYEE_KEYS.contains(&table) {
        Err(LaunchFlagError::Employee { flag })
    } else if CODEX_WIDENS_TABLES.contains(&table)
        || CODEX_WIDENS_WORDS.iter().any(|word| lower.contains(word))
    {
        Err(LaunchFlagError::Widens { flag })
    } else {
        Ok(())
    }
}
