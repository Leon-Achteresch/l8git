//! Capability-Sync: Skills, Slash-Commands, Subagents, MCP-Server und Hooks
//! zwischen den installierten Agent-CLIs inventarisieren, kopieren, löschen
//! und abgleichen.
//!
//! Jede CLI legt ihre Capabilities an einer anderen Stelle und teilweise in
//! einem anderen Format ab. Dieses Modul beschreibt das Layout pro CLI
//! deklarativ (`CliLayout`) und übersetzt beim Kopieren zwischen den
//! Formaten – Dateien werden kopiert, MCP-Server werden in das Zielformat
//! (JSON, OpenCode-JSON oder Codex-TOML) übersetzt.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::coded;
use crate::error::{required, Label};

const MAX_ITEMS_PER_KIND: usize = 1_000;
const MAX_SCAN_DEPTH: usize = 5;
const MAX_COPY_FILES: usize = 400;
const MAX_COPY_BYTES: u64 = 20 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Layout-Beschreibung der CLIs
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum McpFormat {
    /// `{ "mcpServers": { name: { command, args, env, url, headers } } }`
    JsonServers,
    /// `{ "mcp": { name: { type, command: [..], environment, url, enabled } } }`
    OpenCodeJson,
    /// `[mcp_servers.name]` Blöcke in einer TOML-Datei
    CodexToml,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum HookFormat {
    /// `{ "hooks": { "PreToolUse": [ { matcher, hooks: [..] } ] } }`
    ClaudeSettings,
}

pub(crate) struct CliLayout {
    pub id: &'static str,
    pub label: &'static str,
    pub command: &'static str,
    /// Verzeichnis im Home-Ordner (User-Ebene)
    pub user_rel: &'static str,
    /// Verzeichnis im Repository (Projekt-Ebene)
    pub repo_rel: &'static str,
    /// Verzeichnisname unterhalb von `/etc` (Linux/BSD, globale Ebene)
    pub global_unix: &'static str,
    /// Verzeichnisname unter macOS bzw. Windows (globale Ebene)
    pub global_named: &'static str,
    pub skills_dir: Option<&'static str>,
    pub commands_dir: Option<&'static str>,
    pub agents_dir: Option<&'static str>,
    /// (Format, Pfad ab Home, Pfad ab Repository, Dateiname ab globalem Ordner)
    pub mcp: Option<(McpFormat, &'static str, &'static str, &'static str)>,
    pub hooks: Option<(HookFormat, &'static str, &'static str, &'static str)>,
}

pub(crate) const LAYOUTS: &[CliLayout] = &[
    CliLayout {
        id: "claude",
        label: "Claude Code",
        command: "claude",
        user_rel: ".claude",
        repo_rel: ".claude",
        global_unix: "claude-code",
        global_named: "ClaudeCode",
        skills_dir: Some("skills"),
        commands_dir: Some("commands"),
        agents_dir: Some("agents"),
        mcp: Some((
            McpFormat::JsonServers,
            ".claude.json",
            ".mcp.json",
            "managed-settings.json",
        )),
        hooks: Some((
            HookFormat::ClaudeSettings,
            ".claude/settings.json",
            ".claude/settings.json",
            "managed-settings.json",
        )),
    },
    CliLayout {
        id: "codex",
        label: "Codex",
        command: "codex",
        user_rel: ".codex",
        repo_rel: ".codex",
        global_unix: "codex",
        global_named: "Codex",
        skills_dir: Some("skills"),
        commands_dir: Some("prompts"),
        agents_dir: Some("agents"),
        mcp: Some((
            McpFormat::CodexToml,
            ".codex/config.toml",
            ".codex/config.toml",
            "config.toml",
        )),
        hooks: None,
    },
    CliLayout {
        id: "opencode",
        label: "OpenCode",
        command: "opencode",
        user_rel: ".config/opencode",
        repo_rel: ".opencode",
        global_unix: "opencode",
        global_named: "OpenCode",
        skills_dir: Some("skill"),
        commands_dir: Some("command"),
        agents_dir: Some("agent"),
        mcp: Some((
            McpFormat::OpenCodeJson,
            ".config/opencode/opencode.json",
            "opencode.json",
            "opencode.json",
        )),
        hooks: None,
    },
    CliLayout {
        id: "cursor",
        label: "Cursor CLI",
        command: "cursor-agent",
        user_rel: ".cursor",
        repo_rel: ".cursor",
        global_unix: "cursor",
        global_named: "Cursor",
        skills_dir: Some("skills"),
        commands_dir: Some("commands"),
        agents_dir: Some("rules"),
        mcp: Some((
            McpFormat::JsonServers,
            ".cursor/mcp.json",
            ".cursor/mcp.json",
            "mcp.json",
        )),
        hooks: None,
    },
    CliLayout {
        id: "gemini",
        label: "Gemini CLI",
        command: "gemini",
        user_rel: ".gemini",
        repo_rel: ".gemini",
        global_unix: "gemini",
        global_named: "Gemini",
        skills_dir: None,
        commands_dir: Some("commands"),
        agents_dir: None,
        mcp: Some((
            McpFormat::JsonServers,
            ".gemini/settings.json",
            ".gemini/settings.json",
            "settings.json",
        )),
        hooks: None,
    },
    CliLayout {
        id: "copilot",
        label: "Copilot CLI",
        command: "copilot",
        user_rel: ".copilot",
        repo_rel: ".github",
        global_unix: "copilot",
        global_named: "Copilot",
        skills_dir: None,
        commands_dir: Some("prompts"),
        agents_dir: None,
        mcp: Some((
            McpFormat::JsonServers,
            ".copilot/mcp-config.json",
            ".github/mcp-config.json",
            "mcp-config.json",
        )),
        hooks: None,
    },
];

pub(crate) fn layout(id: &str) -> Option<&'static CliLayout> {
    LAYOUTS.iter().find(|entry| entry.id == id)
}

fn home() -> Option<PathBuf> {
    dirs::home_dir()
}

/// Basisordner für maschinenweite ("globale") Konfiguration.
fn global_base() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        Some(PathBuf::from("/Library/Application Support"))
    }
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("ProgramData").map(PathBuf::from)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Some(PathBuf::from("/etc"))
    }
}

fn global_root(layout: &CliLayout) -> Option<PathBuf> {
    let name = if cfg!(any(target_os = "macos", target_os = "windows")) {
        layout.global_named
    } else {
        layout.global_unix
    };
    global_base().map(|base| base.join(name))
}

/// Wurzelverzeichnis einer CLI auf der gewünschten Ebene.
pub(crate) fn cli_root(layout: &CliLayout, scope: &str, repo: &Path) -> Option<PathBuf> {
    match scope {
        "user" => home().map(|home| home.join(layout.user_rel)),
        "repo" => Some(repo.join(layout.repo_rel)),
        "global" => global_root(layout),
        _ => None,
    }
}

/// Absoluter Pfad einer Konfigurationsdatei je Ebene.
fn config_path(
    layout: &CliLayout,
    scope: &str,
    repo: &Path,
    user_rel: &str,
    repo_rel: &str,
    global_rel: &str,
) -> Option<PathBuf> {
    match scope {
        "user" => home().map(|home| home.join(user_rel)),
        "repo" => Some(repo.join(repo_rel)),
        "global" => global_root(layout).map(|root| root.join(global_rel)),
        _ => None,
    }
}

pub(crate) const SCOPES: [&str; 3] = ["global", "user", "repo"];

