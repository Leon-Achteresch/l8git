use std::borrow::Cow;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::value::{to_raw_value, RawValue};
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::claude::pick_fields;

static SESSION_OWNERS: once_cell::sync::Lazy<std::sync::Mutex<std::collections::HashMap<String, u64>>> =
    once_cell::sync::Lazy::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

fn session_owner_status(session_id: &str, conn_id: u64) -> serde_json::Value {
    let mut owners = SESSION_OWNERS.lock().unwrap();
    let owner = *owners.entry(session_id.to_string()).or_insert(conn_id);
    serde_json::json!({ "owner": owner, "readOnly": owner != conn_id })
}

fn claim_session_owner(session_id: &str, conn_id: u64) -> serde_json::Value {
    let mut owners = SESSION_OWNERS.lock().unwrap();
    owners.insert(session_id.to_string(), conn_id);
    serde_json::json!({ "owner": conn_id, "readOnly": false })
}

fn release_session_owner(session_id: &str, conn_id: u64) {
    let mut owners = SESSION_OWNERS.lock().unwrap();
    if owners.get(session_id) == Some(&conn_id) {
        owners.remove(session_id);
    }
}

pub(crate) fn force_release_session_owner(session_id: &str) {
    let mut owners = SESSION_OWNERS.lock().unwrap();
    owners.remove(session_id);
}

pub(crate) fn release_connection_owners(conn_id: u64) {
    SESSION_OWNERS.lock().unwrap().retain(|_, owner| *owner != conn_id);
}

fn ensure_option_paths_allowed(
    ctx: &crate::server::state::DispatchCtx,
    options: Option<&crate::agent_transport::AgentTransportOptions>,
) -> Result<(), String> {
    let Some(options) = options else {
        return Ok(());
    };
    let allowed = ctx.state.allowed_roots();
    for path in options.path_arguments() {
        crate::server::config::check_path(&allowed, path)?;
    }
    Ok(())
}

const MAX_SENT_LISTS: usize = 128;
const MAX_KNOWN_REPLIES: usize = 256;
const READ_RESULT_KEYS: [&str; 4] = ["structuredPatch", "usage", "interrupted", "returnCode"];
const READ_THREAD_KEYS: [&str; 10] = [
    "id",
    "cwd",
    "name",
    "preview",
    "createdAt",
    "updatedAt",
    "status",
    "modelProvider",
    "isPinned",
    "turns",
];
const UNREAD_TOOL_KEYS: [&str; 13] = [
    "commandActions",
    "source",
    "processId",
    "scriptPath",
    "pluginId",
    "durationMs",
    "startedAtMs",
    "completedAtMs",
    "environmentId",
    "appContext",
    "mcpAppUi",
    "mcpAppResourceUri",
    "readOnlyHint",
];

static SENT_ROWS: once_cell::sync::Lazy<Mutex<HashMap<String, Vec<u64>>>> =
    once_cell::sync::Lazy::new(Default::default);
static KNOWN_REPLIES: once_cell::sync::Lazy<Mutex<HashMap<(String, String), String>>> =
    once_cell::sync::Lazy::new(Default::default);

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Reply<F, C> {
    Full(F),
    Compact(C),
}

#[derive(Serialize)]
pub(super) struct Tagged<T> {
    tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<T>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Row {
    Known(usize),
    Changed(Box<RawValue>),
}

fn is_compact(view: &Option<String>) -> bool {
    view.as_deref() == Some("compact")
}

fn hash_of(value: impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

fn raw_json(value: impl Serialize) -> Result<Box<RawValue>, String> {
    to_raw_value(&value).map_err(|error| error.to_string())
}

struct SentRows {
    previous: HashMap<u64, usize>,
    hashes: Vec<u64>,
}

impl SentRows {
    fn after(known: Option<&str>) -> Self {
        let sent = SENT_ROWS.lock().unwrap_or_else(|error| error.into_inner());
        let previous = known
            .and_then(|known| sent.get(known))
            .map(|hashes| hashes.iter().enumerate().map(|(at, hash)| (*hash, at)).collect())
            .unwrap_or_default();
        Self { previous, hashes: Vec::new() }
    }

    fn known_position(&mut self, row: &str) -> Option<usize> {
        let hash = hash_of(row);
        self.hashes.push(hash);
        self.previous.get(&hash).copied()
    }

    fn remember(self) -> String {
        let tag = format!("{:016x}", hash_of(&self.hashes));
        let mut sent = SENT_ROWS.lock().unwrap_or_else(|error| error.into_inner());
        if sent.len() >= MAX_SENT_LISTS && !sent.contains_key(&tag) {
            sent.clear();
        }
        sent.insert(tag.clone(), self.hashes);
        tag
    }
}

pub(super) fn tagged_value<T: Serialize>(
    value: T,
    view: &Option<String>,
    known: Option<String>,
) -> Result<Reply<T, Tagged<Box<RawValue>>>, String> {
    if !is_compact(view) {
        return Ok(Reply::Full(value));
    }
    let data = raw_json(value)?;
    let tag = format!("{:016x}", hash_of(data.get()));
    let data = (known.as_ref() != Some(&tag)).then_some(data);
    Ok(Reply::Compact(Tagged { tag, data }))
}

fn tagged_rows<T: Serialize>(
    rows: Vec<T>,
    view: &Option<String>,
    known: Option<String>,
) -> Result<Reply<Vec<T>, Tagged<Vec<Row>>>, String> {
    if !is_compact(view) {
        return Ok(Reply::Full(rows));
    }
    let mut sent = SentRows::after(known.as_deref());
    let mut data = Vec::with_capacity(rows.len());
    for row in rows {
        let row = raw_json(row)?;
        data.push(sent.known_position(row.get()).map_or(Row::Changed(row), Row::Known));
    }
    let tag = sent.remember();
    let data = (known.as_ref() != Some(&tag)).then_some(data);
    Ok(Reply::Compact(Tagged { tag, data }))
}

type Fields<'a> = Vec<(String, &'a RawValue)>;

fn fields(raw: &str) -> Option<Fields<'_>> {
    pick_fields(raw, |_| true).ok()
}

