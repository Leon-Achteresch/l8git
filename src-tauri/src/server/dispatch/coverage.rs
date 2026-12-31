/// Intentionally unavailable to remote clients. Never expose host administration,
/// local credentials or window control just to satisfy command parity.
pub const LOCAL_ONLY_COMMANDS: &[&str] = &[
    "save_user_export",
    "save_user_export_bytes",
    // Read and write arbitrary host paths picked in a native dialog.
    "git_format_patch", "git_export_diff_patch", "git_patch_check", "git_patch_apply",
    "runtime_diagnostics",
    "startup_painted", "startup_remember", "startup_repository", "take_open_requests",
    // Local commit details may display private annotations on the desktop.
    "repo_commit_note",
    "repo_time_travel", "repo_time_travel_cancel",
    "fetch_claude_usage", "git_command_log_live", "read_image_data_url",
    "jira_credentials_status", "jira_delete_credentials", "jira_fetch_comments", "jira_fetch_issue",
    "jira_mcp_command", "jira_save_credentials", "jira_search_issues", "jira_sync_cursor_mcp",
    "jira_test_connection", "jira_write_policy",
    "remote_add_root", "remote_pair", "remote_remove_root", "remote_set_config",
    "remote_start", "remote_status", "remote_stop",
    // Hub tokens act on hosting accounts; keep that proxy off the remote server.
    "hub_api", "hub_download", "hub_download_save", "hub_job_log", "hub_screenshot_attachment", "hub_task_worktree", "hub_apply_suggestions", "hub_identity_profile", "hub_connect", "hub_disconnect", "hub_oauth_available", "hub_oauth_poll",
    "hub_oauth_start", "hub_use_for_git",
    // Would let a remote client make the host POST to any URL.
    "hub_t3_send",
    "workspace_fetch_desktop_available", "workspace_fetch_desktop_confirm",
    "workspace_fetch_desktop_start", "workspace_fetch_desktop_cancel",
    "workspace_fetch_desktop_revoke", "workspace_fetch_desktop_validate",
    // External diff/merge tools open GUI windows on the host and use its global git config.
    "git_external_tool_settings", "git_set_external_tool", "git_open_difftool", "git_open_mergetool",
];

const LIB_RS: &str = include_str!("../../lib.rs");

const SOURCES: [&str; 5] = [
    include_str!("agents.rs"),
    include_str!("git.rs"),
    include_str!("gitops.rs"),
    include_str!("pr.rs"),
    include_str!("system.rs"),
];

fn is_command_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

pub fn handler_commands() -> Vec<String> {
    let start = LIB_RS
        .find("tauri::generate_handler![")
        .expect("lib.rs contains a generate_handler! invocation");
    let block = &LIB_RS[start..];
    let end = block
        .find("])")
        .expect("generate_handler! invocation is closed");
    block[..end]
        .lines()
        .skip(1)
        .filter_map(|line| {
            let entry = line.trim().trim_end_matches(',').trim();
            let name = entry.rsplit("::").next()?;
            is_command_name(name).then(|| name.to_string())
        })
        .collect()
}

#[derive(Debug, Clone)]
pub struct Arm {
    pub name: String,
    pub first_required_arg: Option<String>,
}