/// Prüft, ob in diese Ebene geschrieben werden darf (globale Ordner brauchen
/// oft Administratorrechte).
fn writable_root(root: &Path) -> bool {
    if !root.is_dir() {
        return false;
    }
    let probe = root.join(".l8git-write-probe");
    match fs::write(&probe, b"") {
        Ok(()) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

pub(crate) fn kind_dir(layout: &CliLayout, kind: &str) -> Option<&'static str> {
    match kind {
        "skill" => layout.skills_dir,
        "command" => layout.commands_dir,
        "agent" => layout.agents_dir,
        _ => None,
    }
}

pub(crate) fn supports_kind(layout: &CliLayout, kind: &str) -> bool {
    match kind {
        "skill" | "command" | "agent" => kind_dir(layout, kind).is_some(),
        "mcp" => layout.mcp.is_some(),
        "hook" => layout.hooks.is_some(),
        _ => false,
    }
}

// ---------------------------------------------------------------------------
// Datenmodelle
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityTargetInfo {
    pub cli: String,
    pub label: String,
    pub command: String,
    pub installed: bool,
    pub kinds: Vec<String>,
    /// Eine Zeile pro Ebene: global, user, repo
    pub scopes: Vec<CapabilityScopeInfo>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityScopeInfo {
    pub scope: String,
    pub root: Option<String>,
    pub exists: bool,
    pub writable: bool,
    pub item_count: u32,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityItem {
    pub id: String,
    pub cli: String,
    pub scope: String,
    pub kind: String,
    /// Anzeigename (Skill-Ordner, Command-Name, MCP-Server-Name, Hook-Event)
    pub name: String,
    /// Relativer Pfad innerhalb des Kind-Verzeichnisses bzw. Schlüssel in der Config
    pub rel: String,
    pub description: String,
    pub path: String,
    pub is_directory: bool,
    pub file_count: u32,
    pub size_bytes: u64,
    pub updated_at_ms: u64,
    /// Inhalts-Fingerabdruck für den Abgleich
    pub fingerprint: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityInventory {
    pub targets: Vec<CapabilityTargetInfo>,
    pub items: Vec<CapabilityItem>,
    pub warnings: Vec<String>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityRef {
    pub cli: String,
    pub scope: String,
    pub kind: String,
    pub rel: String,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityTargetRef {
    pub cli: String,
    pub scope: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityOpResult {
    pub kind: String,
    pub name: String,
    pub source: String,
    pub target: String,
    pub status: String,
    pub message: String,
    pub path: Option<String>,
    pub backup: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityPlanEntry {
    pub kind: String,
    pub name: String,
    pub rel: String,
    pub source_cli: String,
    pub source_scope: String,
    pub target_cli: String,
    pub target_scope: String,
    /// `create` | `update` | `same` | `extra` | `unsupported`
    pub action: String,
    pub detail: String,
}

#[derive(Serialize, Clone, Deserialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpSpec {
    pub name: String,
    pub transport: String,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

fn fingerprint(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
    hash
}

fn fingerprint_hex(bytes: &[u8]) -> String {
    format!("{:016x}", fingerprint(bytes))
}

fn epoch_ms(time: SystemTime) -> u64 {
    time.duration_since(SystemTime::UNIX_EPOCH)
        .map(|delta| delta.as_millis() as u64)
        .unwrap_or(0)
}

fn modified_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .map(epoch_ms)
        .unwrap_or(0)
}

fn stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|delta| delta.as_secs())
        .unwrap_or(0);
    format!("{secs}")
}

fn frontmatter_value(contents: &str, key: &str) -> Option<String> {
    let mut lines = contents.lines();
    if lines.next()?.trim() != "---" {
        return None;
    }
    for line in lines {
        let line = line.trim();
        if line == "---" {
            break;
        }
        if let Some(value) = line.strip_prefix(&format!("{key}:")) {
            return Some(value.trim().trim_matches(['\'', '"']).to_string());
        }
    }
    None
}

fn first_paragraph(contents: &str) -> String {
    contents
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with('#') && !line.starts_with("---"))
        .unwrap_or("")
        .chars()
        .take(220)
        .collect()
}

fn markdown_description(contents: &str) -> String {
    frontmatter_value(contents, "description").unwrap_or_else(|| first_paragraph(contents))
}

#[derive(Clone, Copy, PartialEq)]
struct FileStamp {
    modified: SystemTime,
    size: u64,
    inode: (u64, i64, i64),
}

#[derive(Default)]
struct FileDigest {
    size: u64,
    fingerprint: u64,
    modified_ms: u64,
    description: String,
}

type DigestCache = HashMap<PathBuf, (FileStamp, Arc<FileDigest>)>;

const MAX_CACHED_DIGESTS: usize = 16_384;
const SETTLED_AFTER: Duration = Duration::from_secs(2);

fn file_stamp(path: &Path) -> Option<FileStamp> {
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata.modified().ok()?;
    #[cfg(unix)]
    let inode = {
        use std::os::unix::fs::MetadataExt;
        (metadata.ino(), metadata.ctime(), metadata.ctime_nsec())
    };
    #[cfg(not(unix))]
    let inode = (0, 0, 0);
    Some(FileStamp { modified, size: metadata.len(), inode })
}

fn file_digest(path: &Path) -> Option<Arc<FileDigest>> {
    static CACHE: OnceLock<Mutex<DigestCache>> = OnceLock::new();
    let cache = || {
        CACHE
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    };
    let stamp = file_stamp(path);
    let modified_ms = stamp.map_or(0, |stamp| epoch_ms(stamp.modified));
    let stamp = stamp.filter(|stamp| stamp.modified.elapsed().is_ok_and(|age| age > SETTLED_AFTER));
    if let Some((_, digest)) = cache().get(path).filter(|(seen, _)| Some(*seen) == stamp) {
        return Some(digest.clone());
    }
    let bytes = fs::read(path).ok()?;
    let described = path
        .extension()
        .is_some_and(|extension| extension == "md" || extension == "mdc" || extension == "toml");
    let digest = Arc::new(FileDigest {
        size: bytes.len() as u64,
        fingerprint: fingerprint(&bytes),
        modified_ms,
        description: if described {
            markdown_description(std::str::from_utf8(&bytes).unwrap_or_default())
        } else {
            String::new()
        },
    });
    let mut cache = cache();
    match stamp {
        Some(stamp) => {
            if cache.len() >= MAX_CACHED_DIGESTS {
                cache.clear();
            }
            cache.insert(path.to_path_buf(), (stamp, digest.clone()));
        }
        None => {
            cache.remove(path);
        }
    }
    Some(digest)
}

fn file_digest_or_empty(path: &Path) -> Arc<FileDigest> {
    file_digest(path).unwrap_or_else(|| {
        Arc::new(FileDigest {
            fingerprint: fingerprint(&[]),
            modified_ms: modified_ms(path),
            ..FileDigest::default()
        })
    })
}

/// Verhindert, dass `rel` aus dem Zielverzeichnis ausbricht.
pub(crate) fn safe_relative(rel: &str) -> Result<PathBuf, String> {
    let relative = rel.trim_matches(['/', '\\']);
    if relative.trim().is_empty() {
        return Err(coded!(PathMissing));
    }
    let mut out = PathBuf::new();
    for part in relative.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') || part.chars().any(char::is_control) {
            return Err(coded!(CapabilityUnsafePath, path = rel));
        }
        out.push(part);
    }
    if out.as_os_str().is_empty() {
        return Err(coded!(PathMissing));
    }
    Ok(out)
}

fn walk_files(root: &Path, base: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > MAX_SCAN_DEPTH || out.len() >= MAX_COPY_FILES {
        return;
    }
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            walk_files(root, &entry.path(), depth + 1, out);
        } else if kind.is_file() {
            out.push(entry.path());
        }
        if out.len() >= MAX_COPY_FILES {
            return;
        }
    }
}

fn directory_stats(root: &Path, descriptor: &Path) -> (u32, u64, String, Arc<FileDigest>) {
    let mut files = Vec::new();
    walk_files(root, root, 0, &mut files);
    files.sort();
    let mut hash_input = Vec::new();
    let mut size = 0_u64;
    let mut described = None;
    for file in &files {
        if let Ok(rel) = file.strip_prefix(root) {
            hash_input.extend_from_slice(rel.to_string_lossy().as_bytes());
        }
        if let Some(digest) = file_digest(file) {
            size += digest.size;
            hash_input.extend_from_slice(&digest.fingerprint.to_be_bytes());
            if file == descriptor {
                described = Some(digest);
            }
        }
    }
    let described = described.unwrap_or_else(|| file_digest_or_empty(descriptor));
    (files.len() as u32, size, fingerprint_hex(&hash_input), described)
}

fn copy_directory(source: &Path, target: &Path) -> Result<u32, String> {
    let mut files = Vec::new();
    walk_files(source, source, 0, &mut files);
    if files.len() >= MAX_COPY_FILES {
        return Err(coded!(CapabilityTooManyFiles, max = MAX_COPY_FILES));
    }
    let mut total = 0_u64;
    for file in &files {
        total += fs::metadata(file).map(|meta| meta.len()).unwrap_or(0);
    }
    if total > MAX_COPY_BYTES {
        return Err(coded!(CapabilityFolderTooLarge));
    }
    for file in &files {
        let rel = file
            .strip_prefix(source)
            .map_err(|_| coded!(CapabilityUnexpectedCopyPath))?;
        let destination = target.join(rel);
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        fs::copy(file, &destination).map_err(|error| error.to_string())?;
    }
    Ok(files.len() as u32)
}

/// Sichert eine Konfigurationsdatei, bevor sie umgeschrieben wird – die
/// betroffenen Dateien (z. B. `~/.claude.json`) enthalten weit mehr als nur
/// MCP-Server oder Hooks.
fn backup_config(path: &Path) -> Result<Option<String>, String> {
    if !path.is_file() {
        return Ok(None);
    }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("config");
    backup_existing(parent, path, &name)
}

fn backup_root(root: &Path) -> PathBuf {
    root.join(".l8git-backups")
}

pub(crate) fn backup_existing(root: &Path, target: &Path, name: &str) -> Result<Option<String>, String> {
    if !target.exists() {
        return Ok(None);
    }
    let directory = backup_root(root).join(format!("{name}-{}", stamp()));
    if let Some(parent) = directory.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    if target.is_dir() {
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        copy_directory(target, &directory)?;
    } else {
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let file_name = target
            .file_name()
            .map(|name| name.to_os_string())
            .unwrap_or_else(|| std::ffi::OsString::from("backup"));
        fs::copy(target, directory.join(file_name)).map_err(|error| error.to_string())?;
    }
    Ok(Some(directory.to_string_lossy().into_owned()))
}

// ---------------------------------------------------------------------------
// MCP: lesen und schreiben je Zielformat
// ---------------------------------------------------------------------------

pub(crate) fn read_json_file(path: &Path) -> Result<Value, String> {
    if !path.exists() {
        return Ok(Value::Object(Map::new()));
    }
    let contents = fs::read_to_string(path).map_err(|error| error.to_string())?;
    if contents.trim().is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    serde_json::from_str(&contents)
        .map_err(|error| coded!(CapabilityJsonInvalid, path = path.display(), error = error))
}

/// Schreibt `contents` über eine temporäre Datei im selben Verzeichnis und
/// benennt sie dann um – ein Absturz oder ein gleichzeitiger Zugriff sieht so
/// entweder die alte oder die neue Datei, nie einen halb geschriebenen Rest.
/// Gespiegelt aus `claude.rs::atomic_write`, dort bewusst nicht angefasst.
pub(crate) fn atomic_write(target: &Path, contents: &[u8]) -> Result<(), String> {
    let directory = target
        .parent()
        .ok_or_else(|| coded!(TargetPathInvalid))?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(
        ".{}.{}-{}.tmp",
        target.file_name().and_then(|name| name.to_str()).unwrap_or("l8git"),
        std::process::id(),
        nanos
    );
    let tmp_path = directory.join(tmp_name);
    fs::write(&tmp_path, contents).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    if let Ok(metadata) = fs::metadata(target) {
        let _ = fs::set_permissions(&tmp_path, metadata.permissions());
    }
    let result = fs::rename(&tmp_path, target).map_err(|error| error.to_string());
    if result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    result
}

pub(crate) fn write_json_file(path: &Path, value: &Value) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(value).map_err(|error| error.to_string())?;
    atomic_write(path, format!("{serialized}\n").as_bytes())
}

pub fn read_context_file(path: &str) -> Result<String, String> {
    fs::read_to_string(PathBuf::from(path)).map_err(|error| error.to_string())
}

pub fn write_context_file_atomic(path: &str, contents: &str) -> Result<(), String> {
    atomic_write(&PathBuf::from(path), contents.as_bytes())
}

fn string_map(value: Option<&Value>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Some(Value::Object(object)) = value {
        for (key, entry) in object {
            if let Some(text) = entry.as_str() {
                out.insert(key.clone(), text.to_string());
            }
        }
    }
    out
}