fn field<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    Some(pick_fields(raw, |candidate| candidate == name).ok()?.pop()?.1.get())
}

fn rewrite<'a>(fields: Fields<'a>, mut edit: impl FnMut(&str, &'a str) -> Option<Cow<'a, str>>) -> Option<String> {
    let mut object = String::from("{");
    for (name, value) in fields {
        let Some(value) = edit(&name, value.get()) else {
            continue;
        };
        if object.len() > 1 {
            object.push(',');
        }
        object.push_str(&serde_json::to_string(&name).ok()?);
        object.push(':');
        object.push_str(&value);
    }
    object.push('}');
    Some(object)
}

fn or_raw(rewritten: Option<String>, raw: &str) -> Option<Cow<'_, str>> {
    Some(rewritten.map_or(Cow::Borrowed(raw), Cow::Owned))
}

fn without(fields: Fields, unread: &[&str]) -> Option<String> {
    rewrite(fields, |name, value| (!unread.contains(&name)).then_some(Cow::Borrowed(value)))
}

fn rewrite_items(raw: &str, mut edit: impl FnMut(&str) -> Option<Cow<'_, str>>) -> Option<String> {
    let items: Vec<&RawValue> = serde_json::from_str(raw).ok()?;
    let items: Vec<Cow<str>> = items.into_iter().filter_map(|item| edit(item.get())).collect();
    Some(format!("[{}]", items.join(",")))
}

fn without_inline_data(part: &str) -> Option<String> {
    rewrite(fields(part)?, |name, value| {
        if name == "source" && field(value, "type") == Some(r#""base64""#) {
            return or_raw(without(fields(value)?, &["data"]), value);
        }
        Some(Cow::Borrowed(value))
    })
}

fn tool_result(block: &str) -> Option<Cow<'_, str>> {
    if field(block, "type") != Some(r#""tool_result""#) {
        return None;
    }
    if !block.contains(r#""base64""#) {
        return Some(Cow::Borrowed(block));
    }
    let rewritten = rewrite(fields(block)?, |name, value| match name {
        "content" => or_raw(rewrite_items(value, |part| or_raw(without_inline_data(part), part)), value),
        _ => Some(Cow::Borrowed(value)),
    });
    or_raw(rewritten, block)
}

fn unsigned_block(block: &str) -> Option<Cow<'_, str>> {
    if !block.contains(r#""signature""#) || field(block, "type") != Some(r#""thinking""#) {
        return Some(Cow::Borrowed(block));
    }
    or_raw(without(fields(block)?, &["signature"]), block)
}

