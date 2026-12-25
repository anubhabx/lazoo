//! Startup-only native trust recognition. The caller owns consent; these bytes are never turn truth.
use crate::{ProviderError, ProviderKind};
use lazoo_runtime::TerminalOutput;
use std::path::Path;
const MAX_SCREEN: usize = 64 * 1024;
const MAX_DIAGNOSTIC: usize = 1200;
/// Largest screen read from native output; cursor moves beyond it are clamped.
const MAX_ROWS: usize = 200;
const MAX_COLUMNS: usize = 500;
/// The two options of the Claude Code trust dialog, compared in lower case.
const CLAUDE_TRUST_YES: &str = "yes, i trust this folder";
const CLAUDE_TRUST_NO: &str = "no, exit";
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum StartupState {
    Unknown,
    TrustPrompt {
        input: Vec<u8>,
    },
    /// The native trust dialog shows Yes selected; Enter accepts it.
    TrustSelected,
    Ready,
}
#[derive(Default)]
pub(crate) struct NativeStartupScreen {
    bytes: Vec<u8>,
}
impl NativeStartupScreen {
    pub(crate) fn consume(
        &mut self,
        provider: ProviderKind,
        cwd: &Path,
        output: &TerminalOutput,
    ) -> Result<StartupState, ProviderError> {
        if output.gap {
            return Err(protocol("native startup output was lost"));
        }
        self.bytes.extend_from_slice(&output.bytes);
        if let Some(index) = self.bytes.windows(4).rposition(|part| part == b"\x1b[2J") {
            self.bytes.drain(..index + 4);
        }
        if self.bytes.len() > MAX_SCREEN {
            return Err(protocol("native startup screen exceeded bound"));
        }
        poll_screen(provider, cwd, &self.bytes)
    }
    /// The end of the visible startup text, for the local log when a start fails: the only
    /// record of a native screen Lazoo did not recognise. Never sent over RPC or stored.
    pub(crate) fn diagnostic(&self) -> String {
        let text = normalize(&self.bytes);
        let skip = text.chars().count().saturating_sub(MAX_DIAGNOSTIC);
        text.chars().skip(skip).collect()
    }
}
fn protocol(message: &str) -> ProviderError {
    ProviderError::Protocol(message.to_owned())
}
fn path_text(value: &str) -> String {
    value
        .trim()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/")
        .to_ascii_lowercase()
}
pub(crate) fn poll_screen(
    provider: ProviderKind,
    cwd: &Path,
    bytes: &[u8],
) -> Result<StartupState, ProviderError> {
    if bytes.len() > MAX_SCREEN {
        return Err(protocol("native startup screen exceeded bound"));
    }
    if provider == ProviderKind::Antigravity {
        let screen = normalize(bytes);
        if [
            "Do you trust the contents of this project?",
            "Yes, I trust this folder",
            "No, exit",
        ]
        .iter()
        .all(|marker| screen.contains(marker))
        {
            let canonical = path_text(&cwd.canonicalize()?.to_string_lossy());
            // The native dialog can retain the application header behind it. Require the
            // exact displayed workspace, including boundaries, before selecting its Yes key.
            let normalized = format!(" {} ", path_text(&screen));
            if !normalized.contains(&format!(" {canonical} ")) {
                return Err(protocol("native trust screen showed a foreign workspace"));
            }
            return Ok(StartupState::TrustPrompt {
                input: b"y".to_vec(),
            });
        }
        if screen.contains("Antigravity CLI") && screen.contains("? for shortcuts") {
            return Ok(StartupState::Ready);
        }
        return Ok(StartupState::Unknown);
    }
    if provider != ProviderKind::ClaudeCode {
        return Ok(StartupState::Unknown);
    }
    // Claude Code rewords this dialog between minor releases (2.1.351 changed the key hint,
    // 2.1.358 the heading), so read only what the answer depends on: the two options, the
    // pointer on one of them, and the exact workspace.
    let rows = screen_rows(bytes);
    let Some(selected) = claude_trust_pointer(&rows) else {
        return Ok(StartupState::Unknown);
    };
    // A workspace wider than the terminal wraps, since 2.1.358 behind a left border. It must be
    // a whole paragraph, so a longer path that wraps where this one ends does not match.
    // ponytail: spacing is ignored on both sides, so paths that differ only in spacing compare
    // equal; compare cells if that ever matters.
    let compact = |value: &str| {
        path_text(value)
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '\u{2502}')
            .collect::<String>()
    };
    let canonical = compact(&cwd.canonicalize()?.to_string_lossy());
    if !rows
        .split(|row| row.trim().is_empty())
        .any(|paragraph| compact(&paragraph.concat()) == canonical)
    {
        return Err(protocol("native trust screen showed a foreign workspace"));
    }
    // The native screen defaults to No. Select Yes; the caller confirms only once Yes shows.
    Ok(match selected {
        TrustOption::Yes => StartupState::TrustSelected,
        TrustOption::No => StartupState::TrustPrompt {
            input: b"\x1b[B".to_vec(),
        },
    })
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum TrustOption {
    No,
    Yes,
}
/// The option under Claude Code's selection pointer, once both options are on screen.
/// Claude Code 2.1.316 draws the pointer as U+276F; older builds drew ">".
fn claude_trust_pointer(rows: &[String]) -> Option<TrustOption> {
    let pointed = |label: &str| {
        rows.iter()
            .find(|row| row.to_ascii_lowercase().contains(label))
            .map(|row| {
                row.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{2502}')
                    .starts_with(['\u{276f}', '>'])
            })
    };
    match (pointed(CLAUDE_TRUST_NO)?, pointed(CLAUDE_TRUST_YES)?) {
        (true, false) => Some(TrustOption::No),
        (false, true) => Some(TrustOption::Yes),
        _ => None,
    }
}
/// The visible text of each terminal row. A moved selection is redrawn as bare glyphs at
/// absolute positions (`CSI 14;2H` space, `CSI 15;2H` pointer), so later output must replace
/// the cells it covers. ponytail: only the moves and erases `ConPTY` sends at startup, and one
/// cell per character; use a terminal parser crate if more of a screen is ever needed.
fn screen_rows(bytes: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(bytes);
    let mut chars = text.chars();
    let mut rows: Vec<Vec<char>> = Vec::new();
    let (mut row, mut column) = (0_usize, 0_usize);
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                Some('[') => {
                    let mut params = String::new();
                    let command = chars.by_ref().find(|p| {
                        let end = ('\u{40}'..='\u{7e}').contains(p);
                        if !end {
                            params.push(*p);
                        }
                        end
                    });
                    let mut counts = params
                        .split(';')
                        .map(|value| value.parse::<usize>().unwrap_or(1).max(1));
                    let count = counts.next().unwrap_or(1);
                    match command {
                        Some('H' | 'f') => {
                            row = count - 1;
                            column = counts.next().unwrap_or(1) - 1;
                        }
                        Some('A') => row = row.saturating_sub(count),
                        Some('B') => row = row.saturating_add(count),
                        Some('C') => column = column.saturating_add(count),
                        Some('D') => column = column.saturating_sub(count),
                        Some('E') => (row, column) = (row.saturating_add(count), 0),
                        Some('F') => (row, column) = (row.saturating_sub(count), 0),
                        Some('G') => column = count - 1,
                        Some('K') if matches!(params.as_str(), "" | "0") => {
                            if let Some(line) = rows.get_mut(row) {
                                line.truncate(column);
                            }
                        }
                        Some('X') => {
                            if let Some(line) = rows.get_mut(row) {
                                line.iter_mut()
                                    .skip(column)
                                    .take(count)
                                    .for_each(|c| *c = ' ');
                            }
                        }
                        _ => {}
                    }
                }
                // Operating system commands end at BEL or ST.
                Some(']') => {
                    while let Some(p) = chars.next() {
                        if p == '\u{7}' || (p == '\u{1b}' && chars.next() == Some('\\')) {
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\r' => column = 0,
            '\n' => row += 1,
            c if !c.is_control() => {
                if rows.len() <= row {
                    rows.resize(row + 1, Vec::new());
                }
                let line = &mut rows[row];
                if line.len() <= column {
                    line.resize(column + 1, ' ');
                }
                line[column] = c;
                column += 1;
            }
            _ => {}
        }
        row = row.min(MAX_ROWS - 1);
        column = column.min(MAX_COLUMNS - 1);
    }
    rows.into_iter().map(String::from_iter).collect()
}
fn normalize(bytes: &[u8]) -> String {
    let mut output = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != 0x1b {
            output.push(bytes[index]);
            index += 1;
            continue;
        }
        index += 1;
        match bytes.get(index) {
            Some(b'[') => {
                index += 1;
                while index < bytes.len() && !(0x40..=0x7e).contains(&bytes[index]) {
                    index += 1;
                }
                if index == bytes.len() {
                    break;
                }
                let command = bytes[index];
                if matches!(
                    command,
                    b'C' | b'H' | b'f' | b'G' | b'A' | b'B' | b'E' | b'F'
                ) {
                    output.push(b' ');
                }
                // Formatting/erase commands add no literal text.
                index += 1;
            }
            Some(b']') => {
                index += 1;
                while index < bytes.len()
                    && bytes[index] != 7
                    && !(bytes[index] == 0x1b && bytes.get(index + 1) == Some(&b'\\'))
                {
                    index += 1;
                }
                if index < bytes.len() {
                    index += if bytes[index] == 7 { 1 } else { 2 };
                }
            }
            Some(_) => {
                index += 1;
            }
            None => break,
        }
    }
    String::from_utf8_lossy(&output)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
#[cfg(test)]
mod tests {
    use super::{NativeStartupScreen, StartupState, poll_screen};
    use crate::ProviderKind;
    use lazoo_runtime::TerminalOutput;
    #[test]
    fn framed_claude_trust_selects_yes_and_rejects_foreign_prefix() {
        let cwd = tempfile::tempdir().unwrap();
        let raw = format!(
            "\x1b[2J\x1b[3;2HAccessing\x1b[1Cworkspace:\x1b[5;2H{}\x1b[7;2HQuick\x1b[1Csafety\x1b[1Ccheck:\x1b[14;2H>\x1b[1CNo,\x1b[1Cexit\x1b[15;4HYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\x1b[17;2HEnter\x1b[1Cto\x1b[1Cconfirm",
            cwd.path().display()
        );
        assert_eq!(
            poll_screen(ProviderKind::ClaudeCode, cwd.path(), raw.as_bytes()).unwrap(),
            StartupState::TrustPrompt {
                input: b"\x1b[B".to_vec()
            }
        );
        let foreign = raw.replace(
            &cwd.path().display().to_string(),
            &format!("{}-foreign", cwd.path().display()),
        );
        assert!(poll_screen(ProviderKind::ClaudeCode, cwd.path(), foreign.as_bytes()).is_err());
        // A long task worktree path wraps onto the next row of the 120-column terminal and
        // pushes the text below it down.
        let shown = cwd.path().display().to_string();
        let (head, tail) = shown.split_at(shown.len() / 2);
        let wrapped = raw
            .replace(&shown, &format!("{head}\x1b[6;2H{tail}"))
            .replace("\x1b[7;2HQuick", "\x1b[8;2HQuick");
        assert!(matches!(
            poll_screen(ProviderKind::ClaudeCode, cwd.path(), wrapped.as_bytes()).unwrap(),
            StartupState::TrustPrompt { .. }
        ));
        let heavy_pointer = raw.replace("\x1b[14;2H>", "\x1b[14;2H\u{276f}");
        assert_eq!(
            poll_screen(
                ProviderKind::ClaudeCode,
                cwd.path(),
                heavy_pointer.as_bytes()
            )
            .unwrap(),
            StartupState::TrustPrompt {
                input: b"\x1b[B".to_vec()
            }
        );
        let pointer_on_yes = raw.replace("\x1b[14;2H>", "\x1b[14;2H ");
        assert_eq!(
            poll_screen(
                ProviderKind::ClaudeCode,
                cwd.path(),
                pointer_on_yes.as_bytes()
            )
            .unwrap(),
            StartupState::Unknown
        );
        // Claude 2.1.316 redraws only the two option rows after Down; the latest pointer wins,
        // and only a screen showing Yes selected is confirmed.
        let moved = format!(
            "{heavy_pointer}\x1b[14;2H \x1b[1CNo,\x1b[1Cexit\x1b[15;2H\u{276f}\x1b[1CYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder"
        );
        assert_eq!(
            poll_screen(ProviderKind::ClaudeCode, cwd.path(), moved.as_bytes()).unwrap(),
            StartupState::TrustSelected
        );
        let back = format!(
            "{moved}\x1b[14;2H\u{276f}\x1b[1CNo,\x1b[1Cexit\x1b[15;2H \x1b[1CYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder"
        );
        assert!(matches!(
            poll_screen(ProviderKind::ClaudeCode, cwd.path(), back.as_bytes()).unwrap(),
            StartupState::TrustPrompt { .. }
        ));
        // What Claude Code 2.1.316 actually writes after Down: bare glyphs at absolute rows.
        let bare_yes = format!(
            "{heavy_pointer}\x1b[?2026h\x1b[?2026l\x1b[14;2H \x1b[15;2H\u{276f}\x1b[?2026h\x1b[?2026l"
        );
        assert_eq!(
            poll_screen(ProviderKind::ClaudeCode, cwd.path(), bare_yes.as_bytes()).unwrap(),
            StartupState::TrustSelected
        );
        let bare_no = format!("{bare_yes}\x1b[14;2H\u{276f}\x1b[15;2H ");
        assert!(matches!(
            poll_screen(ProviderKind::ClaudeCode, cwd.path(), bare_no.as_bytes()).unwrap(),
            StartupState::TrustPrompt { .. }
        ));
        let mut parser = NativeStartupScreen::default();
        for (index, byte) in raw.bytes().enumerate() {
            let state = parser
                .consume(
                    ProviderKind::ClaudeCode,
                    cwd.path(),
                    &TerminalOutput {
                        start: index as u64,
                        end: index as u64 + 1,
                        bytes: vec![byte],
                        gap: false,
                    },
                )
                .unwrap();
            if index == raw.len() - 1 {
                assert!(matches!(state, StartupState::TrustPrompt { .. }));
            }
        }
    }
    /// The dialog Claude Code 2.1.351 draws. Its key hint went from "Enter to confirm" to
    /// "enter to confirm · esc to cancel", and the old exact match broke every Claude session.
    #[test]
    fn claude_trust_survives_reworded_chrome() {
        let cwd = tempfile::tempdir().unwrap();
        for hint in [
            "enter\x1b[1Cto\x1b[1Cconfirm\x1b[1C\u{b7}\x1b[1Cesc\x1b[1Cto\x1b[1Ccancel",
            "",
        ] {
            let raw = format!(
                "\x1b[2J\x1b[3;2HAccessing\x1b[1Cworkspace:\x1b[m\x1b[1m\x1b[5;2H{}\x1b[22m\x1b[7;2HQuick\x1b[1Csafety\x1b[1Ccheck:\x1b[94m\x1b[14;2H\u{276f}\x1b[1CNo,\x1b[1Cexit\x1b[m\x1b[15;4HYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\x1b[17;2H{hint}",
                cwd.path().display()
            );
            assert!(matches!(
                poll_screen(ProviderKind::ClaudeCode, cwd.path(), raw.as_bytes()).unwrap(),
                StartupState::TrustPrompt { .. }
            ));
        }
    }
    /// The dialog Claude Code 2.1.358 draws, captured from the CLI: the heading and the
    /// "Accessing workspace:" label are gone, and a long path wraps inside a left border.
    #[test]
    fn claude_trust_depends_on_options_and_workspace_not_wording() {
        let cwd = tempfile::tempdir().unwrap();
        let shown = cwd.path().display().to_string();
        let dialog = |workspace: &str| {
            format!(
                "\x1b[2J\x1b[m\x1b[H\x1b]0;claude\x07\x1b[?25h\x1b[>0q\x1b[?u\r\n{rule}\x1b[3;2HTrust\x1b[1Cthis\x1b[1Cfolder?{workspace}\x1b[8;2HFiles\x1b[1Chere\x1b[1Ccan\x1b[1Crun\x1b[1Ccode\x1b[1Cwithout\x1b[1Casking.\x1b]8;id=u;https://code.claude.com/docs\x1b\\\x1b[1CLearn more\x1b]8;;\x1b\\\x1b[10;2H\u{276f}\x1b[1CNo,\x1b[1Cexit\x1b[11;4HYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\x1b[13;2Henter\x1b[1Cto\x1b[1Cconfirm",
                rule = "\u{2500}".repeat(120)
            )
        };
        let poll = |raw: &str| poll_screen(ProviderKind::ClaudeCode, cwd.path(), raw.as_bytes());
        let prompt = StartupState::TrustPrompt {
            input: b"\x1b[B".to_vec(),
        };
        let (head, tail) = shown.split_at(shown.len() / 2);
        let short = dialog(&format!("\x1b[5;2H{shown}"));
        let wrapped = dialog(&format!(
            "\x1b[5;2H\u{2502}\x1b[1C{head}\x1b[6;2H\u{2502}\x1b[1C{tail}"
        ));
        for raw in [&short, &wrapped] {
            assert_eq!(poll(raw).unwrap(), prompt);
            // A redraw over the same cells is still one dialog.
            let redrawn = format!("{raw}{}", raw.replace("\x1b[2J", ""));
            assert_eq!(poll(&redrawn).unwrap(), prompt);
            let moved = format!("{raw}\x1b[10;2H \x1b[11;2H\u{276f}");
            assert_eq!(poll(&moved).unwrap(), StartupState::TrustSelected);
        }
        // A longer workspace that wraps exactly where this one ends is a different workspace.
        let longer = dialog(&format!(
            "\x1b[5;2H\u{2502}\x1b[1C{shown}\x1b[6;2H\u{2502}\x1b[1C\\elsewhere"
        ));
        assert!(poll(&longer).is_err());
        assert!(poll(&dialog(&format!("\x1b[5;2H{shown}-foreign"))).is_err());
        assert!(poll(&dialog("")).is_err());
        // A cursor position far outside the terminal must not size the screen.
        assert_eq!(
            poll("\x1b[4000000000;4000000000Hx").unwrap(),
            StartupState::Unknown
        );
    }
    #[test]
    fn antigravity_ready_is_native_prompt_not_sign_in() {
        let cwd = std::env::temp_dir();
        assert_eq!(
            poll_screen(
                ProviderKind::Antigravity,
                &cwd,
                b"Welcome to Antigravity CLI Signing in..."
            )
            .unwrap(),
            StartupState::Unknown
        );
        assert_eq!(
            poll_screen(
                ProviderKind::Antigravity,
                &cwd,
                b"Antigravity CLI 1.4.9 > ? for shortcuts"
            )
            .unwrap(),
            StartupState::Ready
        );
    }
    #[test]
    fn antigravity_trust_requires_exact_workspace_before_ready() {
        let cwd = tempfile::tempdir().unwrap();
        let screen = format!(
            "Antigravity CLI 1.4.9\r\n{}\r\n? for shortcuts\r\nDo you trust the contents of this project?\r\nYes, I trust this folder\r\nNo, exit",
            cwd.path().display()
        );
        assert_eq!(
            poll_screen(ProviderKind::Antigravity, cwd.path(), screen.as_bytes()).unwrap(),
            StartupState::TrustPrompt {
                input: b"y".to_vec()
            }
        );
        let foreign = screen.replace(
            &cwd.path().display().to_string(),
            &format!("{}-foreign", cwd.path().display()),
        );
        assert!(poll_screen(ProviderKind::Antigravity, cwd.path(), foreign.as_bytes()).is_err());
    }
}