fn string_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

fn spec_from_json_servers(name: &str, config: &Value) -> McpSpec {
    let url = config
        .get("url")
        .or_else(|| config.get("serverUrl"))
        .and_then(Value::as_str)
        .map(str::to_string);
    McpSpec {
        name: name.to_string(),
        transport: if url.is_some() { "http".into() } else { "stdio".into() },
        command: config.get("command").and_then(Value::as_str).map(str::to_string),
        args: string_list(config.get("args")),
        env: string_map(config.get("env")),
        url,
        headers: string_map(config.get("headers")),
        enabled: config
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true),
    }
}

fn json_servers_from_spec(spec: &McpSpec) -> Value {
    let mut object = Map::new();
    if spec.transport == "http" {
        object.insert("type".into(), Value::String("http".into()));
        object.insert(
            "url".into(),
            Value::String(spec.url.clone().unwrap_or_default()),
        );
        if !spec.headers.is_empty() {
            object.insert(
                "headers".into(),
                Value::Object(
                    spec.headers
                        .iter()
                        .map(|(key, value)| (key.clone(), Value::String(value.clone())))
                        .collect(),
                ),
            );
        }
    } else {
        object.insert("type".into(), Value::String("stdio".into()));
        object.insert(
            "command".into(),
            Value::String(spec.command.clone().unwrap_or_default()),
        );
        if !spec.args.is_empty() {
            object.insert(
                "args".into(),
                Value::Array(spec.args.iter().map(|arg| Value::String(arg.clone())).collect()),
            );
        }
        if !spec.env.is_empty() {
            object.insert(
                "env".into(),
                Value::Object(
                    spec.env
                        .iter()
                        .map(|(key, value)| (key.clone(), Value::String(value.clone())))
                        .collect(),
                ),
            );
        }
    }
    if !spec.enabled {
        object.insert("enabled".into(), Value::Bool(false));
    }
    Value::Object(object)
}

fn spec_from_opencode(name: &str, config: &Value) -> McpSpec {
    let remote = config.get("type").and_then(Value::as_str) == Some("remote");
    let command_parts = string_list(config.get("command"));
    McpSpec {
        name: name.to_string(),
        transport: if remote { "http".into() } else { "stdio".into() },
        command: command_parts.first().cloned(),
        args: command_parts.into_iter().skip(1).collect(),
        env: string_map(config.get("environment")),
        url: config.get("url").and_then(Value::as_str).map(str::to_string),
        headers: string_map(config.get("headers")),
        enabled: config.get("enabled").and_then(Value::as_bool).unwrap_or(true),
    }
}

fn opencode_from_spec(spec: &McpSpec) -> Value {
    let mut object = Map::new();
    if spec.transport == "http" {
        object.insert("type".into(), Value::String("remote".into()));
        object.insert(
            "url".into(),
            Value::String(spec.url.clone().unwrap_or_default()),
        );
        if !spec.headers.is_empty() {
            object.insert(
                "headers".into(),
                Value::Object(
                    spec.headers
                        .iter()
                        .map(|(key, value)| (key.clone(), Value::String(value.clone())))
                        .collect(),
                ),
            );
        }
    } else {
        object.insert("type".into(), Value::String("local".into()));
        let mut parts = vec![Value::String(spec.command.clone().unwrap_or_default())];
        parts.extend(spec.args.iter().map(|arg| Value::String(arg.clone())));
        object.insert("command".into(), Value::Array(parts));
        if !spec.env.is_empty() {
            object.insert(
                "environment".into(),
                Value::Object(
                    spec.env
                        .iter()
                        .map(|(key, value)| (key.clone(), Value::String(value.clone())))
                        .collect(),
                ),
            );
        }
    }
    object.insert("enabled".into(), Value::Bool(spec.enabled));
    Value::Object(object)
}

// --- Minimaler TOML-Support für Codex ---------------------------------------

fn toml_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn toml_unescape(value: &str) -> String {
    value.replace("\\\"", "\"").replace("\\\\", "\\")
}

fn toml_string(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        return Some(toml_unescape(&trimmed[1..trimmed.len() - 1]));
    }
    if trimmed.len() >= 2 && trimmed.starts_with('\'') && trimmed.ends_with('\'') {
        return Some(trimmed[1..trimmed.len() - 1].to_string());
    }
    None
}

fn toml_string_array(value: &str) -> Vec<String> {
    let trimmed = value.trim();
    if !trimmed.starts_with('[') || !trimmed.ends_with(']') {
        return Vec::new();
    }
    split_top_level(&trimmed[1..trimmed.len() - 1])
        .iter()
        .filter_map(|part| toml_string(part))
        .collect()
}

fn toml_inline_table(value: &str) -> BTreeMap<String, String> {
    let trimmed = value.trim();
    let mut out = BTreeMap::new();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return out;
    }
    for part in split_top_level(&trimmed[1..trimmed.len() - 1]) {
        if let Some((key, raw)) = part.split_once('=') {
            if let Some(text) = toml_string(raw) {
                out.insert(key.trim().trim_matches('"').to_string(), text);
            }
        }
    }
    out
}

/// Trennt an Kommas auf oberster Ebene (Strings und Klammern werden beachtet).
fn split_top_level(input: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut depth = 0_i32;
    let mut in_string = false;
    let mut escaped = false;
    for character in input.chars() {
        if in_string {
            current.push(character);
            if escaped {
                escaped = false;
            } else if character == '\\' {
                escaped = true;
            } else if character == '"' {
                in_string = false;
            }
            continue;
        }
        match character {
            '"' => {
                in_string = true;
                current.push(character);
            }
            '[' | '{' => {
                depth += 1;
                current.push(character);
            }
            ']' | '}' => {
                depth -= 1;
                current.push(character);
            }
            ',' if depth == 0 => {
                parts.push(current.trim().to_string());
                current.clear();
            }
            _ => current.push(character),
        }
    }
    if !current.trim().is_empty() {
        parts.push(current.trim().to_string());
    }
    parts
}

fn toml_section_name(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if !trimmed.starts_with('[') || !trimmed.ends_with(']') || trimmed.starts_with("[[") {
        return None;
    }
    Some(trimmed[1..trimmed.len() - 1].trim().to_string())
}

fn codex_server_name(section: &str) -> Option<String> {
    let rest = section.strip_prefix("mcp_servers.")?;
    let name = rest.trim().trim_matches('"');
    if name.is_empty() || name.contains('.') {
        return None;
    }
    Some(name.to_string())
}