fn split_params(signature: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0i32;
    let mut start = 0usize;
    for (index, ch) in signature.char_indices() {
        match ch {
            '<' | '(' | '[' => depth += 1,
            '>' | ')' | ']' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(&signature[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(&signature[start..]);
    parts
        .into_iter()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect()
}

fn first_required_arg(signature: &str) -> Option<String> {
    for param in split_params(signature) {
        let (name, ty) = param.split_once(':')?;
        let ty = ty.trim();
        let optional = ty.starts_with("Option<")
            || ty.starts_with("chan")
            || ty == "Value"
            || ty == "serde_json::Value";
        if !optional {
            return Some(name.trim().to_string());
        }
    }
    None
}

pub fn dispatch_arms() -> Vec<Arm> {
    let mut arms = Vec::new();
    for source in SOURCES {
        let bytes = source.as_bytes();
        let mut cursor = 0usize;
        while let Some(offset) = source[cursor..].find('"') {
            let open = cursor + offset;
            let Some(rel_close) = source[open + 1..].find('"') else {
                break;
            };
            let close = open + 1 + rel_close;
            let name = &source[open + 1..close];
            cursor = close + 1;
            let line_start = source[..open].rfind('\n').map_or(0, |i| i + 1);
            if source[line_start..open].trim_start() != "" {
                continue;
            }
            if !is_command_name(name) {
                continue;
            }
            let mut probe = close + 1;
            while probe < bytes.len() && (bytes[probe] as char).is_whitespace() {
                probe += 1;
            }
            if probe >= bytes.len() || bytes[probe] != b'(' {
                continue;
            }
            let mut depth = 0i32;
            let mut end = probe;
            for (index, ch) in source[probe..].char_indices() {
                match ch {
                    '(' => depth += 1,
                    ')' => {
                        depth -= 1;
                        if depth == 0 {
                            end = probe + index;
                            break;
                        }
                    }
                    _ => {}
                }
            }
            let signature = &source[probe + 1..end];
            arms.push(Arm {
                name: name.to_string(),
                first_required_arg: first_required_arg(signature),
            });
            cursor = end;
        }
    }
    arms
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::dispatch::{camel_case, dispatch};
    use crate::server::state::{ConnectionHandle, DispatchCtx, ServerState};
    use serde_json::json;
    use std::collections::BTreeSet;
    use std::sync::Arc;
    use tokio::sync::mpsc;

    fn ctx(cmd: &str) -> (DispatchCtx, mpsc::Receiver<axum::body::Bytes>) {
        let state = ServerState::new("host".into(), [5u8; 32], vec![]);
        let (tx, rx) = mpsc::channel(crate::server::state::OUTBOX_CAPACITY);
        let conn = Arc::new(ConnectionHandle::new(1, tx));
        (DispatchCtx::new(state, conn, 1, cmd), rx)
    }

    #[test]
    fn every_tauri_command_is_registered_in_the_dispatcher() {
        let handler: Vec<String> = handler_commands();
        let arms = dispatch_arms();
        let registered: Vec<String> = arms.iter().map(|a| a.name.clone()).collect();

        let handler_set: BTreeSet<&str> = handler.iter().map(String::as_str).collect();
        let registered_set: BTreeSet<&str> = registered.iter().map(String::as_str).collect();

        assert_eq!(handler.len(), handler_set.len(), "lib.rs lists a duplicate");
        assert_eq!(
            registered.len(),
            registered_set.len(),
            "a command is registered twice in server/dispatch"
        );

        let missing: Vec<&&str> = handler_set.difference(&registered_set).collect();
        let local: BTreeSet<&str> = LOCAL_ONLY_COMMANDS.iter().copied().collect();
        let absent: BTreeSet<&str> = missing.into_iter().copied().collect();
        assert_eq!(absent, local, "remote contract changed: explicitly classify each command");
        assert!(local.is_disjoint(&registered_set), "local command exposed remotely");

        let extra: Vec<&&str> = registered_set.difference(&handler_set).collect();
        assert!(extra.is_empty(), "dispatched but not a tauri command: {extra:?}");


    }

    #[tokio::test]
    async fn dispatch_claims_every_command_that_has_a_required_argument() {
        let mut claimed = 0usize;
        for arm in dispatch_arms() {
            let Some(required) = arm.first_required_arg.clone() else {
                continue;
            };
            let (c, _rx) = ctx(&arm.name);
            let result = dispatch(&arm.name, json!({}), &c).await;
            assert_eq!(
                result.err(),
                Some(crate::coded!(ServerMissingArgument, name = camel_case(&required))),
                "{} did not report its first required argument",
                arm.name
            );
            claimed += 1;
        }
        assert!(claimed > 0, "no dispatch commands were exercised");
    }

    #[tokio::test]
    async fn unknown_commands_are_not_claimed_by_any_module() {
        let (c, _rx) = ctx("l8git_no_such_command");
        assert!(dispatch("l8git_no_such_command", json!({}), &c)
            .await
            .unwrap_err()
            .contains("Unknown command"));
    }
}