fn is_read_stream_event(event: &str) -> bool {
    match field(event, "type") {
        Some(r#""content_block_start""# | r#""content_block_stop""#) => true,
        Some(r#""content_block_delta""#) => {
            !event.contains(r#""signature_delta""#)
                || field(event, "delta").and_then(|delta| field(delta, "type")) != Some(r#""signature_delta""#)
        }
        _ => false,
    }
}

fn assistant_message(message: &str) -> Option<String> {
    rewrite(fields(message)?, |name, value| match name {
        "content" => or_raw(rewrite_items(value, unsigned_block), value),
        "id" | "model" => Some(Cow::Borrowed(value)),
        _ => None,
    })
}

fn user_message(message: &str) -> Option<String> {
    rewrite(fields(message)?, |name, value| match name {
        "content" => Some(rewrite_items(value, tool_result).unwrap_or_else(|| "[]".into()).into()),
        _ => Some(Cow::Borrowed(value)),
    })
}

fn claude_payload(raw: &str) -> Option<String> {
    let payload = fields(raw)?;
    let value = |name: &str| payload.iter().rfind(|(field, _)| field == name).map(|(_, value)| value.get());
    match (value("type")?, value("subtype")) {
        (r#""stream_event""#, _) => Some(match value("event").filter(|event| is_read_stream_event(event)) {
            Some(event) => format!(r#"{{"type":"stream_event","event":{event}}}"#),
            None => r#"{"type":"stream_event"}"#.into(),
        }),
        (r#""assistant""#, _) => rewrite(payload, |name, value| match name {
            "message" => or_raw(assistant_message(value), value),
            _ => Some(Cow::Borrowed(value)),
        }),
        (r#""user""#, _) => rewrite(payload, |name, value| match name {
            "tool_use_result" | "toolUseResult" => rewrite(fields(value)?, |name, value| {
                READ_RESULT_KEYS.contains(&name).then_some(Cow::Borrowed(value))
            })
            .map(Cow::Owned),
            "message" => or_raw(user_message(value), value),
            _ => Some(Cow::Borrowed(value)),
        }),
        (r#""result""#, Some(r#""success""#)) if value("is_error") == Some("false") => {
            without(payload, &["result", "modelUsage", "permission_denials"])
        }
        (r#""system""#, Some(r#""init""#)) => without(payload, &["tools", "slash_commands", "plugins"]),
        (r#""system""#, Some(r#""hook_response""#)) => without(payload, &["output", "stdout", "stderr"]),
        _ => None,
    }
}

fn codex_item(item: &str) -> Option<Cow<'_, str>> {
    let Some(parts) = fields(item) else {
        return Some(Cow::Borrowed(item));
    };
    let is_tool = parts.iter().any(|(name, value)| {
        name == "type" && matches!(value.get(), r#""commandExecution""# | r#""mcpToolCall""#)
    });
    or_raw(is_tool.then(|| without(parts, &UNREAD_TOOL_KEYS)).flatten(), item)
}

fn known_row<'a>(sent: &mut SentRows, row: Cow<'a, str>) -> Option<Cow<'a, str>> {
    Some(sent.known_position(&row).map_or(row, |at| at.to_string().into()))
}

fn codex_thread(thread: &str, sent: &mut SentRows) -> Option<String> {
    rewrite(fields(thread)?, |name, value| match name {
        "turns" => or_raw(
            rewrite_items(value, |turn| {
                let compact = fields(turn).and_then(|parts| {
                    rewrite(parts, |name, value| match name {
                        "items" => or_raw(rewrite_items(value, |item| known_row(sent, codex_item(item)?)), value),
                        _ => Some(Cow::Borrowed(value)),
                    })
                });
                or_raw(compact, turn)
            }),
            value,
        ),
        _ => READ_THREAD_KEYS.contains(&name).then_some(Cow::Borrowed(value)),
    })
}

fn codex_result(result: &str, sent: &mut SentRows) -> Option<String> {
    rewrite(fields(result)?, |name, value| match name {
        "data" => or_raw(
            rewrite_items(value, |thread| {
                let row = fields(thread).and_then(|parts| {
                    rewrite(parts, |name, value| READ_THREAD_KEYS.contains(&name).then_some(Cow::Borrowed(value)))
                });
                known_row(sent, or_raw(row, thread)?)
            }),
            value,
        ),
        "thread" => or_raw(codex_thread(value, sent), value),
        "readStates" => None,
        _ => Some(Cow::Borrowed(value)),
    })
}

fn codex_payload(raw: &str, session_id: &str) -> Option<String> {
    let payload = fields(raw)?;
    let value = |name: &str| payload.iter().rfind(|(field, _)| field == name).map(|(_, value)| value.get());
    match (value("method"), value("id")) {
        (Some(method @ (r#""item/started""# | r#""item/completed""# | r#""turn/diff/updated""#)), None) => {
            let is_diff = method == r#""turn/diff/updated""#;
            rewrite(payload, |name, value| match name {
                "params" => or_raw(
                    fields(value).and_then(|params| {
                        rewrite(params, |name, value| match name {
                            "item" => codex_item(value),
                            "diff" if is_diff => None,
                            _ => Some(Cow::Borrowed(value)),
                        })
                    }),
                    value,
                ),
                _ => Some(Cow::Borrowed(value)),
            })
        }
        (None, Some(id)) => {
            let known = KNOWN_REPLIES
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .remove(&(session_id.to_string(), id.to_string()))?;
            value("result")?;
            let mut sent = SentRows::after(Some(&known));
            let reply = rewrite(payload, |name, value| match name {
                "result" => or_raw(codex_result(value, &mut sent), value),
                _ => Some(Cow::Borrowed(value)),
            })?;
            Some(format!(r#"{{"tag":"{}",{}"#, sent.remember(), &reply[1..]))
        }
        _ => None,
    }
}

fn expect_known_reply(session_id: &str, message: &serde_json::Value, known: Option<String>) {
    let (Some(id), Some(known)) = (message.get("id"), known) else {
        return;
    };
    let mut replies = KNOWN_REPLIES.lock().unwrap_or_else(|error| error.into_inner());
    if replies.len() >= MAX_KNOWN_REPLIES {
        replies.clear();
    }
    replies.insert((session_id.to_string(), id.to_string()), known);
}

fn compact_event(raw: &str, compact_payload: impl Fn(&str) -> Option<String>) -> Option<String> {
    let (head, payload) = raw.split_once(r#""payload":"#)?;
    let payload = compact_payload(payload.strip_suffix('}')?)?;
    Some(format!(r#"{head}"payload":{payload}}}"#))
}

fn event_channel<T>(
    on_event: Channel<InvokeResponseBody>,
    compact_payload: impl Fn(&str) -> Option<String> + Send + Sync + 'static,
) -> Channel<T> {
    Channel::new(move |body| {
        on_event.send(match body {
            InvokeResponseBody::Json(raw) => {
                InvokeResponseBody::Json(compact_event(&raw, &compact_payload).unwrap_or(raw))
            }
            body => body,
        })
    })
}

pub async fn dispatch(
    cmd: &str,
    args: impl std::borrow::Borrow<serde_json::Value>,
    ctx: &crate::server::state::DispatchCtx,
) -> Option<Result<Vec<u8>, String>> {
    let args: &serde_json::Value = args.borrow();
    crate::dispatch_table! { cmd, args, ctx;

        "agent_addon_config_read" (path: String, provider: String) => {
            crate::agent_addons::agent_addon_config_read(path, provider).await
        }

        "agent_addon_config_write" (path: String, provider: String, contents: String) => {
            crate::agent_addons::agent_addon_config_write(path, provider, contents).await
        }

        "renderer_mcp_command" () => {
            crate::renderer_mcp::renderer_mcp_command()
        }

        "agent_transport_open" (
            provider: String,
            session_id: String,
            options: Option<crate::agent_transport::AgentTransportOptions>,
            view: Option<String>,
            on_event: chan InvokeResponseBody
        ) => {
            let compact_provider = is_compact(&view).then(|| provider.trim().to_ascii_lowercase());
            let event_session = session_id.clone();
            let on_event = event_channel(on_event, move |payload| match compact_provider.as_deref()? {
                "claude" => claude_payload(payload),
                "codex" => codex_payload(payload, &event_session),
                _ => None,
            });
            match ensure_option_paths_allowed(ctx, options.as_ref()) {
                Err(error) => Err(error),
                Ok(()) => {
                    let session_id_for_owner = session_id.clone();
                    crate::agent_transport::agent_transport_open_inner(
                        &ctx.state.agents,
                        provider,
                        session_id,
                        options,
                        on_event,
                    )
                    .await
                    .and_then(|handle| {
                        serde_json::to_value(handle).map_err(|error| error.to_string())
                    })
                    .map(|mut value| {
                        let owner = session_owner_status(&session_id_for_owner, ctx.conn.id);
                        if let (Some(object), Some(owner_object)) =
                            (value.as_object_mut(), owner.as_object())
                        {
                            object.extend(owner_object.clone());
                        }
                        value
                    })
                }
            }
        }

        "agent_session_claim" (session_id: String) => {
            let claimed = claim_session_owner(&session_id, ctx.conn.id);
            if ctx.conn.is_released() {
                release_connection_owners(ctx.conn.id);
            }
            Ok::<_, String>(claimed)
        }

        "agent_transport_send" (id: u32, session_id: String, message: serde_json::Value, known: Option<String>) => {
            expect_known_reply(&session_id, &message, known);
            crate::agent_transport::agent_transport_send_inner(
                &ctx.state.agents,
                id,
                session_id,
                message,
            )
        }

        "agent_transport_close" (id: u32, session_id: String) => {
            release_session_owner(&session_id, ctx.conn.id);
            crate::agent_transport::agent_transport_close_inner(&ctx.state.agents, id, session_id)
        }

        "agent_transport_close_all" () => {
            crate::agent_transport::agent_transport_close_all_inner(&ctx.state.agents)
        }

        "opencode_cli" (args: Vec<String>, cwd: Option<String>) => {
            crate::agent_transport::opencode_cli(args, cwd).await
        }

        "opencode_delete_session" (path: String, session_id: String) => {
            crate::agent_transport::opencode_delete_session(path, session_id).await
        }

        "claude_list_sessions" (paths: Vec<String>, view: Option<String>, known: Option<String>) => {
            crate::claude::claude_list_sessions(paths, None)
                .await
                .and_then(|sessions| tagged_rows(sessions, &view, known))
        }

        "claude_read_session" (path: String, session_id: String, view: Option<String>, known: Option<String>) => {
            if is_compact(&view) {
                crate::claude::claude_read_session_tail(path, session_id, known.unwrap_or_default(), None)
                    .await
                    .map(Reply::Compact)
            } else {
                crate::claude::claude_read_session(path, session_id, None).await.map(Reply::Full)
            }
        }

        "claude_rename_session" (path: String, session_id: String, title: String) => {
            crate::claude::claude_rename_session(path, session_id, title, None).await
        }

        "claude_delete_session" (path: String, session_id: String) => {
            crate::claude::claude_delete_session(path, session_id, None).await
        }

        "claude_fork_session" (path: String, session_id: String, up_to_message_uuid: String) => {
            crate::claude::claude_fork_session(path, session_id, up_to_message_uuid, None).await
        }

        "claude_auth_status" (config_dir: Option<String>) => {
            crate::claude::claude_auth_status(config_dir).await
        }

        "claude_version_status" () => {
            crate::claude::claude_version_status().await
        }

        "claude_start_login" (config_dir: Option<String>) => {
            crate::claude::claude_start_login(config_dir).await
        }

        "claude_cancel_login" (config_dir: Option<String>) => {
            crate::claude::claude_cancel_login(config_dir).await
        }

        "claude_logout" (config_dir: Option<String>) => {
            crate::claude::claude_logout(config_dir).await
        }

        "claude_effective_settings" (config_dir: Option<String>, repo: String) => {
            crate::claude::claude_effective_settings(config_dir, repo).await
        }

        "claude_write_settings" (scope: String, config_dir: Option<String>, repo: String, json: serde_json::Value) => {
            crate::claude::claude_write_settings(scope, config_dir, repo, json).await
        }

        "agent_diagnostics_report" (config_dir: Option<String>, repo: Option<String>) => {
            crate::claude::agent_diagnostics_report(config_dir, repo).await
        }

        "claude_list_plugins" (path: String) => {
            crate::claude::claude_list_plugins(path).await
        }

        "claude_list_skills" (path: String) => {
            crate::claude::claude_list_skills(path).await
        }

        "claude_list_hooks" (path: String) => {
            crate::claude::claude_list_hooks(path).await
        }

        "claude_list_capability_files" (path: String, kind: String) => {
            crate::claude::claude_list_capability_files(path, kind).await
        }

        "claude_read_capability_file" (path: String, file: String) => {
            crate::claude::claude_read_capability_file(path, file).await
        }

        "claude_write_capability_file" (path: String, file: String, contents: String) => {
            crate::claude::claude_write_capability_file(path, file, contents).await
        }

        "claude_delete_capability_file" (path: String, file: String) => {
            crate::claude::claude_delete_capability_file(path, file).await
        }

        "claude_set_hook_disabled" (
            path: String,
            source: String,
            key: String,
            disabled: bool
        ) => {
            crate::claude::claude_set_hook_disabled(path, source, key, disabled).await
        }

        "claude_set_plugin_enabled" (path: String, plugin: String, enabled: bool) => {
            crate::claude::claude_set_plugin_enabled(path, plugin, enabled).await
        }

        "claude_uninstall_plugin" (path: String, plugin: String) => {
            crate::claude::claude_uninstall_plugin(path, plugin).await
        }

        "claude_mcp_remove" (path: String, name: String) => {
            crate::claude::claude_mcp_remove(path, name).await
        }

        "claude_mcp_login" (path: String, name: String) => {
            crate::claude::claude_mcp_login(path, name).await
        }

        "agent_cap_inventory" (path: String) => {
            crate::capability_sync::agent_cap_inventory(path).await
        }

        "agent_cap_copy" (
            path: String,
            items: Vec<crate::capability_sync::CapabilityRef>,
            targets: Vec<crate::capability_sync::CapabilityTargetRef>,
            overwrite: bool
        ) => {
            crate::capability_sync::agent_cap_copy(path, items, targets, overwrite).await
        }

        "agent_cap_delete" (
            path: String,
            items: Vec<crate::capability_sync::CapabilityRef>
        ) => {
            crate::capability_sync::agent_cap_delete(path, items).await
        }

        "agent_cap_sync_plan" (
            path: String,
            source: crate::capability_sync::CapabilityTargetRef,
            targets: Vec<crate::capability_sync::CapabilityTargetRef>,
            kinds: Vec<String>,
            include_extras: bool
        ) => {
            crate::capability_sync::agent_cap_sync_plan(path, source, targets, kinds, include_extras).await
        }

        "agent_cap_sync_apply" (
            path: String,
            entries: Vec<crate::capability_sync::CapabilityPlanEntry>,
            delete_extras: bool
        ) => {
            crate::capability_sync::agent_cap_sync_apply(path, entries, delete_extras).await
        }

        "agent_market_search" (
            kind: String,
            query: String,
            sort: String,
            min_stars: Option<u64>
        ) => {
            crate::capability_market::agent_market_search(kind, query, sort, min_stars).await
        }

        "agent_market_inspect" (full_name: String, ref_name: Option<String>) => {
            crate::capability_market::agent_market_inspect(full_name, ref_name).await
        }

        "agent_market_install" (
            path: String,
            full_name: String,
            ref_name: String,
            assets: Vec<crate::capability_market::MarketAsset>,
            targets: Vec<crate::capability_sync::CapabilityTargetRef>,
            overwrite: bool
        ) => {
            crate::capability_market::agent_market_install(
                path,
                full_name,
                ref_name,
                assets,
                targets,
                overwrite,
            )
            .await
        }

        "agent_market_add_mcp" (
            path: String,
            spec: crate::capability_sync::McpSpec,
            targets: Vec<crate::capability_sync::CapabilityTargetRef>
        ) => {
            crate::capability_market::agent_market_add_mcp(path, spec, targets).await
        }

        "agent_market_preview" (full_name: String, ref_name: String, file: String) => {
            crate::capability_market::agent_market_preview(full_name, ref_name, file).await
        }

        "agent_market_target_path" (
            path: String,
            target: crate::capability_sync::CapabilityTargetRef,
            kind: String
        ) => {
            crate::capability_market::agent_market_target_path(path, target, kind).await
        }

        "cursor_list_sessions" (paths: Vec<String>, view: Option<String>, known: Option<String>) => {
            crate::cursor::cursor_list_sessions(paths)
                .await
                .and_then(|sessions| tagged_rows(sessions, &view, known))
        }

        "cursor_delete_session" (session_id: String) => {
            crate::cursor::cursor_delete_session(session_id).await
        }

        "cursor_rename_session" (session_id: String, title: String) => {
            crate::cursor::cursor_rename_session(session_id, title).await
        }

        "cursor_list_hooks" (path: String) => {
            crate::cursor::cursor_list_hooks(path).await
        }

        "cursor_cli" (args: Vec<String>, cwd: Option<String>) => {
            crate::cursor::cursor_cli(args, cwd).await
        }

        "agent_review_summary" (
            worktree_path: String,
            base_path: String,
            include_fingerprint: Option<bool>,
            view: Option<String>,
            known: Option<String>
        ) => {
            crate::agent_review::agent_review_summary(worktree_path, base_path, include_fingerprint)
                .await
                .and_then(|summary| tagged_value(summary, &view, known))
        }

        "agent_review_file_diff" (
            worktree_path: String,
            merge_base: String,
            file: String,
            view: Option<String>,
            known: Option<String>
        ) => {
            crate::agent_review::agent_review_file_diff(worktree_path, merge_base, file)
                .await
                .and_then(|diff| tagged_value(diff, &view, known))
        }

        "agent_review_commit_checked" (
            worktree_path: String, base_path: String, message: String,
            expected_base_branch: String, expected_session_branch: String,
            expected_base_head: String, expected_session_head: String,
            expected_fingerprint: String
        ) => {
            crate::agent_review::agent_review_commit_checked(worktree_path, base_path, message,
                expected_base_branch, expected_session_branch, expected_base_head,
                expected_session_head, expected_fingerprint).await
        }

        "agent_review_discard_change" (worktree_path: String, merge_base: String, file: String, expected_fingerprint: String, patch: Option<String>) => {
            crate::agent_review::agent_review_discard_change(worktree_path, merge_base, file, expected_fingerprint, patch).await
        }

        "agent_review_branch_merged" (path: String, branch: String) => {
            crate::agent_review::agent_review_branch_merged(path, branch).await
        }

        "agent_review_delete_branch_checked" (path: String, branch: String, expected_head: String, expected_base_branch: String) => {
            crate::agent_review::agent_review_delete_branch_checked(path, branch, expected_head, expected_base_branch).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::state::{ConnectionHandle, DispatchCtx, ServerState, OUTBOX_CAPACITY};
    use serde_json::json;
    use std::sync::Arc;
    use tokio::sync::mpsc;

    #[tokio::test]
    async fn agent_options_pointing_outside_the_allowlist_never_reach_the_cli() {
        let state = ServerState::new("host".into(), [5u8; 32], vec![std::env::temp_dir()]);
        let (tx, _rx) = mpsc::channel(OUTBOX_CAPACITY);
        let ctx = DispatchCtx::new(
            state,
            Arc::new(ConnectionHandle::new(1, tx)),
            1,
            "agent_transport_open",
        );
        let result = dispatch(
            "agent_transport_open",
            json!({
                "provider": "cursor",
                "sessionId": "s1",
                "options": { "addDirs": ["/etc"], "prompt": "hallo", "agentsTrusted": true },
                "onEvent": { "__channel__": true }
            }),
            &ctx,
        )
        .await
        .expect("the command is dispatched");
        assert!(result.unwrap_err().contains("not shared"));
    }

    #[test]
    fn compact_claude_frames_lose_only_what_the_phone_never_reads() {
        let same = |frame: &str| (frame.to_string(), frame.to_string());
        let pair = |full: &str, compact: &str| (full.to_string(), compact.to_string());
        let cases = [
            pair(
                r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"a \"b\" ü"}},"session_id":"s","parent_tool_use_id":null,"uuid":"u"}"#,
                r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"a \"b\" ü"}}}"#,
            ),
            pair(
                r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"x"}},"uuid":"u"}"#,
                r#"{"type":"stream_event"}"#,
            ),
            pair(r#"{"type":"stream_event","event":{"type":"message_start","message":{"usage":{}}}}"#, r#"{"type":"stream_event"}"#),
            pair(
                r#"{"type":"assistant","message":{"id":"m","type":"message","model":"x","content":[{"type":"thinking","thinking":"t","signature":"s"},{"type":"tool_use","id":"1","name":"T","input":{"z":1,"signature":"kept","a":2}}],"usage":{"input_tokens":1}},"session_id":"s","uuid":"u"}"#,
                r#"{"type":"assistant","message":{"id":"m","model":"x","content":[{"type":"thinking","thinking":"t"},{"type":"tool_use","id":"1","name":"T","input":{"z":1,"signature":"kept","a":2}}]},"session_id":"s","uuid":"u"}"#,
            ),
            pair(
                r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"x"},{"type":"tool_result","tool_use_id":"1","content":[{"type":"image","source":{"type":"base64","data":"AAAA","media_type":"image/png"}},{"type":"image","source":{"type":"url","data":"kept"}}]},{"type":"tool_result","tool_use_id":"2","is_error":true,"content":"no"}]},"tool_use_result":{"stdout":"o","structuredPatch":[{"lines":["+a"]}],"interrupted":true,"originalFile":"x"},"uuid":"u"}"#,
                r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"1","content":[{"type":"image","source":{"type":"base64","media_type":"image/png"}},{"type":"image","source":{"type":"url","data":"kept"}}]},{"type":"tool_result","tool_use_id":"2","is_error":true,"content":"no"}]},"tool_use_result":{"structuredPatch":[{"lines":["+a"]}],"interrupted":true},"uuid":"u"}"#,
            ),
            pair(
                r#"{"type":"user","tool_use_result":"Error: no such file","toolUseResult":{"usage":{"input_tokens":1},"returnCode":2,"content":"x"}}"#,
                r#"{"type":"user","toolUseResult":{"usage":{"input_tokens":1},"returnCode":2}}"#,
            ),
            pair(
                r#"{"type":"user","message":{"role":"user","content":"hello"},"session_id":"s"}"#,
                r#"{"type":"user","message":{"role":"user","content":[]},"session_id":"s"}"#,
            ),
            pair(
                r#"{"type":"result","subtype":"success","is_error":false,"result":"text","usage":{"input_tokens":1},"modelUsage":{},"permission_denials":[],"session_id":"s"}"#,
                r#"{"type":"result","subtype":"success","is_error":false,"usage":{"input_tokens":1},"session_id":"s"}"#,
            ),
            pair(
                r#"{"type":"system","subtype":"init","tools":["Bash"],"mcp_servers":[],"slash_commands":["x"],"skills":["y"],"plugins":[]}"#,
                r#"{"type":"system","subtype":"init","mcp_servers":[],"skills":["y"]}"#,
            ),
            pair(
                r#"{"type":"system","subtype":"hook_response","hook_id":"h","output":"o","stdout":"o","stderr":"","exit_code":0}"#,
                r#"{"type":"system","subtype":"hook_response","hook_id":"h","exit_code":0}"#,
            ),
            same(r#"{"type":"result","subtype":"success","is_error":true,"result":"limit reached"}"#),
            same(r#"{"type":"result","subtype":"error_during_execution","is_error":false,"result":"x"}"#),
            same(r#"{"type":"control_request","request_id":"1","request":{"subtype":"can_use_tool","input":{"tool_use_result":1}}}"#),
            same(r#"{"type":"control_response","response":{"commands":[{"name":"x"}]}}"#),
            same(r#"{"type":"system","subtype":"task_progress","output":"kept"}"#),
            same(r#""a diagnostic line""#),
            same("0"),
        ];
        for (full, compact) in cases {
            let frame = |payload: &str| format!(r#"{{"sessionId":"s","sequence":7,"stream":"json","payload":{payload}}}"#);
            assert_eq!(compact_event(&frame(&full), claude_payload).unwrap_or(frame(&full)), frame(&compact));
        }
    }

    #[test]
    fn event_channels_pass_frames_through_unless_compact() {
        let event = json!({"payload": {"tool_use_result": "x", "type": "user"}});
        for (compact, expected) in [(false, event.to_string()), (true, r#"{"payload":{"type":"user"}}"#.to_string())] {
            let (sender, sent) = std::sync::mpsc::channel();
            let on_event = Channel::new(move |body| {
                let InvokeResponseBody::Json(raw) = body else { unreachable!() };
                sender.send(raw).unwrap();
                Ok(())
            });
            let filter = move |payload: &str| compact.then(|| claude_payload(payload)).flatten();
            event_channel(on_event, filter).send(event.clone()).unwrap();
            assert_eq!(sent.recv().unwrap(), expected);
        }
    }

    #[test]
    fn compact_codex_frames_lose_only_what_the_phone_never_reads() {
        let cases = [
            (
                r#"{"method":"item/completed","params":{"item":{"type":"commandExecution","id":"1","command":"ls","commandActions":[{"command":"ls"}],"source":"agent","status":"completed","aggregatedOutput":"a \"b\"","durationMs":4},"threadId":"t","turnId":"u"}}"#,
                r#"{"method":"item/completed","params":{"item":{"type":"commandExecution","id":"1","command":"ls","status":"completed","aggregatedOutput":"a \"b\""},"threadId":"t","turnId":"u"}}"#,
            ),
            (
                r#"{"method":"item/started","params":{"item":{"type":"sleep","id":"1","durationMs":4},"threadId":"t"}}"#,
                r#"{"method":"item/started","params":{"item":{"type":"sleep","id":"1","durationMs":4},"threadId":"t"}}"#,
            ),
            (
                r#"{"method":"item/started","params":{"item":{"type":"brandNew","id":"1","source":"kept"},"threadId":"t"}}"#,
                r#"{"method":"item/started","params":{"item":{"type":"brandNew","id":"1","source":"kept"},"threadId":"t"}}"#,
            ),
            (
                r#"{"method":"turn/diff/updated","params":{"threadId":"t","turnId":"u","diff":"+a"}}"#,
                r#"{"method":"turn/diff/updated","params":{"threadId":"t","turnId":"u"}}"#,
            ),
        ];
        for (full, compact) in cases {
            assert_eq!(codex_payload(full, "frames").unwrap(), compact);
        }
        for same in [
            r#"{"method":"item/agentMessage/delta","params":{"threadId":"t","delta":"x"}}"#,
            r#"{"method":"item/commandExecution/requestApproval","id":3,"params":{"item":{"type":"commandExecution","source":"x"}}}"#,
            r#"{"id":3,"result":{"data":[{"id":"t","path":"kept"}],"readStates":[]}}"#,
            r#""a diagnostic line""#,
            "0",
        ] {
            assert_eq!(codex_payload(same, "frames"), None);
        }
    }

    #[test]
    fn known_codex_rows_come_back_as_positions() {
        let ask = |known: &str, reply: &str| -> serde_json::Value {
            expect_known_reply("rows", &json!({"id": 5, "method": "thread/resume"}), Some(known.into()));
            assert_eq!(codex_payload(reply, "other session"), None);
            let reply = codex_payload(reply, "rows").unwrap();
            assert_eq!(codex_payload(&reply, "rows"), None);
            serde_json::from_str(&reply).unwrap()
        };
        let list = r#"{"id":5,"result":{"data":[{"id":"a","preview":"p","path":"/x"},{"id":"b","preview":"q"}],"nextCursor":"n","readStates":[1]}}"#;
        let first = ask("", list);
        let rows = json!([{"id": "a", "preview": "p"}, {"id": "b", "preview": "q"}]);
        assert_eq!(first["result"], json!({"data": rows, "nextCursor": "n"}));
        let moved = r#"{"id":5,"result":{"data":[{"id":"c","preview":"r"},{"id":"b","preview":"q"},{"id":"a","preview":"p"}],"nextCursor":null}}"#;
        let second = ask(first["tag"].as_str().unwrap(), moved);
        assert_eq!(second["result"], json!({"data": [{"id": "c", "preview": "r"}, 1, 0], "nextCursor": null}));
        assert_ne!(first["tag"], second["tag"]);

        let turns = |last: &str| {
            format!(
                r#"{{"id":5,"result":{{"thread":{{"id":"t","path":"/x","turns":[{{"id":"1","items":[{{"type":"plan","id":"x"}},{{"type":"plan","id":"y"}}],"status":"completed"}},{{"id":"2","items":null}},{{"id":"3","items":[{last}]}}]}},"model":"m"}}}}"#
            )
        };
        let first = ask("", &turns(r#"{"type":"commandExecution","id":"z","source":"agent"}"#));
        assert_eq!(
            first["result"],
            json!({"thread": {"id": "t", "turns": [
                {"id": "1", "items": [{"type": "plan", "id": "x"}, {"type": "plan", "id": "y"}], "status": "completed"},
                {"id": "2", "items": null},
                {"id": "3", "items": [{"type": "commandExecution", "id": "z"}]}
            ]}, "model": "m"})
        );
        let second = ask(first["tag"].as_str().unwrap(), &turns(r#"{"type":"plan","id":"n"},{"type":"commandExecution","id":"z"}"#));
        assert_eq!(second["result"]["thread"]["turns"][0]["items"], json!([0, 1]));
        assert_eq!(second["result"]["thread"]["turns"][2]["items"], json!([{"type": "plan", "id": "n"}, 2]));

        expect_known_reply("rows", &json!({"id": 5}), Some(String::new()));
        assert_eq!(codex_payload(r#"{"id":5,"error":{"message":"no"}}"#, "rows"), None);
        assert_eq!(codex_payload(list, "rows"), None);
    }

    #[test]
    fn tagged_replies_send_changed_rows_only_and_stay_plain_without_the_view() {
        let compact = Some("compact".to_string());
        let list = |rows: Vec<&str>, view: &Option<String>, known: Option<&str>| {
            serde_json::to_value(tagged_rows(rows, view, known.map(str::to_owned)).ok().unwrap()).unwrap()
        };
        assert_eq!(list(vec!["a", "b"], &None, Some("x")), json!(["a", "b"]));

        let first = list(vec!["a", "b", "c"], &compact, Some(""));
        assert_eq!(first["data"], json!(["a", "b", "c"]));
        let tag = first["tag"].as_str().unwrap();
        assert_eq!(list(vec!["a", "b", "c"], &compact, Some(tag)), json!({ "tag": tag }));
        assert_eq!(list(vec!["B", "c", "a"], &compact, Some(tag))["data"], json!(["B", 2, 0]));
        assert_eq!(list(vec!["a", "z"], &compact, Some("unknown"))["data"], json!(["a", "z"]));

        let value = |known: Option<&str>, view: &Option<String>| {
            serde_json::to_string(&tagged_value(json!({"diff": "+a"}), view, known.map(str::to_owned)).ok().unwrap()).unwrap()
        };
        assert_eq!(value(Some("x"), &None), r#"{"diff":"+a"}"#);
        let reply: serde_json::Value = serde_json::from_str(&value(None, &compact)).unwrap();
        assert_eq!(reply["data"], json!({"diff": "+a"}));
        let tag = reply["tag"].as_str().unwrap();
        assert_eq!(value(Some(tag), &compact), format!(r#"{{"tag":"{tag}"}}"#));
    }

    #[test]
    fn run_09_second_client_becomes_read_only_until_it_claims_the_session() {
        let session_id = "run-09-owner-test";
        let owner_status = session_owner_status(session_id, 1);
        assert_eq!(owner_status["owner"], json!(1));
        assert_eq!(owner_status["readOnly"], json!(false));

        let second_client_status = session_owner_status(session_id, 2);
        assert_eq!(second_client_status["owner"], json!(1));
        assert_eq!(second_client_status["readOnly"], json!(true));

        let claimed = claim_session_owner(session_id, 2);
        assert_eq!(claimed["owner"], json!(2));
        assert_eq!(claimed["readOnly"], json!(false));

        let former_owner_status = session_owner_status(session_id, 1);
        assert_eq!(former_owner_status["owner"], json!(2));
        assert_eq!(former_owner_status["readOnly"], json!(true));

        release_session_owner(session_id, 2);
        let after_release = session_owner_status(session_id, 3);
        assert_eq!(after_release["owner"], json!(3));
    }

    #[test]
    fn a_dropped_connection_gives_up_only_its_own_sessions() {
        let state = ServerState::new("host".into(), [5u8; 32], Vec::new());
        let (tx, _rx) = mpsc::channel(OUTBOX_CAPACITY);
        let dropped = ConnectionHandle::new(9_001, tx);
        session_owner_status("drop-owner-a", 9_001);
        session_owner_status("drop-owner-b", 9_002);

        dropped.release_resources(&state);
        assert_eq!(session_owner_status("drop-owner-a", 9_003)["readOnly"], json!(false));
        assert_eq!(session_owner_status("drop-owner-b", 9_003)["owner"], json!(9_002));

        session_owner_status("drop-owner-late", 9_001);
        dropped.record_resource(&state, "agent_transport_open", &json!({}), &json!({ "id": 1, "sessionId": "drop-owner-late" }));
        assert_eq!(session_owner_status("drop-owner-late", 9_003)["owner"], json!(9_003));
        release_connection_owners(9_002);
        release_connection_owners(9_003);
    }

    #[test]
    fn run_10_idle_reaping_force_releases_ownership_regardless_of_the_current_owner() {
        let session_id = "run-10-idle-reap-test";
        let claimed = claim_session_owner(session_id, 7);
        assert_eq!(claimed["owner"], json!(7));

        force_release_session_owner(session_id);

        let after_reap = session_owner_status(session_id, 9);
        assert_eq!(after_reap["owner"], json!(9));
        assert_eq!(after_reap["readOnly"], json!(false));
    }
}