fn read_codex_mcp(path: &Path) -> Vec<McpSpec> {
    let Ok(contents) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut specs = Vec::new();
    let mut current: Option<McpSpec> = None;
    for line in contents.lines() {
        if let Some(section) = toml_section_name(line) {
            if let Some(spec) = current.take() {
                specs.push(spec);
            }
            if let Some(name) = codex_server_name(&section) {
                current = Some(McpSpec {
                    name,
                    transport: "stdio".into(),
                    enabled: true,
                    ..McpSpec::default()
                });
            }
            continue;
        }
        let Some(spec) = current.as_mut() else {
            continue;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((key, raw)) = trimmed.split_once('=') else {
            continue;
        };
        match key.trim() {
            "command" => spec.command = toml_string(raw),
            "args" => spec.args = toml_string_array(raw),
            "env" => spec.env = toml_inline_table(raw),
            "url" => {
                spec.url = toml_string(raw);
                spec.transport = "http".into();
            }
            "http_headers" => spec.headers = toml_inline_table(raw),
            "enabled" => spec.enabled = raw.trim() != "false",
            _ => {}
        }
    }
    if let Some(spec) = current.take() {
        specs.push(spec);
    }
    specs
}

fn codex_block(spec: &McpSpec) -> String {
    let mut lines = vec![format!("[mcp_servers.{}]", spec.name)];
    if spec.transport == "http" {
        lines.push(format!(
            "url = \"{}\"",
            toml_escape(spec.url.as_deref().unwrap_or(""))
        ));
        if !spec.headers.is_empty() {
            let inline = spec
                .headers
                .iter()
                .map(|(key, value)| format!("{key} = \"{}\"", toml_escape(value)))
                .collect::<Vec<_>>()
                .join(", ");
            lines.push(format!("http_headers = {{ {inline} }}"));
        }
    } else {
        lines.push(format!(
            "command = \"{}\"",
            toml_escape(spec.command.as_deref().unwrap_or(""))
        ));
        if !spec.args.is_empty() {
            let inline = spec
                .args
                .iter()
                .map(|arg| format!("\"{}\"", toml_escape(arg)))
                .collect::<Vec<_>>()
                .join(", ");
            lines.push(format!("args = [{inline}]"));
        }
        if !spec.env.is_empty() {
            let inline = spec
                .env
                .iter()
                .map(|(key, value)| format!("{key} = \"{}\"", toml_escape(value)))
                .collect::<Vec<_>>()
                .join(", ");
            lines.push(format!("env = {{ {inline} }}"));
        }
    }
    if !spec.enabled {
        lines.push("enabled = false".into());
    }
    lines.join("\n")
}

/// Ersetzt oder entfernt einen `[mcp_servers.NAME]`-Block.
fn rewrite_codex_mcp(path: &Path, name: &str, block: Option<&str>) -> Result<(), String> {
    let contents = if path.exists() {
        fs::read_to_string(path).map_err(|error| error.to_string())?
    } else {
        String::new()
    };
    let mut output: Vec<String> = Vec::new();
    let mut skipping = false;
    let mut replaced = false;
    for line in contents.lines() {
        if let Some(section) = toml_section_name(line) {
            let matches = codex_server_name(&section).as_deref() == Some(name);
            if matches {
                skipping = true;
                if let Some(block) = block {
                    output.push(block.to_string());
                    replaced = true;
                }
                continue;
            }
            skipping = false;
        }
        if !skipping {
            output.push(line.to_string());
        }
    }
    if !replaced {
        if let Some(block) = block {
            while output.last().map(|line| line.trim().is_empty()).unwrap_or(false) {
                output.pop();
            }
            if !output.is_empty() {
                output.push(String::new());
            }
            output.push(block.to_string());
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let mut body = output.join("\n");
    if !body.ends_with('\n') {
        body.push('\n');
    }
    fs::write(path, body).map_err(|error| error.to_string())
}

fn read_mcp_specs(layout: &CliLayout, scope: &str, repo: &Path) -> Vec<(McpSpec, PathBuf)> {
    let Some((format, user_rel, repo_rel, global_rel)) = layout.mcp else {
        return Vec::new();
    };
    let Some(path) = config_path(layout, scope, repo, user_rel, repo_rel, global_rel) else {
        return Vec::new();
    };
    if !path.exists() {
        return Vec::new();
    }
    let specs = match format {
        McpFormat::CodexToml => read_codex_mcp(&path),
        McpFormat::JsonServers | McpFormat::OpenCodeJson => {
            let key = if format == McpFormat::OpenCodeJson { "mcp" } else { "mcpServers" };
            let Ok(root) = read_json_file(&path) else {
                return Vec::new();
            };
            match root.get(key) {
                Some(Value::Object(servers)) => servers
                    .iter()
                    .map(|(name, config)| {
                        if format == McpFormat::OpenCodeJson {
                            spec_from_opencode(name, config)
                        } else {
                            spec_from_json_servers(name, config)
                        }
                    })
                    .collect(),
                _ => Vec::new(),
            }
        }
    };
    specs.into_iter().map(|spec| (spec, path.clone())).collect()
}

/// Prüft Transport, URL/Command und Secret-Verweise, bevor irgendetwas
/// geschrieben wird. `secret:<key>`-Verweise werden hier nur auf Form
/// geprüft – aufgelöst werden sie erst beim Spawn (`claude.rs`).
pub(crate) fn validate_mcp_spec(spec: &McpSpec) -> Result<(), String> {
    if spec.name.trim().is_empty() {
        return Err(required(Label::McpName));
    }
    if !spec
        .name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(coded!(CapabilityMcpNameInvalidChars));
    }
    match spec.transport.as_str() {
        "http" => {
            let url = spec.url.as_deref().unwrap_or("").trim();
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                return Err(coded!(CapabilityMcpHttpUrlRequired));
            }
        }
        "stdio" => {
            if spec.command.as_deref().unwrap_or("").trim().is_empty() {
                return Err(coded!(CapabilityMcpCommandRequired));
            }
            if spec.args.iter().any(|arg| arg.is_empty()) {
                return Err(coded!(CapabilityMcpArgEmpty));
            }
        }
        other => return Err(coded!(CapabilityMcpUnknownTransport, transport = other)),
    }
    for (key, value) in &spec.env {
        if let Some(reference) = value.strip_prefix("secret:") {
            if reference.trim().is_empty() {
                return Err(coded!(CapabilityMcpSecretEmpty, key = key));
            }
        }
    }
    Ok(())
}

pub(crate) fn write_mcp_spec(
    layout: &CliLayout,
    scope: &str,
    repo: &Path,
    spec: &McpSpec,
) -> Result<PathBuf, String> {
    validate_mcp_spec(spec)?;
    let (format, user_rel, repo_rel, global_rel) = layout
        .mcp
        .ok_or_else(|| coded!(CapabilityMcpUnsupported, cli = layout.label))?;
    let path = config_path(layout, scope, repo, user_rel, repo_rel, global_rel)
        .ok_or_else(|| coded!(CapabilityMcpNoTargetPath))?;
    backup_config(&path)?;
    match format {
        McpFormat::CodexToml => {
            rewrite_codex_mcp(&path, &spec.name, Some(&codex_block(spec)))?;
        }
        McpFormat::JsonServers | McpFormat::OpenCodeJson => {
            let key = if format == McpFormat::OpenCodeJson { "mcp" } else { "mcpServers" };
            let mut root = read_json_file(&path)?;
            if !root.is_object() {
                root = Value::Object(Map::new());
            }
            let object = root.as_object_mut().expect("object");
            let servers = object
                .entry(key.to_string())
                .or_insert_with(|| Value::Object(Map::new()));
            if !servers.is_object() {
                *servers = Value::Object(Map::new());
            }
            let entry = if format == McpFormat::OpenCodeJson {
                opencode_from_spec(spec)
            } else {
                json_servers_from_spec(spec)
            };
            servers
                .as_object_mut()
                .expect("object")
                .insert(spec.name.clone(), entry);
            write_json_file(&path, &root)?;
        }
    }
    Ok(path)
}

fn delete_mcp_spec(
    layout: &CliLayout,
    scope: &str,
    repo: &Path,
    name: &str,
) -> Result<PathBuf, String> {
    let (format, user_rel, repo_rel, global_rel) = layout
        .mcp
        .ok_or_else(|| coded!(CapabilityMcpUnsupported, cli = layout.label))?;
    let path = config_path(layout, scope, repo, user_rel, repo_rel, global_rel)
        .ok_or_else(|| coded!(CapabilityMcpNoTargetPath))?;
    backup_config(&path)?;
    match format {
        McpFormat::CodexToml => rewrite_codex_mcp(&path, name, None)?,
        McpFormat::JsonServers | McpFormat::OpenCodeJson => {
            let key = if format == McpFormat::OpenCodeJson { "mcp" } else { "mcpServers" };
            let mut root = read_json_file(&path)?;
            if let Some(servers) = root.get_mut(key).and_then(Value::as_object_mut) {
                servers.remove(name);
            }
            write_json_file(&path, &root)?;
        }
    }
    Ok(path)
}

pub(crate) fn write_skill_or_command_file(
    directory: &Path,
    file_name: &str,
    contents: &str,
) -> Result<PathBuf, String> {
    if file_name.is_empty()
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name == "."
        || file_name == ".."
    {
        return Err(coded!(FileNameInvalid));
    }
    let path = directory.join(file_name);
    atomic_write(&path, contents.as_bytes())?;
    Ok(path)
}

// ---------------------------------------------------------------------------
// Hooks (Claude-Settings-Format)
// ---------------------------------------------------------------------------

struct HookEntry {
    event: String,
    index: usize,
    description: String,
    group: Value,
}

fn hooks_path(layout: &CliLayout, scope: &str, repo: &Path) -> Option<PathBuf> {
    let (_, user_rel, repo_rel, global_rel) = layout.hooks?;
    config_path(layout, scope, repo, user_rel, repo_rel, global_rel)
}

fn hook_description(group: &Value) -> String {
    let matcher = group.get("matcher").and_then(Value::as_str).unwrap_or("*");
    let commands = group
        .get("hooks")
        .and_then(Value::as_array)
        .map(|handlers| {
            handlers
                .iter()
                .filter_map(|handler| handler.get("command").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join(" · ")
        })
        .unwrap_or_default();
    if commands.is_empty() {
        matcher.to_string()
    } else {
        format!("{matcher} → {commands}")
    }
}

fn read_hooks(layout: &CliLayout, scope: &str, repo: &Path) -> Vec<(HookEntry, PathBuf)> {
    let Some(path) = hooks_path(layout, scope, repo) else {
        return Vec::new();
    };
    let Ok(root) = read_json_file(&path) else {
        return Vec::new();
    };
    let Some(hooks) = root.get("hooks").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (event, groups) in hooks {
        let Some(groups) = groups.as_array() else {
            continue;
        };
        for (index, group) in groups.iter().enumerate() {
            out.push((
                HookEntry {
                    event: event.clone(),
                    index,
                    description: hook_description(group),
                    group: group.clone(),
                },
                path.clone(),
            ));
        }
    }
    out
}

pub(crate) fn merge_hook(
    layout: &CliLayout,
    scope: &str,
    repo: &Path,
    event: &str,
    group: &Value,
) -> Result<PathBuf, String> {
    let path = hooks_path(layout, scope, repo)
        .ok_or_else(|| coded!(CapabilityHooksUnsupported, cli = layout.label))?;
    backup_config(&path)?;
    let mut root = read_json_file(&path)?;
    if !root.is_object() {
        root = Value::Object(Map::new());
    }
    let object = root.as_object_mut().expect("object");
    let hooks = object
        .entry("hooks".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !hooks.is_object() {
        *hooks = Value::Object(Map::new());
    }
    let events = hooks.as_object_mut().expect("object");
    let list = events
        .entry(event.to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !list.is_array() {
        *list = Value::Array(Vec::new());
    }
    let array = list.as_array_mut().expect("array");
    if !array.iter().any(|existing| existing == group) {
        array.push(group.clone());
    }
    write_json_file(&path, &root)?;
    Ok(path)
}

fn delete_hook(
    layout: &CliLayout,
    scope: &str,
    repo: &Path,
    event: &str,
    index: usize,
) -> Result<PathBuf, String> {
    let path = hooks_path(layout, scope, repo)
        .ok_or_else(|| coded!(CapabilityHooksUnsupported, cli = layout.label))?;
    backup_config(&path)?;
    let mut root = read_json_file(&path)?;
    let removed = root
        .get_mut("hooks")
        .and_then(Value::as_object_mut)
        .and_then(|events| events.get_mut(event))
        .and_then(Value::as_array_mut)
        .map(|array| {
            if index < array.len() {
                array.remove(index);
                true
            } else {
                false
            }
        })
        .unwrap_or(false);
    if !removed {
        return Err(coded!(HookNotFound));
    }
    write_json_file(&path, &root)?;
    Ok(path)
}

// ---------------------------------------------------------------------------
// Inventar
// ---------------------------------------------------------------------------

fn skill_items(root: &Path, layout: &CliLayout, scope: &str, out: &mut Vec<CapabilityItem>) {
    fn collect(base: &Path, prefix: &str, depth: usize, found: &mut Vec<(String, PathBuf, bool)>) {
        if depth > 2 || found.len() >= MAX_ITEMS_PER_KIND {
            return;
        }
        let Ok(entries) = fs::read_dir(base) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                if path.join("SKILL.md").is_file() {
                    found.push((format!("{prefix}{name}"), path, true));
                } else {
                    collect(&path, &format!("{prefix}{name}/"), depth + 1, found);
                }
            } else if name.ends_with(".md") && name != "README.md" {
                found.push((format!("{prefix}{name}"), path, false));
            }
        }
    }

    let mut found = Vec::new();
    collect(root, "", 0, &mut found);
    for (rel, path, is_directory) in found {
        let (file_count, size_bytes, fingerprint, descriptor) = if is_directory {
            directory_stats(&path, &path.join("SKILL.md"))
        } else {
            let digest = file_digest_or_empty(&path);
            (1, digest.size, format!("{:016x}", digest.fingerprint), digest)
        };
        out.push(CapabilityItem {
            id: format!("{}:{}:skill:{}", layout.id, scope, rel),
            cli: layout.id.into(),
            scope: scope.into(),
            kind: "skill".into(),
            name: rel.trim_end_matches(".md").to_string(),
            rel: rel.clone(),
            description: descriptor.description.clone(),
            path: path.to_string_lossy().into_owned(),
            is_directory,
            file_count,
            size_bytes,
            updated_at_ms: descriptor.modified_ms,
            fingerprint,
        });
    }
}

fn markdown_items(
    root: &Path,
    layout: &CliLayout,
    scope: &str,
    kind: &str,
    out: &mut Vec<CapabilityItem>,
) {
    let mut files = Vec::new();
    walk_files(root, root, 0, &mut files);
    files.sort();
    for path in files.into_iter().take(MAX_ITEMS_PER_KIND) {
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.starts_with('.') || !(name.ends_with(".md") || name.ends_with(".mdc") || name.ends_with(".toml")) {
            continue;
        }
        let Ok(rel_path) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel_path.to_string_lossy().replace('\\', "/");
        let digest = file_digest_or_empty(&path);
        out.push(CapabilityItem {
            id: format!("{}:{}:{kind}:{rel}", layout.id, scope),
            cli: layout.id.into(),
            scope: scope.into(),
            kind: kind.into(),
            name: display_name(&rel),
            rel,
            description: digest.description.clone(),
            path: path.to_string_lossy().into_owned(),
            is_directory: false,
            file_count: 1,
            size_bytes: digest.size,
            updated_at_ms: digest.modified_ms,
            fingerprint: format!("{:016x}", digest.fingerprint),
        });
    }
}

fn display_name(rel: &str) -> String {
    let without_extension = rel
        .strip_suffix(".prompt.md")
        .or_else(|| rel.strip_suffix(".md"))
        .or_else(|| rel.strip_suffix(".mdc"))
        .or_else(|| rel.strip_suffix(".toml"))
        .unwrap_or(rel);
    without_extension.replace('/', ":")
}

/// Vergleichsschlüssel, der Dateinamens-Konventionen der CLIs ausblendet.
fn match_key(kind: &str, rel: &str) -> String {
    match kind {
        "skill" => rel.trim_end_matches(".md").trim_end_matches('/').to_lowercase(),
        "command" | "agent" => display_name(rel).to_lowercase(),
        _ => rel.to_lowercase(),
    }
}

fn inventory_for(
    repo: &Path,
    layout: &CliLayout,
    scope: &str,
    wanted: impl Fn(&str) -> bool,
    out: &mut Vec<CapabilityItem>,
) {
    let Some(root) = cli_root(layout, scope, repo) else {
        return;
    };
    for kind in ["skill", "command", "agent"].into_iter().filter(|kind| wanted(kind)) {
        let Some(directory) = kind_dir(layout, kind) else {
            continue;
        };
        let full = root.join(directory);
        if !full.is_dir() {
            continue;
        }
        if kind == "skill" {
            skill_items(&full, layout, scope, out);
        } else {
            markdown_items(&full, layout, scope, kind, out);
        }
    }
    let specs = if wanted("mcp") { read_mcp_specs(layout, scope, repo) } else { Vec::new() };
    for (spec, path) in specs {
        let serialized = serde_json::to_vec(&spec).unwrap_or_default();
        let description = if spec.transport == "http" {
            spec.url.clone().unwrap_or_default()
        } else {
            let mut parts = vec![spec.command.clone().unwrap_or_default()];
            parts.extend(spec.args.clone());
            parts.join(" ")
        };
        out.push(CapabilityItem {
            id: format!("{}:{}:mcp:{}", layout.id, scope, spec.name),
            cli: layout.id.into(),
            scope: scope.into(),
            kind: "mcp".into(),
            name: spec.name.clone(),
            rel: spec.name.clone(),
            description,
            path: path.to_string_lossy().into_owned(),
            is_directory: false,
            file_count: 1,
            size_bytes: 0,
            updated_at_ms: modified_ms(&path),
            fingerprint: fingerprint_hex(&serialized),
        });
    }
    let hooks = if wanted("hook") { read_hooks(layout, scope, repo) } else { Vec::new() };
    for (hook, path) in hooks {
        let rel = format!("{}#{}", hook.event, hook.index);
        let serialized = serde_json::to_vec(&hook.group).unwrap_or_default();
        out.push(CapabilityItem {
            id: format!("{}:{}:hook:{rel}", layout.id, scope),
            cli: layout.id.into(),
            scope: scope.into(),
            kind: "hook".into(),
            name: hook.event.clone(),
            rel,
            description: hook.description,
            path: path.to_string_lossy().into_owned(),
            is_directory: false,
            file_count: 1,
            size_bytes: 0,
            updated_at_ms: modified_ms(&path),
            fingerprint: fingerprint_hex(&serialized),
        });
    }
}

fn cli_installed(command: &str) -> bool {
    crate::shell::cli_in_path(command)
}

fn build_inventory(repo: &Path) -> CapabilityInventory {
    let mut items = Vec::new();
    let mut targets = Vec::new();
    let mut warnings = Vec::new();
    if !repo.is_dir() {
        warnings.push("Repository-Pfad existiert nicht.".into());
    }
    for layout in LAYOUTS {
        let mut scopes = Vec::new();
        for scope in SCOPES {
            let before = items.len();
            inventory_for(repo, layout, scope, |_| true, &mut items);
            let root = cli_root(layout, scope, repo);
            let exists = root.as_ref().map(|path| path.is_dir()).unwrap_or(false);
            scopes.push(CapabilityScopeInfo {
                scope: scope.into(),
                root: root.as_ref().map(|path| path.to_string_lossy().into_owned()),
                exists,
                writable: match (&root, exists) {
                    (Some(path), true) => writable_root(path),
                    // Nicht vorhandene Ordner unter Home/Repo legen wir bei Bedarf an.
                    (Some(_), false) => scope != "global",
                    _ => false,
                },
                item_count: (items.len() - before) as u32,
            });
        }
        targets.push(CapabilityTargetInfo {
            cli: layout.id.into(),
            label: layout.label.into(),
            command: layout.command.into(),
            installed: cli_installed(layout.command),
            kinds: ["skill", "command", "agent", "mcp", "hook"]
                .into_iter()
                .filter(|kind| supports_kind(layout, kind))
                .map(str::to_string)
                .collect(),
            scopes,
        });
    }
    items.sort_by_cached_key(|item| (item.kind.clone(), item.name.to_lowercase(), item.cli.clone()));
    CapabilityInventory { targets, items, warnings }
}

// ---------------------------------------------------------------------------
// Kopieren, Löschen, Abgleichen
// ---------------------------------------------------------------------------

/// Passt den Dateinamen an die Konvention der Ziel-CLI an.
pub(crate) fn normalized_rel(target: &CliLayout, kind: &str, rel: &str) -> String {
    if kind == "skill" {
        return rel.to_string();
    }
    let base = rel
        .strip_suffix(".prompt.md")
        .or_else(|| rel.strip_suffix(".md"))
        .or_else(|| rel.strip_suffix(".mdc"))
        .unwrap_or(rel);
    match (target.id, kind) {
        ("cursor", "agent") => format!("{base}.mdc"),
        ("copilot", "command") => format!("{base}.prompt.md"),
        _ if rel.ends_with(".toml") => rel.to_string(),
        _ => format!("{base}.md"),
    }
}

fn permission_hint(error: &std::io::Error, scope: &str) -> String {
    if error.kind() == std::io::ErrorKind::PermissionDenied && scope == "global" {
        coded!(CapabilityGlobalWriteDenied)
    } else {
        error.to_string()
    }
}

pub(crate) fn result(
    kind: &str,
    name: &str,
    source: &str,
    target: &str,
    status: &str,
    message: impl Into<String>,
    path: Option<String>,
    backup: Option<String>,
) -> CapabilityOpResult {
    CapabilityOpResult {
        kind: kind.into(),
        name: name.into(),
        source: source.into(),
        target: target.into(),
        status: status.into(),
        message: message.into(),
        path,
        backup,
    }
}

pub(crate) fn label_of(cli: &str, scope: &str) -> String {
    let label = layout(cli).map(|entry| entry.label).unwrap_or(cli);
    let scope_label = match scope {
        "global" => "global",
        "user" => "User",
        _ => "Projekt",
    };
    format!("{label} ({scope_label})")
}

fn copy_one(
    repo: &Path,
    item: &CapabilityRef,
    target: &CapabilityTargetRef,
    overwrite: bool,
) -> CapabilityOpResult {
    let source_label = label_of(&item.cli, &item.scope);
    let target_label = label_of(&target.cli, &target.scope);
    let name = display_name(&item.rel);
    let fail = |message: String| {
        result(&item.kind, &name, &source_label, &target_label, "error", message, None, None)
    };

    let (Some(source_layout), Some(target_layout)) = (layout(&item.cli), layout(&target.cli)) else {
        let unknown = if layout(&item.cli).is_none() { &item.cli } else { &target.cli };
        return fail(coded!(AgentUnknownProvider, provider = unknown));
    };
    if item.cli == target.cli && item.scope == target.scope {
        return result(
            &item.kind,
            &name,
            &source_label,
            &target_label,
            "skipped",
            "Quelle und Ziel sind identisch.",
            None,
            None,
        );
    }
    if !supports_kind(target_layout, &item.kind) {
        return result(
            &item.kind,
            &name,
            &source_label,
            &target_label,
            "unsupported",
            coded!(CapabilityKindUnsupportedBy, cli = target_layout.label),
            None,
            None,
        );
    }

    match item.kind.as_str() {
        "skill" | "command" | "agent" => {
            let (Some(source_dir), Some(target_dir)) = (
                kind_dir(source_layout, &item.kind),
                kind_dir(target_layout, &item.kind),
            ) else {
                return fail(coded!(CapabilityKindUnsupported));
            };
            let Some(source_root) = cli_root(source_layout, &item.scope, repo) else {
                return fail(coded!(CapabilitySourceDirMissing));
            };
            let Some(target_root) = cli_root(target_layout, &target.scope, repo) else {
                return fail(coded!(CapabilityTargetDirMissing));
            };
            let relative = match safe_relative(&item.rel) {
                Ok(value) => value,
                Err(error) => return fail(error),
            };
            let source_path = source_root.join(source_dir).join(&relative);
            if !source_path.exists() {
                return fail(coded!(CapabilitySourceGone));
            }
            let target_rel = match safe_relative(&normalized_rel(target_layout, &item.kind, &item.rel)) {
                Ok(value) => value,
                Err(error) => return fail(error),
            };
            let target_path = target_root.join(target_dir).join(&target_rel);
            if target_path.exists() && !overwrite {
                return result(
                    &item.kind,
                    &name,
                    &source_label,
                    &target_label,
                    "skipped",
                    "Existiert bereits – Überschreiben ist nicht aktiviert.",
                    Some(target_path.to_string_lossy().into_owned()),
                    None,
                );
            }
            let backup = match backup_existing(&target_root, &target_path, &name.replace([':', '/'], "-")) {
                Ok(value) => value,
                Err(error) => return fail(error),
            };
            if let Some(parent) = target_path.parent() {
                if let Err(error) = fs::create_dir_all(parent) {
                    return fail(permission_hint(&error, &target.scope));
                }
            }
            let outcome = if source_path.is_dir() {
                if target_path.exists() {
                    let _ = fs::remove_dir_all(&target_path);
                }
                fs::create_dir_all(&target_path)
                    .map_err(|error| error.to_string())
                    .and_then(|()| copy_directory(&source_path, &target_path).map(|_| ()))
            } else {
                fs::copy(&source_path, &target_path).map(|_| ()).map_err(|error| error.to_string())
            };
            match outcome {
                Ok(()) => result(
                    &item.kind,
                    &name,
                    &source_label,
                    &target_label,
                    "copied",
                    "Kopiert.",
                    Some(target_path.to_string_lossy().into_owned()),
                    backup,
                ),
                Err(error) => fail(error),
            }
        }
        "mcp" => {
            let Some((spec, _)) = read_mcp_specs(source_layout, &item.scope, repo)
                .into_iter()
                .find(|(spec, _)| spec.name == item.rel)
            else {
                return fail(coded!(CapabilityMcpNotFound));
            };
            let existing = read_mcp_specs(target_layout, &target.scope, repo)
                .into_iter()
                .any(|(candidate, _)| candidate.name == spec.name);
            if existing && !overwrite {
                return result(
                    &item.kind,
                    &name,
                    &source_label,
                    &target_label,
                    "skipped",
                    "MCP-Server existiert bereits.",
                    None,
                    None,
                );
            }
            match write_mcp_spec(target_layout, &target.scope, repo, &spec) {
                Ok(path) => result(
                    &item.kind,
                    &name,
                    &source_label,
                    &target_label,
                    "copied",
                    "MCP-Server übernommen.",
                    Some(path.to_string_lossy().into_owned()),
                    None,
                ),
                Err(error) => fail(error),
            }
        }
        "hook" => {
            let Some((event, index)) = item.rel.split_once('#') else {
                return fail(coded!(HookKeyInvalid));
            };
            let index = index.parse::<usize>().unwrap_or(usize::MAX);
            let Some((hook, _)) = read_hooks(source_layout, &item.scope, repo)
                .into_iter()
                .find(|(hook, _)| hook.event == event && hook.index == index)
            else {
                return fail(coded!(HookNotFound));
            };
            match merge_hook(target_layout, &target.scope, repo, event, &hook.group) {
                Ok(path) => result(
                    &item.kind,
                    &name,
                    &source_label,
                    &target_label,
                    "copied",
                    "Hook übernommen.",
                    Some(path.to_string_lossy().into_owned()),
                    None,
                ),
                Err(error) => fail(error),
            }
        }
        _ => fail(coded!(CapabilityKindUnknown)),
    }
}

fn delete_one(repo: &Path, item: &CapabilityRef) -> CapabilityOpResult {
    let source_label = label_of(&item.cli, &item.scope);
    let name = display_name(&item.rel);
    let fail = |message: String| {
        result(&item.kind, &name, &source_label, &source_label, "error", message, None, None)
    };
    let Some(source_layout) = layout(&item.cli) else {
        return fail(coded!(AgentUnknownProvider, provider = item.cli));
    };
    let Some(root) = cli_root(source_layout, &item.scope, repo) else {
        return fail(coded!(CapabilityDirMissing));
    };

    match item.kind.as_str() {
        "skill" | "command" | "agent" => {
            let Some(directory) = kind_dir(source_layout, &item.kind) else {
                return fail(coded!(CapabilityKindUnsupported));
            };
            let relative = match safe_relative(&item.rel) {
                Ok(value) => value,
                Err(error) => return fail(error),
            };
            let target = root.join(directory).join(relative);
            if !target.exists() {
                return fail(coded!(FileGone));
            }
            let backup = match backup_existing(&root, &target, &name.replace([':', '/'], "-")) {
                Ok(value) => value,
                Err(error) => return fail(error),
            };
            let outcome = if target.is_dir() {
                fs::remove_dir_all(&target)
            } else {
                fs::remove_file(&target)
            };
            match outcome {
                Ok(()) => result(
                    &item.kind,
                    &name,
                    &source_label,
                    &source_label,
                    "deleted",
                    "Gelöscht.",
                    Some(target.to_string_lossy().into_owned()),
                    backup,
                ),
                Err(error) => fail(error.to_string()),
            }
        }
        "mcp" => match delete_mcp_spec(source_layout, &item.scope, repo, &item.rel) {
            Ok(path) => result(
                &item.kind,
                &name,
                &source_label,
                &source_label,
                "deleted",
                "MCP-Server entfernt.",
                Some(path.to_string_lossy().into_owned()),
                None,
            ),
            Err(error) => fail(error),
        },
        "hook" => {
            let Some((event, index)) = item.rel.split_once('#') else {
                return fail(coded!(HookKeyInvalid));
            };
            let Ok(index) = index.parse::<usize>() else {
                return fail(coded!(HookKeyInvalid));
            };
            match delete_hook(source_layout, &item.scope, repo, event, index) {
                Ok(path) => result(
                    &item.kind,
                    &name,
                    &source_label,
                    &source_label,
                    "deleted",
                    "Hook entfernt.",
                    Some(path.to_string_lossy().into_owned()),
                    None,
                ),
                Err(error) => fail(error),
            }
        }
        _ => fail(coded!(CapabilityKindUnknown)),
    }
}

fn plan_for(
    repo: &Path,
    source: &CapabilityTargetRef,
    targets: &[CapabilityTargetRef],
    kinds: &[String],
    include_extras: bool,
) -> Vec<CapabilityPlanEntry> {
    let mut entries = Vec::new();
    let Some(source_layout) = layout(&source.cli) else {
        return entries;
    };
    let wanted = |kind: &str| kinds.iter().any(|name| name == kind);
    let mut source_items = Vec::new();
    inventory_for(repo, source_layout, &source.scope, wanted, &mut source_items);
    let source_keys: HashSet<_> = source_items.iter().map(|item| (item.kind.as_str(), match_key(&item.kind, &item.rel))).collect();

    for target in targets {
        let Some(target_layout) = layout(&target.cli) else {
            continue;
        };
        if target.cli == source.cli && target.scope == source.scope {
            continue;
        }
        let mut target_items = Vec::new();
        inventory_for(repo, target_layout, &target.scope, wanted, &mut target_items);
        let mut existing_items = HashMap::new();
        for item in &target_items {
            existing_items.entry((item.kind.as_str(), match_key(&item.kind, &item.rel))).or_insert(item);
        }

        for item in &source_items {
            if !supports_kind(target_layout, &item.kind) {
                entries.push(CapabilityPlanEntry {
                    kind: item.kind.clone(),
                    name: item.name.clone(),
                    rel: item.rel.clone(),
                    source_cli: source.cli.clone(),
                    source_scope: source.scope.clone(),
                    target_cli: target.cli.clone(),
                    target_scope: target.scope.clone(),
                    action: "unsupported".into(),
                    detail: coded!(CapabilityKindUnsupportedBy, cli = target_layout.label),
                });
                continue;
            }
            let existing = existing_items.get(&(item.kind.as_str(), match_key(&item.kind, &item.rel)));
            let (action, detail) = match existing {
                None => ("create", "Fehlt im Ziel."),
                Some(candidate) if candidate.fingerprint == item.fingerprint => ("same", "Identisch."),
                Some(_) => ("update", "Unterscheidet sich vom Ziel."),
            };
            entries.push(CapabilityPlanEntry {
                kind: item.kind.clone(),
                name: item.name.clone(),
                rel: item.rel.clone(),
                source_cli: source.cli.clone(),
                source_scope: source.scope.clone(),
                target_cli: target.cli.clone(),
                target_scope: target.scope.clone(),
                action: action.into(),
                detail: detail.into(),
            });
        }

        if include_extras {
            for item in &target_items {
                if source_keys.contains(&(item.kind.as_str(), match_key(&item.kind, &item.rel))) {
                    continue;
                }
                entries.push(CapabilityPlanEntry {
                    kind: item.kind.clone(),
                    name: item.name.clone(),
                    rel: item.rel.clone(),
                    source_cli: source.cli.clone(),
                    source_scope: source.scope.clone(),
                    target_cli: target.cli.clone(),
                    target_scope: target.scope.clone(),
                    action: "extra".into(),
                    detail: "Nur im Ziel vorhanden.".into(),
                });
            }
        }
    }
    entries
}

// ---------------------------------------------------------------------------
// Tauri-Kommandos
// ---------------------------------------------------------------------------

pub(crate) fn repo_path(path: &str) -> PathBuf {
    PathBuf::from(path)
}

#[tauri::command]
pub async fn agent_cap_inventory(path: String) -> Result<CapabilityInventory, String> {
    tokio::task::spawn_blocking(move || build_inventory(&repo_path(&path)))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn agent_cap_copy(
    path: String,
    items: Vec<CapabilityRef>,
    targets: Vec<CapabilityTargetRef>,
    overwrite: bool,
) -> Result<Vec<CapabilityOpResult>, String> {
    tokio::task::spawn_blocking(move || {
        let repo = repo_path(&path);
        let mut results = Vec::new();
        for item in &items {
            for target in &targets {
                results.push(copy_one(&repo, item, target, overwrite));
            }
        }
        results
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn agent_cap_delete(
    path: String,
    items: Vec<CapabilityRef>,
) -> Result<Vec<CapabilityOpResult>, String> {
    tokio::task::spawn_blocking(move || {
        let repo = repo_path(&path);
        items.iter().map(|item| delete_one(&repo, item)).collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn agent_cap_sync_plan(
    path: String,
    source: CapabilityTargetRef,
    targets: Vec<CapabilityTargetRef>,
    kinds: Vec<String>,
    include_extras: bool,
) -> Result<Vec<CapabilityPlanEntry>, String> {
    tokio::task::spawn_blocking(move || {
        plan_for(&repo_path(&path), &source, &targets, &kinds, include_extras)
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn agent_cap_sync_apply(
    path: String,
    entries: Vec<CapabilityPlanEntry>,
    delete_extras: bool,
) -> Result<Vec<CapabilityOpResult>, String> {
    tokio::task::spawn_blocking(move || {
        let repo = repo_path(&path);
        let mut results = Vec::new();
        for entry in &entries {
            match entry.action.as_str() {
                "create" | "update" => {
                    results.push(copy_one(
                        &repo,
                        &CapabilityRef {
                            cli: entry.source_cli.clone(),
                            scope: entry.source_scope.clone(),
                            kind: entry.kind.clone(),
                            rel: entry.rel.clone(),
                        },
                        &CapabilityTargetRef {
                            cli: entry.target_cli.clone(),
                            scope: entry.target_scope.clone(),
                        },
                        true,
                    ));
                }
                "extra" if delete_extras => {
                    results.push(delete_one(
                        &repo,
                        &CapabilityRef {
                            cli: entry.target_cli.clone(),
                            scope: entry.target_scope.clone(),
                            kind: entry.kind.clone(),
                            rel: entry.rel.clone(),
                        },
                    ));
                }
                _ => {}
            }
        }
        results
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("l8git-capsync-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn safe_relative_rejects_traversal() {
        assert!(safe_relative("../etc/passwd").is_err());
        assert!(safe_relative("skills/../../x").is_err());
        assert!(safe_relative("   ").is_err());
        assert_eq!(
            safe_relative("review/SKILL.md").unwrap(),
            PathBuf::from("review").join("SKILL.md")
        );
    }

    #[test]
    fn a_cached_digest_follows_every_file_change() {
        let dir = scratch("digest");
        let path = dir.join("SKILL.md");
        let old = SystemTime::now() - Duration::from_secs(3_600);
        let write = |content: &str| {
            fs::write(&path, content).unwrap();
            fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
        };
        write("---\ndescription: one\n---\n");
        let first = file_digest(&path).unwrap();
        assert_eq!(first.description, "one");
        assert!(Arc::ptr_eq(&first, &file_digest(&path).unwrap()));

        std::thread::sleep(Duration::from_millis(20));
        write("---\ndescription: two, longer\n---\n");
        let second = file_digest(&path).unwrap();
        assert_eq!(second.description, "two, longer");
        assert_ne!(first.fingerprint, second.fingerprint);

        #[cfg(unix)]
        {
            std::thread::sleep(Duration::from_millis(20));
            write("---\ndescription: six, longer\n---\n");
            assert_eq!(file_digest(&path).unwrap().description, "six, longer");
        }

        fs::write(&path, "---\ndescription: fresh\n---\n").unwrap();
        let fresh = file_digest(&path).unwrap();
        assert!(!Arc::ptr_eq(&fresh, &file_digest(&path).unwrap()));
        fs::remove_file(&path).unwrap();
        assert!(file_digest(&path).is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn match_key_ignores_cli_file_conventions() {
        assert_eq!(match_key("command", "review.md"), match_key("command", "review.prompt.md"));
        assert_eq!(match_key("agent", "planner.md"), match_key("agent", "planner.mdc"));
        assert_ne!(match_key("command", "review.md"), match_key("command", "ship.md"));
    }

    #[test]
    fn normalized_rel_follows_target_convention() {
        let cursor = layout("cursor").unwrap();
        let copilot = layout("copilot").unwrap();
        let claude = layout("claude").unwrap();
        assert_eq!(normalized_rel(cursor, "agent", "planner.md"), "planner.mdc");
        assert_eq!(normalized_rel(copilot, "command", "review.md"), "review.prompt.md");
        assert_eq!(normalized_rel(claude, "command", "review.prompt.md"), "review.md");
        assert_eq!(normalized_rel(claude, "skill", "review/SKILL.md"), "review/SKILL.md");
    }

    #[test]
    fn codex_toml_round_trip_keeps_other_sections() {
        let dir = scratch("toml");
        let config = dir.join("config.toml");
        fs::write(&config, "model = \"gpt-5\"\n\n[mcp_servers.old]\ncommand = \"old\"\n").unwrap();
        let spec = McpSpec {
            name: "docs".into(),
            transport: "stdio".into(),
            command: Some("npx".into()),
            args: vec!["-y".into(), "@acme/docs".into()],
            env: BTreeMap::from([("TOKEN".to_string(), "abc".to_string())]),
            enabled: true,
            ..McpSpec::default()
        };
        rewrite_codex_mcp(&config, "docs", Some(&codex_block(&spec))).unwrap();
        let contents = fs::read_to_string(&config).unwrap();
        assert!(contents.contains("model = \"gpt-5\""));
        assert!(contents.contains("[mcp_servers.old]"));

        let parsed = read_codex_mcp(&config);
        let docs = parsed.iter().find(|entry| entry.name == "docs").unwrap();
        assert_eq!(docs.command.as_deref(), Some("npx"));
        assert_eq!(docs.args, vec!["-y".to_string(), "@acme/docs".to_string()]);
        assert_eq!(docs.env.get("TOKEN").map(String::as_str), Some("abc"));

        rewrite_codex_mcp(&config, "docs", None).unwrap();
        let after = read_codex_mcp(&config);
        assert!(after.iter().all(|entry| entry.name != "docs"));
        assert!(fs::read_to_string(&config).unwrap().contains("[mcp_servers.old]"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn opencode_and_json_specs_convert_both_ways() {
        let spec = McpSpec {
            name: "search".into(),
            transport: "stdio".into(),
            command: Some("uvx".into()),
            args: vec!["search-mcp".into()],
            env: BTreeMap::from([("KEY".to_string(), "1".to_string())]),
            enabled: true,
            ..McpSpec::default()
        };
        let opencode = opencode_from_spec(&spec);
        assert_eq!(spec_from_opencode("search", &opencode), spec);
        let json = json_servers_from_spec(&spec);
        assert_eq!(spec_from_json_servers("search", &json), spec);

        let remote = McpSpec {
            name: "api".into(),
            transport: "http".into(),
            url: Some("https://example.test/mcp".into()),
            enabled: true,
            ..McpSpec::default()
        };
        assert_eq!(
            spec_from_opencode("api", &opencode_from_spec(&remote)),
            remote
        );
    }

    #[test]
    fn mcp_written_into_repo_scope_is_found_again() {
        let repo = scratch("repo-mcp");
        let claude = layout("claude").unwrap();
        let spec = McpSpec {
            name: "docs".into(),
            transport: "stdio".into(),
            command: Some("npx".into()),
            args: vec!["-y".into(), "docs".into()],
            enabled: true,
            ..McpSpec::default()
        };
        write_mcp_spec(claude, "repo", &repo, &spec).unwrap();
        let found = read_mcp_specs(claude, "repo", &repo);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0, spec);

        delete_mcp_spec(claude, "repo", &repo, "docs").unwrap();
        assert!(read_mcp_specs(claude, "repo", &repo).is_empty());
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn hooks_merge_is_idempotent_and_deletable() {
        let repo = scratch("repo-hooks");
        let claude = layout("claude").unwrap();
        let group = serde_json::json!({
            "matcher": "Bash",
            "hooks": [{ "type": "command", "command": "echo hi" }]
        });
        merge_hook(claude, "repo", &repo, "PreToolUse", &group).unwrap();
        merge_hook(claude, "repo", &repo, "PreToolUse", &group).unwrap();
        assert_eq!(read_hooks(claude, "repo", &repo).len(), 1);

        delete_hook(claude, "repo", &repo, "PreToolUse", 0).unwrap();
        assert!(read_hooks(claude, "repo", &repo).is_empty());
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn copy_between_repo_scoped_clis_translates_extension() {
        let repo = scratch("repo-copy");
        let source = repo.join(".claude").join("agents");
        fs::create_dir_all(&source).unwrap();
        fs::write(
            source.join("planner.md"),
            "---\ndescription: Plans work\n---\nBody\n",
        )
        .unwrap();

        let outcome = copy_one(
            &repo,
            &CapabilityRef {
                cli: "claude".into(),
                scope: "repo".into(),
                kind: "agent".into(),
                rel: "planner.md".into(),
            },
            &CapabilityTargetRef { cli: "cursor".into(), scope: "repo".into() },
            false,
        );
        assert_eq!(outcome.status, "copied", "{}", outcome.message);
        assert!(repo.join(".cursor").join("rules").join("planner.mdc").is_file());

        let plan = plan_for(
            &repo,
            &CapabilityTargetRef { cli: "claude".into(), scope: "repo".into() },
            &[CapabilityTargetRef { cli: "cursor".into(), scope: "repo".into() }],
            &["agent".to_string()],
            false,
        );
        assert_eq!(plan.len(), 1);
        assert_eq!(plan[0].action, "same");
        let _ = fs::remove_dir_all(repo);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn copy_and_delete_preserve_exact_repo_and_skill_names() {
        let root = scratch("exact-copy-delete");
        let repo = root.join("repo ");
        let neighbor = root.join("repo");
        let selected = repo.join(".claude/skills/ review ");
        let other_item = repo.join(".claude/skills/review");
        let other_repo = neighbor.join(".claude/skills/ review ");
        for (directory, contents) in [
            (&selected, "selected bytes"),
            (&other_item, "neighbor item bytes"),
            (&other_repo, "neighbor repo bytes"),
        ] {
            fs::create_dir_all(directory).unwrap();
            fs::write(directory.join("SKILL.md"), contents).unwrap();
        }
        let reference = CapabilityRef {
            cli: "claude".into(),
            scope: "repo".into(),
            kind: "skill".into(),
            rel: " review ".into(),
        };
        let copied = agent_cap_copy(
            repo.to_str().unwrap().into(),
            vec![reference.clone()],
            vec![CapabilityTargetRef { cli: "codex".into(), scope: "repo".into() }],
            false,
        )
        .await
        .unwrap();
        assert_eq!(copied.len(), 1);
        assert_eq!(copied[0].status, "copied", "{}", copied[0].message);
        assert_eq!(
            fs::read_to_string(repo.join(".codex/skills/ review /SKILL.md")).unwrap(),
            "selected bytes"
        );
        assert!(!neighbor.join(".codex").exists());

        let deleted = agent_cap_delete(repo.to_str().unwrap().into(), vec![reference])
            .await
            .unwrap();
        assert_eq!(deleted.len(), 1);
        assert_eq!(deleted[0].status, "deleted", "{}", deleted[0].message);
        assert!(!selected.exists());
        assert_eq!(
            fs::read_to_string(other_item.join("SKILL.md")).unwrap(),
            "neighbor item bytes"
        );
        assert_eq!(
            fs::read_to_string(other_repo.join("SKILL.md")).unwrap(),
            "neighbor repo bytes"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn deleting_a_command_keeps_a_backup() {
        let repo = scratch("repo-delete");
        let commands = repo.join(".claude").join("commands");
        fs::create_dir_all(&commands).unwrap();
        fs::write(commands.join("ship.md"), "ship it\n").unwrap();

        let outcome = delete_one(
            &repo,
            &CapabilityRef {
                cli: "claude".into(),
                scope: "repo".into(),
                kind: "command".into(),
                rel: "ship.md".into(),
            },
        );
        assert_eq!(outcome.status, "deleted", "{}", outcome.message);
        assert!(!commands.join("ship.md").exists());
        let backup = PathBuf::from(outcome.backup.expect("backup path"));
        assert!(backup.join("ship.md").is_file());
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn plan_marks_missing_and_unsupported_entries() {
        let repo = scratch("repo-plan");
        let skills = repo.join(".claude").join("skills").join("review");
        fs::create_dir_all(&skills).unwrap();
        fs::write(skills.join("SKILL.md"), "---\ndescription: Review\n---\n").unwrap();

        let plan = plan_for(
            &repo,
            &CapabilityTargetRef { cli: "claude".into(), scope: "repo".into() },
            &[
                CapabilityTargetRef { cli: "codex".into(), scope: "repo".into() },
                CapabilityTargetRef { cli: "gemini".into(), scope: "repo".into() },
            ],
            &["skill".to_string()],
            false,
        );
        let codex = plan.iter().find(|entry| entry.target_cli == "codex").unwrap();
        let gemini = plan.iter().find(|entry| entry.target_cli == "gemini").unwrap();
        assert_eq!(codex.action, "create");
        assert_eq!(gemini.action, "unsupported");
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn plan_compares_by_convention_free_names_and_only_for_the_chosen_kinds() {
        let repo = scratch("repo-plan-compare");
        let write = |file: &str, text: &str| {
            let file = repo.join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        };
        for (name, copied) in [("Same", "text"), ("changed", "other")] {
            write(&format!(".claude/agents/{name}.md"), "text");
            write(&format!(".cursor/rules/{}.mdc", name.to_lowercase()), copied);
        }
        write(".cursor/rules/extra.mdc", "text");
        write(".claude/skills/review/SKILL.md", "text");
        write(".mcp.json", r#"{"mcpServers":{"docs":{"command":"npx"}}}"#);

        let target = |cli: &str| CapabilityTargetRef { cli: cli.into(), scope: "repo".into() };
        let plan = plan_for(&repo, &target("claude"), &[target("cursor")], &["agent".into()], true);
        let found = plan.iter().map(|entry| (entry.rel.as_str(), entry.action.as_str())).collect::<Vec<_>>();
        assert_eq!(found, [("Same.md", "same"), ("changed.md", "update"), ("extra.mdc", "extra")]);
        fs::remove_dir_all(repo).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn skill_scans_skip_links_and_report_the_descriptor() {
        let repo = scratch("repo-skill-scan");
        let skills = repo.join(".claude/skills");
        fs::create_dir_all(skills.join("group/review/docs")).unwrap();
        let descriptor = skills.join("group/review/SKILL.md");
        fs::write(&descriptor, "---\ndescription: Review\n---\n").unwrap();
        fs::write(skills.join("group/review/docs/more.md"), "more").unwrap();
        fs::write(skills.join("single.md"), "One file").unwrap();
        std::os::unix::fs::symlink(&descriptor, skills.join("group/review/link.md")).unwrap();
        std::os::unix::fs::symlink(skills.join("group/review"), skills.join("linked")).unwrap();

        let mut items = Vec::new();
        inventory_for(&repo, layout("claude").unwrap(), "repo", |_| true, &mut items);
        items.sort_by(|a, b| a.rel.cmp(&b.rel));
        let found = items.iter().map(|item| (item.rel.as_str(), item.description.as_str(), item.file_count)).collect::<Vec<_>>();
        assert_eq!(found, [("group/review", "Review", 2), ("single.md", "One file", 1)]);
        assert_eq!(items[0].size_bytes, fs::metadata(&descriptor).unwrap().len() + 4);
        assert_eq!(items[0].updated_at_ms, modified_ms(&descriptor));
        fs::remove_dir_all(repo).unwrap();
    }

    #[test]
    fn rewriting_a_config_file_keeps_a_backup() {
        let repo = scratch("repo-config-backup");
        let claude = layout("claude").unwrap();
        let spec = McpSpec {
            name: "docs".into(),
            transport: "stdio".into(),
            command: Some("npx".into()),
            enabled: true,
            ..McpSpec::default()
        };
        // Erster Schreibvorgang: die Datei existiert noch nicht, also keine Sicherung.
        write_mcp_spec(claude, "repo", &repo, &spec).unwrap();
        assert!(!backup_root(&repo).exists());

        // Zweiter Schreibvorgang sichert den vorherigen Stand.
        write_mcp_spec(claude, "repo", &repo, &McpSpec { name: "other".into(), ..spec.clone() }).unwrap();
        let backups = fs::read_dir(backup_root(&repo)).unwrap().count();
        assert!(backups >= 1);
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn scopes_cover_global_user_and_project() {
        assert_eq!(SCOPES, ["global", "user", "repo"]);
        let claude = layout("claude").unwrap();
        let repo = PathBuf::from("/tmp/example-repo");
        assert_eq!(
            cli_root(claude, "repo", &repo),
            Some(repo.join(".claude"))
        );
        assert!(cli_root(claude, "global", &repo).is_some());
        assert!(cli_root(claude, "unknown", &repo).is_none());
    }

    #[test]
    fn validate_mcp_spec_rejects_bad_transport_and_secret_refs() {
        let mut spec = McpSpec {
            name: "docs".into(),
            transport: "stdio".into(),
            command: Some("npx".into()),
            ..McpSpec::default()
        };
        assert!(validate_mcp_spec(&spec).is_ok());

        spec.transport = "carrier-pigeon".into();
        assert!(validate_mcp_spec(&spec).is_err());

        spec.transport = "stdio".into();
        spec.command = None;
        assert!(validate_mcp_spec(&spec).is_err());

        spec.command = Some("npx".into());
        spec.env.insert("TOKEN".into(), "secret:".into());
        assert!(validate_mcp_spec(&spec).is_err());

        spec.env.insert("TOKEN".into(), "secret:my-token".into());
        assert!(validate_mcp_spec(&spec).is_ok());

        let http = McpSpec {
            name: "remote".into(),
            transport: "http".into(),
            url: Some("not-a-url".into()),
            ..McpSpec::default()
        };
        assert!(validate_mcp_spec(&http).is_err());
    }

    #[test]
    fn atomic_write_leaves_no_temp_file_and_replaces_contents() {
        let dir = scratch("atomic-write");
        let target = dir.join("config.json");
        fs::write(&target, "{\"old\":true}").unwrap();
        atomic_write(&target, b"{\"new\":true}").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "{\"new\":true}");
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn write_then_read_context_file_round_trips_via_atomic_write() {
        let dir = scratch("context-file");
        let target = dir.join("CLAUDE.md");
        write_context_file_atomic(target.to_str().unwrap(), "# rules\n").unwrap();
        assert_eq!(read_context_file(target.to_str().unwrap()).unwrap(), "# rules\n");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_context_file_reports_missing_file_as_error() {
        let dir = scratch("context-file-missing");
        let target = dir.join("missing.md");
        assert!(read_context_file(target.to_str().unwrap()).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn write_mcp_spec_rejects_invalid_spec_without_touching_the_file() {
        let repo = scratch("repo-invalid-mcp");
        let claude = layout("claude").unwrap();
        let bad = McpSpec {
            name: "bad name".into(),
            transport: "stdio".into(),
            command: Some("npx".into()),
            ..McpSpec::default()
        };
        assert!(write_mcp_spec(claude, "repo", &repo, &bad).is_err());
        assert!(read_mcp_specs(claude, "repo", &repo).is_empty());
        let _ = fs::remove_dir_all(repo);
    }

    #[test]
    fn write_skill_or_command_file_writes_via_atomic_write_and_rejects_traversal() {
        let repo = scratch("skill-write");
        let path = write_skill_or_command_file(&repo, "review.md", "---\nname: review\n---\n")
            .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "---\nname: review\n---\n");
        assert!(write_skill_or_command_file(&repo, "../escape.md", "x").is_err());
        let _ = fs::remove_dir_all(repo);
    }
}
