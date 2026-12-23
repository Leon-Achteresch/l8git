mod gitea;
mod github;
mod gitlab;
mod bitbucket;
mod guards;
mod views;
#[cfg(test)]
pub(crate) mod http_fixture;
use gitea::*;
pub use github::*;
pub use gitlab::*;
pub use bitbucket::*;
pub use views::*;

use crate::coded;
use crate::error::{coded, required, ErrorCode, Label, Param};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::credentials::{read_https_credential, HttpsCredential};
use crate::git::{run_git, run_git_merged_output};
use crate::providers::{bitbucket_collect_pages, bitbucket_send_authed, http_client};

pub(crate) fn sweep_patch_caches() -> bool {
    sweep_file_cache()
        | sweep_diff_cache()
        | sweep_revalidated(&PULL_REQUEST_PAGES)
        | sweep_revalidated(&WORKFLOW_RUNS)
        | sweep_revalidated(&WORKFLOW_JOBS)
        | sweep_revalidated(&PR_DETAILS)
        | sweep_revalidated(&COMMIT_PAGES)
        | sweep_revalidated(&COMMENT_PAGES)
        | sweep_revalidated(&REVIEW_PAGES)
        | sweep_revalidated(&DISCUSSION_PAGES)
        | sweep_revalidated(&CHECK_PAGES)
        | views::sweep_sent_rows()
}

fn into_array(value: Value) -> Vec<Value> {
    match value {
        Value::Array(items) => items,
        _ => Vec::new(),
    }
}

#[derive(Serialize, Clone)]
pub struct PullRequest {
    number: u64,
    title: String,
    state: String,
    is_draft: bool,
    author: String,
    author_avatar: Option<String>,
    source_branch: String,
    target_branch: String,
    html_url: String,
    created_at: String,
    updated_at: String,
    labels: Vec<String>,
    reviewers: Vec<Reviewer>,
    provider: String,
    /// GraphQL global node ID — required for auto-merge mutations.
    #[serde(skip_serializing_if = "Option::is_none")]
    node_id: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct Reviewer {
    login: String,
    avatar: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct PullRequestDetail {
    #[serde(flatten)]
    base: PullRequest,
    body_markdown: String,
    mergeable: Option<bool>,
    merge_commit_sha: Option<String>,
    head_sha: String,
    /// Auto-merge method if currently enabled ("merge", "squash", "rebase"),
    /// or `None` if auto-merge is not set.
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_merge_method: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct PrCommit {
    hash: String,
    short_hash: String,
    author: String,
    email: String,
    date: String,
    subject: String,
    author_avatar: Option<String>,
}

#[derive(Serialize)]
pub struct CommitAvatarEntry {
    pub hash: String,
    pub author_avatar: Option<String>,
}

#[derive(Serialize)]
pub struct PrFile {
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_url: Option<String>,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_path: Option<String>,
    status: String,
    additions: u64,
    deletions: u64,
    // Patches are loaded lazily via `pr_file_patch` to keep the list
    // payload small (large PRs can carry 10+ MB of embedded diffs).
    #[serde(skip_serializing_if = "Option::is_none")]
    patch: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct PrComment {
    id: String,
    author: String,
    author_avatar: Option<String>,
    created_at: String,
    body: String,
    kind: String,
    file_path: Option<String>,
    line: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    in_reply_to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    thread_id: Option<String>,
}

#[derive(Deserialize, Clone)]
pub struct ReviewDraftComment {
    pub path: String,
    pub line: u64,
    pub body: String,
    #[serde(default)]
    pub side: Option<String>,
    #[serde(default)]
    pub start_line: Option<u64>,
    #[serde(default)]
    pub start_side: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct PrReview {
    id: String,
    author: String,
    author_avatar: Option<String>,
    state: String,
    submitted_at: String,
    body: String,
}

#[derive(Serialize)]
pub struct PrConversation {
    comments: Vec<PrComment>,
    reviews: Vec<PrReview>,
}

#[derive(Serialize, Clone)]
pub struct PrCheck {
    name: String,
    status: String,
    conclusion: Option<String>,
    html_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    details_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ci_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    head_sha: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    started_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    created_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    updated_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    app_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    app_slug: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    check_suite_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    check_run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    external_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    annotations_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status_uuid: Option<String>,
}

#[derive(Serialize)]
pub struct RepoCommitChecks {
    pub head_sha: String,
    pub checks: Vec<PrCheck>,
}

#[derive(Serialize)]
pub struct PrMergeResult {
    sha: Option<String>,
    merged: bool,
    message: Option<String>,
}

#[derive(Serialize)]
pub struct PrCheckoutResult {
    branch: String,
}

pub struct RemoteHandle {
    pub host: String,
    pub provider: Provider,
    pub owner: String,
    pub repo: String,
    /// Hub account login: the credential comes from the hub keychain, not git.
    pub account: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    GitHub,
    Gitea,
    Bitbucket,
    GitLab,
    Unsupported,
}

impl Provider {
    pub fn as_str(&self) -> &'static str {
        match self {
            Provider::GitHub => "github",
            Provider::Gitea => "gitea",
            Provider::Bitbucket => "bitbucket",
            Provider::GitLab => "gitlab",
            Provider::Unsupported => "unsupported",
        }
    }

    pub fn from_id(id: &str) -> Option<Provider> {
        match id.trim().to_ascii_lowercase().as_str() {
            "github" | "ghe" | "github-enterprise" => Some(Provider::GitHub),
            "gitea" | "forgejo" | "codeberg" => Some(Provider::Gitea),
            "bitbucket" => Some(Provider::Bitbucket),
            "gitlab" => Some(Provider::GitLab),
            _ => None,
        }
    }
}

pub fn detect_provider(host: &str) -> Provider {
    let host_lc = host.trim().trim_end_matches('/').to_ascii_lowercase();
    match host_lc.as_str() {
        "github.com" | "www.github.com" => Provider::GitHub,
        "bitbucket.org" => Provider::Bitbucket,
        "gitlab.com" | "www.gitlab.com" => Provider::GitLab,
        "gitea.com" | "codeberg.org" => Provider::Gitea,
        _ if host_lc.contains("gitlab") => Provider::GitLab,
        _ if host_lc.contains("github") || host_lc.ends_with(".ghe.com") => Provider::GitHub,
        _ if host_lc.contains("gitea") || host_lc.contains("forgejo") => Provider::Gitea,
        _ if host_lc.contains("bitbucket") => Provider::Bitbucket,
        _ => Provider::Unsupported,
    }
}

#[derive(Serialize, Clone, PartialEq, Eq)]
pub struct ProviderCapabilities {
    pub provider: String,
    pub label: String,
    pub host: String,
    pub can_approve: bool,
    pub can_request_changes: bool,
    pub can_auto_merge: bool,
    pub can_draft: bool,
    pub can_delete_source_branch: bool,
    pub can_rerun_checks: bool,
    pub can_workflows: bool,
    pub can_inline_comments: bool,
    pub can_draft_reviews: bool,
    pub can_resolve_threads: bool,
    pub merge_strategies: Vec<String>,
}

pub fn provider_capabilities(provider: Provider, host: &str) -> ProviderCapabilities {
    let (label, can_request_changes, can_auto_merge, can_draft, can_delete, can_rerun, strategies) =
        match provider {
            Provider::GitHub => (
                "GitHub",
                true,
                true,
                true,
                false,
                true,
                vec!["merge", "squash", "rebase"],
            ),
            Provider::Gitea => (
                "Gitea/Forgejo",
                true,
                false,
                true,
                true,
                false,
                vec!["merge", "squash", "rebase"],
            ),
            Provider::GitLab => (
                "GitLab",
                false,
                false,
                true,
                true,
                false,
                vec!["merge", "squash"],
            ),
            Provider::Bitbucket => (
                "Bitbucket",
                true,
                false,
                false,
                true,
                false,
                vec!["merge", "squash", "rebase"],
            ),
            Provider::Unsupported => ("", false, false, false, false, false, vec![]),
        };
    ProviderCapabilities {
        provider: provider.as_str().to_string(),
        label: label.to_string(),
        host: host.to_string(),
        can_approve: provider != Provider::Unsupported,
        can_request_changes,
        can_auto_merge,
        can_draft,
        can_delete_source_branch: can_delete,
        can_rerun_checks: can_rerun,
        can_workflows: provider == Provider::GitHub,
        can_inline_comments: provider != Provider::Unsupported,
        can_draft_reviews: matches!(provider, Provider::GitHub | Provider::Gitea),
        can_resolve_threads: provider == Provider::GitHub,
        merge_strategies: strategies.into_iter().map(|s| s.to_string()).collect(),
    }
}

const REMOTE_CONFIG_TTL: Duration = Duration::from_secs(10);

async fn off_runtime<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| error.to_string())?
}

fn git_config_files(repo: &std::path::Path) -> Option<[PathBuf; 2]> {
    let dot_git = repo.join(".git");
    if dot_git.is_dir() {
        return Some([dot_git.join("config"), dot_git.join("config.worktree")]);
    }
    let text = std::fs::read_to_string(&dot_git).ok()?;
    let gitdir = repo.join(text.strip_prefix("gitdir:")?.trim());
    let common = std::fs::read_to_string(gitdir.join("commondir"))
        .map(|dir| gitdir.join(dir.trim()))
        .unwrap_or_else(|_| gitdir.clone());
    Some([common.join("config"), gitdir.join("config.worktree")])
}

type ConfigStamp = Vec<Option<(std::time::SystemTime, u64)>>;

#[derive(Clone, Default)]
struct RemoteConfig {
    origin: Option<String>,
    provider: Option<String>,
}

type RemoteConfigCache = Mutex<HashMap<PathBuf, (Instant, ConfigStamp, RemoteConfig)>>;

fn config_stamp(repo: &std::path::Path) -> Option<ConfigStamp> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    let xdg = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|home| home.join(".config")));
    let [config, worktree] = git_config_files(repo)?;
    let files = [
        Some(config),
        Some(worktree),
        home.map(|home| home.join(".gitconfig")),
        xdg.map(|xdg| xdg.join("git").join("config")),
    ];
    Some(
        files
            .iter()
            .map(|file| {
                let meta = std::fs::metadata(file.as_ref()?).ok()?;
                Some((meta.modified().ok()?, meta.len()))
            })
            .collect(),
    )
}

fn remote_config(path: &PathBuf) -> RemoteConfig {
    static CACHE: OnceLock<RemoteConfigCache> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    let stamp = config_stamp(path);
    if let Some(stamp) = &stamp {
        let cache = cache.lock().unwrap_or_else(|err| err.into_inner());
        if let Some((_, _, config)) = cache
            .get(path)
            .filter(|(at, seen, _)| at.elapsed() < REMOTE_CONFIG_TTL && seen == stamp)
        {
            return config.clone();
        }
    }
    let raw = run_git(path, &["config", "-z", "--list"]);
    let mut config = RemoteConfig::default();
    for (key, value) in raw.as_deref().unwrap_or_default().split('\0').filter_map(|entry| entry.split_once('\n')) {
        match key {
            "remote.origin.url" => config.origin = Some(value.trim().to_string()),
            "l8git.provider" => config.provider = Some(value.trim().to_string()),
            _ => {}
        }
    }
    if let (Ok(_), Some(stamp)) = (&raw, stamp) {
        let mut cache = cache.lock().unwrap_or_else(|err| err.into_inner());
        cache.retain(|_, (at, _, _)| at.elapsed() < REMOTE_CONFIG_TTL);
        cache.insert(path.clone(), (Instant::now(), stamp, config.clone()));
    }
    config
}

pub fn parse_origin_url(path: &PathBuf) -> Result<RemoteHandle, String> {
    if let Some(spec) = path.to_str().and_then(|p| p.strip_prefix(HUB_PATH_PREFIX)) {
        return crate::hub::remote_handle(spec);
    }
    let config = remote_config(path);
    let url = config.origin.ok_or_else(|| coded!(GitNoOrigin))?;
    if url.is_empty() {
        return Err(coded!(GitNoOrigin));
    }

    let (host, path_part) = if let Some(rest) = url.strip_prefix("git@") {
        // Standard SCP-SSH: git@host:org/repo.git
        let mut split = rest.splitn(2, ':');
        let host = split.next().unwrap_or("").to_string();
        let path_part = split.next().unwrap_or("").to_string();
        (host, path_part)
    } else if url.contains('@') && !url.starts_with("http") && url.contains(':') && !url.contains("://") {
        // Generisches SCP-SSH: user@host:org/repo.git  (z. B. storelogix@storelogix.ghe.com:...)
        let after_at = url.splitn(2, '@').nth(1).unwrap_or("");
        let mut split = after_at.splitn(2, ':');
        let host = split.next().unwrap_or("").to_string();
        let path_part = split.next().unwrap_or("").to_string();
        (host, path_part)
    } else if let Some(rest) = url.strip_prefix("ssh://") {
        let rest = rest.trim_start_matches("git@");
        let mut split = rest.splitn(2, '/');
        let host = split.next().unwrap_or("").to_string();
        let path_part = split.next().unwrap_or("").to_string();
        (host, path_part)
    } else if let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))
    {
        let rest = match rest.split_once('@') {
            Some((_, r)) => r,
            None => rest,
        };
        let mut split = rest.splitn(2, '/');
        let host = split.next().unwrap_or("").to_string();
        let path_part = split.next().unwrap_or("").to_string();
        (host, path_part)
    } else {
        return Err(coded!(RemoteUrlUnrecognized, url = url));
    };

    let path_part = path_part.trim_end_matches(".git").trim_end_matches('/');
    let segments: Vec<&str> = path_part.split('/').filter(|s| !s.is_empty()).collect();
    if segments.len() < 2 {
        return Err(format!("Unerwartetes Remote-URL-Format: {url}"));
    }
    let provider = config
        .provider
        .as_deref()
        .and_then(Provider::from_id)
        .unwrap_or_else(|| detect_provider(&host));
    let owner = segments[0].to_string();
    let repo = segments[1..].join("/");
    Ok(RemoteHandle {
        host,
        provider,
        owner,
        repo,
        account: None,
    })
}

/// `path` prefix that addresses a hub account's repo (`hub:login@host/owner/repo`)
/// instead of a local checkout. Local-only: the remote server rejects it.
pub const HUB_PATH_PREFIX: &str = "hub:";

fn is_hub_path(path: &str) -> bool {
    path.starts_with(HUB_PATH_PREFIX)
}

async fn credential(h: &RemoteHandle) -> Result<HttpsCredential, String> {
    let (host, account) = (h.host.clone(), h.account.clone());
    tokio::task::spawn_blocking(move || match account {
        Some(login) => crate::hub::credential(&host, &login),
        None => read_https_credential(&host),
    })
    .await
    .map_err(|e| e.to_string())?
}

pub const PROVIDER_UNKNOWN_CODE: &str = "__PROVIDER_UNKNOWN__";

pub fn unsupported_provider_err(host: &str) -> String {
    format!("{PROVIDER_UNKNOWN_CODE}|{}", host.trim())
}

pub fn github_api_base(host: &str) -> String {
    let host = host.trim().trim_end_matches('/');
    if host.eq_ignore_ascii_case("github.com") {
        "https://api.github.com".to_string()
    } else if host.to_ascii_lowercase().ends_with(".ghe.com") {
        // GHE.com (data residency) serves its API from an `api.` subdomain, not /api/v3.
        format!("https://api.{host}")
    } else {
        format!("https://{host}/api/v3")
    }
}

pub fn gitea_api_base(host: &str) -> String {
    format!("https://{}/api/v1", host.trim().trim_end_matches('/'))
}

pub const BITBUCKET_SERVER_UNSUPPORTED: &str = "__BITBUCKET_SERVER_UNSUPPORTED__";

pub fn is_bitbucket_cloud_host(host: &str) -> bool {
    let host = host.trim().trim_end_matches('/').to_ascii_lowercase();
    host == "bitbucket.org" || host.ends_with(".bitbucket.org")
}

pub fn bitbucket_api_base(host: &str) -> Result<String, String> {
    if is_bitbucket_cloud_host(host) {
        Ok("https://api.bitbucket.org/2.0".to_string())
    } else {
        Err(BITBUCKET_SERVER_UNSUPPORTED.to_string())
    }
}

pub fn provider_api_base(h: &RemoteHandle) -> String {
    match h.provider {
        Provider::Gitea => gitea_api_base(&h.host),
        _ => github_api_base(&h.host),
    }
}

pub fn github_repo_api_url(h: &RemoteHandle, suffix: &str) -> String {
    format!(
        "{}/repos/{}/{}/{}",
        provider_api_base(h),
        h.owner,
        h.repo,
        suffix.trim_start_matches('/')
    )
}

pub fn str_or_empty(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

pub fn first_non_empty(a: String, b: String) -> String {
    if a.is_empty() { b } else { a }
}

fn github_only(feature: Label) -> String {
    coded(ErrorCode::GithubOnly, &[("feature", Param::Label(feature))])
}

pub fn trunc_chars(s: &str, max: usize) -> String {
    let n = s.chars().count();
    if n <= max {
        s.to_string()
    } else {
        let head: String = s.chars().take(max).collect();
        format!("{head}\n\n… ({n} Zeichen gesamt, gekürzt auf {max})")
    }
}

// ---------- GitHub mapping ----------

async fn github_commit_author_avatar_for_sha(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    api_base: &str,
    owner: &str,
    repo: &str,
    sha: String,
) -> CommitAvatarEntry {
    let url = format!(
        "{api_base}/repos/{owner}/{repo}/commits/{sha}"
    );
    let res = match github_request(client, cred, reqwest::Method::GET, &url, None).await {
        Ok(r) => r,
        Err(_) => {
            return CommitAvatarEntry {
                hash: sha,
                author_avatar: None,
            };
        }
    };
    if res.status() == StatusCode::NOT_FOUND || !res.status().is_success() {
        return CommitAvatarEntry {
            hash: sha,
            author_avatar: None,
        };
    }
    let body = match res.text().await {
        Ok(t) => t,
        Err(_) => {
            return CommitAvatarEntry {
                hash: sha,
                author_avatar: None,
            };
        }
    };
    let v: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(_) => {
            return CommitAvatarEntry {
                hash: sha,
                author_avatar: None,
            };
        }
    };
    let author_avatar = v["author"]["avatar_url"].as_str().map(|s| s.to_string());
    CommitAvatarEntry {
        hash: sha,
        author_avatar,
    }
}

async fn bitbucket_commit_author_avatar_for_sha(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    owner: &str,
    repo: &str,
    sha: String,
) -> CommitAvatarEntry {
    let api = match bitbucket_api_base(host) {
        Ok(api) => api,
        Err(_) => {
            return CommitAvatarEntry {
                hash: sha,
                author_avatar: None,
            };
        }
    };
    let url = format!(
        "{api}/repositories/{}/{}/commit/{}",
        owner, repo, sha
    );
    let res = match bitbucket_send_authed(client, &url, cred, host).await {
        Ok(r) => r,
        Err(_) => {
            return CommitAvatarEntry {
                hash: sha,
                author_avatar: None,
            };
        }
    };
    if !res.status().is_success() {
        return CommitAvatarEntry {
            hash: sha,
            author_avatar: None,
        };
    }
    let v: Value = match res.json().await {
        Ok(v) => v,
        Err(_) => {
            return CommitAvatarEntry {
                hash: sha,
                author_avatar: None,
            };
        }
    };
    let author_avatar = v["author"]["user"]["links"]["avatar"]["href"]
        .as_str()
        .map(|s| s.to_string());
    CommitAvatarEntry {
        hash: sha,
        author_avatar,
    }
}

const AVATARS_PER_LIST: usize = 100;
const AVATAR_LISTS_PER_ROUND: usize = 3;
const AVATAR_LIST_ROUNDS: usize = 3;
const MIN_LISTED_AVATARS: usize = 3;

type ListedAvatars = Vec<(String, Option<String>)>;

#[derive(Deserialize)]
struct ListedCommit {
    sha: String,
    author: Option<ListedAuthor>,
}

#[derive(Deserialize)]
struct ListedAuthor {
    avatar_url: Option<String>,
}

async fn github_listed_commits(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    commits_url: &str,
    sha: &str,
) -> Option<ListedAvatars> {
    let url = format!("{commits_url}?sha={}&per_page={AVATARS_PER_LIST}&limit={AVATARS_PER_LIST}", encode_uri_component(sha));
    let res = github_request(client, cred, reqwest::Method::GET, &url, None).await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let commits: Vec<ListedCommit> = res.json().await.ok()?;
    Some(commits.into_iter().map(|commit| (commit.sha, commit.author.and_then(|author| author.avatar_url))).collect())
}

async fn bitbucket_listed_commits(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    commits_url: &str,
    host: &str,
    sha: &str,
) -> Option<ListedAvatars> {
    let url = format!(
        "{commits_url}/{}?pagelen={AVATARS_PER_LIST}&fields=values.hash,values.author.user.links.avatar.href",
        encode_uri_component(sha)
    );
    let res = bitbucket_send_authed(client, &url, cred, host).await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let commits = into_array(res.json::<Value>().await.ok()?.get_mut("values")?.take());
    let avatar = |commit: &Value| commit["author"]["user"]["links"]["avatar"]["href"].as_str().map(str::to_string);
    Some(commits.iter().map(|commit| (str_or_empty(&commit["hash"]), avatar(commit))).collect())
}

async fn listed_commit_avatars<F: std::future::Future<Output = Option<ListedAvatars>> + Send + 'static>(
    missing: &mut Vec<String>,
    list: impl Fn(String) -> F,
) -> Vec<CommitAvatarEntry> {
    let mut found = Vec::new();
    let mut tried = HashSet::new();
    for _ in 0..AVATAR_LIST_ROUNDS {
        if missing.len() < MIN_LISTED_AVATARS {
            break;
        }
        let lists = missing.len().div_ceil(AVATARS_PER_LIST).min(AVATAR_LISTS_PER_ROUND);
        let lists = if tried.is_empty() { lists } else { AVATAR_LISTS_PER_ROUND };
        let starts = (0..lists)
            .map(|at| missing[at * missing.len() / lists].clone())
            .filter(|sha| tried.insert(sha.clone()))
            .collect::<Vec<_>>();
        let mut listed = HashMap::new();
        let mut requests = JoinSet::new();
        for sha in starts {
            requests.spawn(list(sha));
        }
        while let Some(commits) = requests.join_next().await {
            listed.extend(commits.ok().flatten().unwrap_or_default());
        }
        missing.retain(|sha| match listed.remove(sha) {
            Some(author_avatar) => {
                found.push(CommitAvatarEntry { hash: sha.clone(), author_avatar });
                false
            }
            None => true,
        });
    }
    found
}

async fn listed_commit_avatars_github(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    commits_url: &str,
    missing: &mut Vec<String>,
) -> Vec<CommitAvatarEntry> {
    listed_commit_avatars(missing, |sha| {
        let (client, cred, url) = (client.clone(), cred.clone(), commits_url.to_owned());
        async move { github_listed_commits(&client, &cred, &url, &sha).await }
    })
    .await
}

async fn listed_commit_avatars_bitbucket(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    commits_url: &str,
    host: &str,
    missing: &mut Vec<String>,
) -> Vec<CommitAvatarEntry> {
    listed_commit_avatars(missing, |sha| {
        let (client, cred, url, host) = (client.clone(), cred.clone(), commits_url.to_owned(), host.to_owned());
        async move { bitbucket_listed_commits(&client, &cred, &url, &host, &sha).await }
    })
    .await
}

async fn resolve_unique_commit_avatars_github(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    mut hashes: Vec<String>,
) -> Vec<CommitAvatarEntry> {
    let mut out = Vec::new();
    if h.provider == Provider::GitHub {
        let url = github_repo_api_url(h, "commits");
        out = listed_commit_avatars_github(client, cred, &url, &mut hashes).await;
    }
    let sem = Arc::new(Semaphore::new(14));
    let mut set = JoinSet::new();
    for sha in hashes {
        let sem = sem.clone();
        let client = client.clone();
        let cred = cred.clone();
        let api_base = provider_api_base(h);
        let owner = h.owner.clone();
        let repo = h.repo.clone();
        set.spawn(async move {
            let _permit = sem.acquire().await.ok();
            github_commit_author_avatar_for_sha(&client, &cred, &api_base, &owner, &repo, sha).await
        });
    }
    while let Some(joined) = set.join_next().await {
        if let Ok(entry) = joined {
            out.push(entry);
        }
    }
    out
}

async fn resolve_unique_commit_avatars_bitbucket(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    mut hashes: Vec<String>,
) -> Vec<CommitAvatarEntry> {
    let mut out = match bitbucket_api_base(&h.host) {
        Ok(api) => {
            let url = format!("{api}/repositories/{}/{}/commits", h.owner, h.repo);
            listed_commit_avatars_bitbucket(client, cred, &url, &h.host, &mut hashes).await
        }
        Err(_) => Vec::new(),
    };
    let sem = Arc::new(Semaphore::new(10));
    let mut set = JoinSet::new();
    for sha in hashes {
        let sem = sem.clone();
        let client = client.clone();
        let cred = cred.clone();
        let host = h.host.clone();
        let owner = h.owner.clone();
        let repo = h.repo.clone();
        set.spawn(async move {
            let _permit = sem.acquire().await.ok();
            bitbucket_commit_author_avatar_for_sha(&client, &cred, &host, &owner, &repo, sha).await
        });
    }
    while let Some(joined) = set.join_next().await {
        if let Ok(entry) = joined {
            out.push(entry);
        }
    }
    out
}

// ---------- Tauri commands ----------

fn repo_path(path: &str) -> PathBuf {
    PathBuf::from(path)
}

pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

pub fn origin_default_branch(repo: &PathBuf) -> Result<String, String> {
    if let Ok(raw) = run_git(
        repo,
        &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    ) {
        let raw = raw.trim();
        if let Some(rest) = raw.strip_prefix("refs/remotes/") {
            if let Some(i) = rest.find('/') {
                let tail = rest[i + 1..].trim();
                if !tail.is_empty() {
                    return Ok(tail.to_string());
                }
            }
        }
    }
    for candidate in ["main", "master", "develop"] {
        if run_git(
            repo,
            &[
                "rev-parse",
                "--verify",
                &format!("refs/remotes/origin/{candidate}"),
            ],
        )
        .is_ok()
        {
            return Ok(candidate.to_string());
        }
    }
    Ok("main".to_string())
}

pub fn current_branch(repo: &PathBuf) -> Result<String, String> {
    let branch = run_git(repo, &["rev-parse", "--abbrev-ref", "HEAD"])?
        .trim()
        .to_string();
    if branch.is_empty() || branch == "HEAD" {
        return Err(coded!(GitCurrentBranchUnknown));
    }
    Ok(branch)
}

pub fn strip_remote_prefix(repo: &PathBuf, name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty() {
        return Ok(String::new());
    }
    let remotes = run_git(repo, &["remote"])?;
    let names: HashSet<&str> = remotes
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();
    if let Some((first, rest)) = n.split_once('/') {
        if names.contains(first) {
            return Ok(rest.to_string());
        }
    }
    Ok(n.to_string())
}

#[tauri::command]
pub async fn pr_create_web_url(path: String, branch: String) -> Result<String, String> {
    off_runtime(move || pr_create_web_url_blocking(path, branch)).await
}

fn pr_create_web_url_blocking(path: String, branch: String) -> Result<String, String> {
    let p = repo_path(&path);
    if !p.is_dir() {
        return Err(coded!(PathNotFolder));
    }
    let h = parse_origin_url(&p)?;
    let base = origin_default_branch(&p)?;
    let head = strip_remote_prefix(&p, &branch)?;
    if head.is_empty() {
        return Err(required(Label::BranchName));
    }
    if head == base {
        return Err(coded!(PrDefaultBranchCompare));
    }
    let enc_base = encode_uri_component(&base);
    let enc_head = encode_uri_component(&head);
    match h.provider {
        Provider::GitHub | Provider::Gitea => Ok(format!(
            "https://{}/{}/{}/compare/{}...{}",
            h.host, h.owner, h.repo, enc_base, enc_head
        )),
        Provider::GitLab => Ok(format!(
            "https://{}/{}/{}/-/merge_requests/new?merge_request%5Bsource_branch%5D={}&merge_request%5Btarget_branch%5D={}",
            h.host, h.owner, h.repo, enc_head, enc_base
        )),
        Provider::Bitbucket => {
            let source_val = format!("{}/{}:{}", h.owner, h.repo, head);
            let dest_val = format!("{}/{}:{}", h.owner, h.repo, base);
            Ok(format!(
                "https://bitbucket.org/{}/{}/pull-requests/new?source={}&dest={}",
                h.owner,
                h.repo,
                encode_uri_component(&source_val),
                encode_uri_component(&dest_val),
            ))
        }
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn pr_create(
    path: String,
    title: String,
    body: String,
    head: String,
    base: String,
    draft: bool,
) -> Result<PullRequest, String> {
    let p = repo_path(&path);
    let hosted = is_hub_path(&path);
    if !hosted && !p.is_dir() {
        return Err(coded!(PathNotFolder));
    }
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err(required(Label::Title));
    }
    let h = parse_origin_url(&p)?;
    let head = if hosted {
        head.trim().to_string()
    } else {
        let source = if head.trim().is_empty() { current_branch(&p)? } else { head };
        strip_remote_prefix(&p, &source)?
    };
    if head.is_empty() {
        return Err(required(Label::HeadBranch));
    }
    let base = if hosted {
        base.trim().to_string()
    } else if base.trim().is_empty() {
        origin_default_branch(&p)?
    } else {
        strip_remote_prefix(&p, &base)?
    };
    if base.is_empty() {
        return Err(required(Label::BaseBranch));
    }
    if head == base {
        return Err(coded!(PrHeadBaseSame));
    }

    let cred = credential(&h).await?;
    let client = http_client()?;
    match h.provider {
        Provider::GitHub | Provider::Gitea => {
            let url = github_repo_api_url(&h, "pulls");
            let gitea = h.provider == Provider::Gitea;
            let title = if gitea && draft {
                format!("WIP: {title}")
            } else {
                title
            };
            let res = github_request(
                &client,
                &cred,
                reqwest::Method::POST,
                &url,
                Some(json!({
                    "title": title,
                    "body": body,
                    "head": head,
                    "base": base,
                    "draft": draft && !gitea
                })),
            )
            .await?;
            let v = github_read_json(res, &h.host).await?;
            Ok(gh_map_provider_pr(&h, &v))
        }
        Provider::GitLab => {
            let title = if draft {
                format!("Draft: {title}")
            } else {
                title
            };
            let url = gitlab_project_url(&h, "merge_requests");
            let res = gl_request(
                &client,
                &cred,
                reqwest::Method::POST,
                &url,
                Some(json!({
                    "source_branch": head,
                    "target_branch": base,
                    "title": title,
                    "description": body
                })),
            )
            .await?;
            let v = gl_read_json(res, &h.host).await?;
            Ok(gl_map_mr(&v))
        }
        Provider::Bitbucket => {
            if draft {
                return Err(coded!(PrBitbucketNoDraft));
            }
            let api = bitbucket_api_base(&h.host)?;
            let url = format!(
                "{api}/repositories/{}/{}/pullrequests",
                h.owner, h.repo
            );
            let v = bb_post_json(
                &client,
                &cred,
                &url,
                &h.host,
                json!({
                    "title": title,
                    "description": body,
                    "source": { "branch": { "name": head } },
                    "destination": { "branch": { "name": base } }
                }),
            )
            .await?;
            Ok(bb_map_pr(&v))
        }
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

// Per-session avatar cache. Entries expire after 24h so long-running instances
// re-verify occasionally. `None` preserves "known to have no avatar" so we
// don't retry the API for those hashes every reload.
#[derive(Default)]
struct RepoAvatars {
    urls: HashSet<Arc<str>>,
    commits: HashMap<Box<str>, (Option<Arc<str>>, Instant)>,
}

impl RepoAvatars {
    fn insert(&mut self, hash: &str, url: Option<&str>, now: Instant) {
        if self.commits.len() >= MAX_CACHED_AVATARS {
            *self = Self::default();
        }
        let url = url.map(|url| match self.urls.get(url) {
            Some(known) => known.clone(),
            None => {
                let url: Arc<str> = url.into();
                self.urls.insert(url.clone());
                url
            }
        });
        self.commits.insert(hash.into(), (url, now));
    }
}

fn avatar_cache() -> &'static Mutex<HashMap<String, RepoAvatars>> {
    static CACHE: OnceLock<Mutex<HashMap<String, RepoAvatars>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

const MAX_CACHED_AVATARS: usize = 20_000;
const AVATAR_CACHE_TTL: Duration = Duration::from_secs(60 * 60 * 24);

#[tauri::command]
pub async fn resolve_repo_commit_avatars(
    path: String,
    hashes: Vec<String>,
) -> Result<Vec<CommitAvatarEntry>, String> {
    let p = repo_path(&path);
    if !p.is_dir() {
        return Err(coded!(PathNotFolder));
    }

    // Dedup hashes while partitioning into cached/missing.
    let mut seen = HashSet::new();
    let mut unique: Vec<String> = Vec::new();
    for raw in hashes {
        let t = raw.trim().to_string();
        if t.is_empty() {
            continue;
        }
        if seen.insert(t.clone()) {
            unique.push(t);
        }
        if unique.len() >= 220 {
            break;
        }
    }

    let mut cached: Vec<CommitAvatarEntry> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    let now = Instant::now();
    {
        let cache = avatar_cache().lock().map_err(|e| e.to_string())?;
        let known = cache.get(&path);
        for h in &unique {
            match known.and_then(|repo| repo.commits.get(h.as_str())) {
                Some((url, at)) if now.duration_since(*at) < AVATAR_CACHE_TTL => {
                    cached.push(CommitAvatarEntry {
                        hash: h.clone(),
                        author_avatar: url.as_deref().map(str::to_owned),
                    });
                }
                _ => missing.push(h.clone()),
            }
        }
    }

    if missing.is_empty() {
        return Ok(cached);
    }

    let remote = match parse_origin_url(&p) {
        Ok(h) => h,
        Err(_) => return Ok(cached),
    };
    let cred = match credential(&remote).await {
        Ok(c) => c,
        Err(_) => return Ok(cached),
    };
    let client = match http_client() {
        Ok(c) => c,
        Err(_) => return Ok(cached),
    };

    let fetched = match remote.provider {
        Provider::GitHub | Provider::Gitea => {
            resolve_unique_commit_avatars_github(&client, &cred, &remote, missing.clone()).await
        }
        Provider::Bitbucket => {
            resolve_unique_commit_avatars_bitbucket(&client, &cred, &remote, missing.clone()).await
        }
        Provider::GitLab | Provider::Unsupported => vec![],
    };

    // Record every hash we attempted (even those without an avatar) so we
    // don't spam the API on subsequent reloads.
    {
        let mut cache = avatar_cache().lock().map_err(|e| e.to_string())?;
        // Drop expired entries opportunistically to cap memory growth.
        cache.retain(|_, repo| {
            repo.commits.retain(|_, (_, at)| now.duration_since(*at) < AVATAR_CACHE_TTL);
            !repo.commits.is_empty()
        });
        let repo = cache.entry(path).or_default();
        let answered: HashSet<&str> = fetched.iter().map(|e| e.hash.as_str()).collect();
        for entry in &fetched {
            repo.insert(&entry.hash, entry.author_avatar.as_deref(), now);
        }
        for h in missing.iter().filter(|hash| !answered.contains(hash.as_str())) {
            repo.insert(h, None, now);
        }
    }

    let mut out = cached;
    out.extend(fetched);
    Ok(out)
}

pub fn provider_default_branch(provider: Provider, v: &Value) -> Option<String> {
    let raw = match provider {
        Provider::GitHub | Provider::Gitea | Provider::GitLab => str_or_empty(&v["default_branch"]),
        Provider::Bitbucket => str_or_empty(&v["mainbranch"]["name"]),
        Provider::Unsupported => String::new(),
    };
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn default_branch_cache() -> &'static Mutex<HashMap<String, (Option<String>, Instant)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Option<String>, Instant)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

const DEFAULT_BRANCH_CACHE_TTL: Duration = Duration::from_secs(60 * 60 * 6);

fn origin_head_ref(repo: &PathBuf) -> Option<String> {
    let raw = run_git(
        repo,
        &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    )
    .ok()?;
    let rest = raw.trim().strip_prefix("refs/remotes/")?;
    let tail = rest[rest.find('/')? + 1..].trim();
    (!tail.is_empty()).then(|| tail.to_string())
}

async fn fetch_default_branch(p: &PathBuf) -> Option<String> {
    let h = parse_origin_url(p).ok()?;
    let cred = credential(&h).await.ok()?;
    let client = http_client().ok()?;
    let value = match h.provider {
        Provider::GitHub | Provider::Gitea => {
            let url = format!("{}/repos/{}/{}", provider_api_base(&h), h.owner, h.repo);
            let res = github_request(&client, &cred, reqwest::Method::GET, &url, None)
                .await
                .ok()?;
            github_read_json(res, &h.host).await.ok()?
        }
        Provider::GitLab => {
            let url = format!(
                "{}/projects/{}",
                gitlab_api_base(&h.host),
                gitlab_project_id(&h)
            );
            let res = gl_request(&client, &cred, reqwest::Method::GET, &url, None)
                .await
                .ok()?;
            gl_read_json(res, &h.host).await.ok()?
        }
        Provider::Bitbucket => {
            let api = bitbucket_api_base(&h.host).ok()?;
            let url = format!(
                "{api}/repositories/{}/{}",
                h.owner, h.repo
            );
            let res = bitbucket_send_authed(&client, &url, &cred, &h.host).await.ok()?;
            bb_read_json(res, &h.host).await.ok()?
        }
        Provider::Unsupported => return None,
    };
    provider_default_branch(h.provider, &value)
}

#[tauri::command]
pub async fn pr_default_branch(path: String) -> Result<Option<String>, String> {
    let p = repo_path(&path);
    let key = p.to_string_lossy().to_string();
    let now = Instant::now();
    {
        let mut cache = default_branch_cache().lock().map_err(|e| e.to_string())?;
        cache.retain(|_, (_, at)| now.duration_since(*at) < DEFAULT_BRANCH_CACHE_TTL);
        if let Some((value, _)) = cache.get(&key) {
            return Ok(value.clone());
        }
    }

    let resolved = match fetch_default_branch(&p).await {
        Some(branch) => Some(branch),
        None => origin_head_ref(&p),
    };
    if let Ok(mut cache) = default_branch_cache().lock() {
        cache.insert(key, (resolved.clone(), now));
    }
    Ok(resolved)
}

#[derive(Serialize, Clone)]
pub struct PullRequestPage {
    pub items: Vec<PullRequest>,
    pub next_page: Option<u64>,
    #[serde(skip)]
    last_page: u64,
}

static PULL_REQUEST_PAGES: LazyLock<Revalidated<PullRequestPage>> = LazyLock::new(Default::default);

async fn list_page(client: &reqwest::Client, cred: &HttpsCredential, h: &RemoteHandle, page: u64, history: bool) -> Result<PullRequestPage, String> {
    match h.provider {
        Provider::GitHub | Provider::Gitea => {
            let state = if history { "closed" } else { "open" };
            let sort = if h.provider == Provider::Gitea { "recentupdate" } else { "updated" };
            let size = if history || h.provider == Provider::Gitea { 50 } else { 100 };
            let url = github_repo_api_url(h, &format!("pulls?state={state}&per_page={size}&limit={size}&page={page}&sort={sort}&direction=desc"));
            github_revalidated(client, cred, &url, &PULL_REQUEST_PAGES, async |res| {
                let linked = has_next_page(&res);
                let last_page = linked_last_page(&res).unwrap_or(0);
                let prs = github_read::<Vec<GhPullRequest>>(res, &h.host).await?;
                let more = linked || (h.provider == Provider::GitHub && prs.len() == size);
                let provider = h.provider.as_str();
                let items = prs.into_iter().map(|pr| PullRequest { provider: provider.to_string(), ..pr.0 }).collect();
                Ok(PullRequestPage { items, next_page: more.then_some(page + 1), last_page })
            })
            .await
        }
        Provider::GitLab => {
            let state = if history { "all" } else { "opened" };
            let url = gitlab_project_url(h, &format!("merge_requests?state={state}&order_by=updated_at&sort=desc&scope=all&per_page=50&page={page}"));
            let request = gl_builder(client, cred, reqwest::Method::GET, &url);
            revalidated(&PULL_REQUEST_PAGES, &url, request, "GitLab", |_| (), async |res| {
                let last_page = header_value(&res, "x-total-pages").unwrap_or(0);
                let val = gl_read_json(res, &h.host).await?;
                let arr = val.as_array().ok_or("Invalid merge request response")?;
                let next_page = (arr.len() == 50).then_some(page + 1);
                Ok(PullRequestPage { items: arr.iter().map(gl_map_mr).collect(), next_page, last_page })
            })
            .await
        }
        Provider::Bitbucket => {
            let state = if history { "state=MERGED&state=DECLINED&state=SUPERSEDED" } else { "state=OPEN" };
            let (items, more, last_page) = bb_list_page(client, cred, h, page, state).await?;
            Ok(PullRequestPage { items, next_page: more.then_some(page + 1), last_page })
        }
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

/// Explicit history pagination; no silent 500-entry cutoff or speculative requests.
#[tauri::command]
pub async fn pr_list_page(path: String, page: u64, history: bool) -> Result<PullRequestPage, String> {
    if page == 0 || page > 1_000_000 { return Err("Invalid page".into()); }
    let h = parse_origin_url(&repo_path(&path))?;
    let cred = credential(&h).await?;
    list_page(&http_client()?, &cred, &h, page, history).await
}

async fn open_pull_requests(client: &reqwest::Client, cred: &HttpsCredential, h: &RemoteHandle) -> Result<Vec<PullRequest>, String> {
    let first = list_page(client, cred, h, 1, false).await?;
    let (mut out, mut next, last) = (first.items, first.next_page, first.last_page);
    while let Some(page) = next {
        let ahead = |page| async move {
            match page <= last {
                true => Some(list_page(client, cred, h, page, false).await),
                false => None,
            }
        };
        let (a, b, c) = tokio::join!(list_page(client, cred, h, page, false), ahead(page + 1), ahead(page + 2));
        for result in [Some(a), b, c].into_iter().flatten() {
            if next.is_none() {
                break;
            }
            let result = result?;
            out.extend(result.items);
            next = result.next_page;
        }
    }
    Ok(out)
}

async fn open_and_recent_pull_requests(client: &reqwest::Client, cred: &HttpsCredential, h: &RemoteHandle) -> Result<Vec<PullRequest>, String> {
    let (mut out, recent) = tokio::try_join!(open_pull_requests(client, cred, h), list_page(client, cred, h, 1, true))?;
    let mut seen: std::collections::HashSet<u64> = out.iter().map(|pr| pr.number).collect();
    out.extend(recent.items.into_iter().filter(|pr| seen.insert(pr.number)));
    Ok(out)
}

#[tauri::command]
pub async fn pr_list(path: String) -> Result<Vec<PullRequest>, String> {
    let h = parse_origin_url(&repo_path(&path))?;
    let cred = credential(&h).await?;
    open_and_recent_pull_requests(&http_client()?, &cred, &h).await
}

#[tauri::command]
pub async fn pr_detail(path: String, number: u64) -> Result<PullRequestDetail, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    match h.provider {
        Provider::GitHub | Provider::Gitea => gh_detail(&client, &cred, &h, number).await,
        Provider::Bitbucket => bb_detail(&client, &cred, &h, number).await,
        Provider::GitLab => gl_detail(&client, &cred, &h, number).await,
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn pr_commits(path: String, number: u64) -> Result<Vec<PrCommit>, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    match h.provider {
        Provider::GitHub | Provider::Gitea => gh_commits(&client, &cred, &h, number).await,
        Provider::Bitbucket => bb_commits(&client, &cred, &h, number).await,
        Provider::GitLab => gl_commits(&client, &cred, &h, number).await,
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn pr_files(path: String, number: u64) -> Result<Vec<PrFile>, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    match h.provider {
        Provider::GitHub | Provider::Gitea => {
            let url = github_repo_api_url(&h, &format!("pulls/{number}/files"));
            let mut files = gh_files(&client, &cred, &h.host, &url).await?;
            if h.provider == Provider::Gitea {
                files.iter_mut().for_each(gitea_file_status);
            }
            Ok(files)
        }
        Provider::Bitbucket => bb_files(&client, &cred, &h, number).await,
        Provider::GitLab => gl_files(&client, &cred, &h, number).await,
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

/// Load the patch for a single PR file on demand. Combined with the
/// slimmed-down `pr_files` response (no embedded patches) this keeps the
/// initial PR open cheap — a 100-file PR previously shipped ~5-10 MB across
/// IPC, now it ships under 200 KB and the patch arrives only when needed.
#[tauri::command]
pub async fn pr_file_patch(
    path: String,
    number: u64,
    file: String,
    expected_head_sha: Option<String>,
    expected_base_sha: Option<String>,
) -> Result<Option<String>, String> {
    let expected = guards::patch_precondition(expected_head_sha.as_deref(), expected_base_sha.as_deref())?;
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if let Some(expected) = expected {
        if !matches!(h.provider, Provider::GitHub | Provider::Gitea) {
            return Err("Pinned PR patch reads currently require GitHub or Gitea comparison revisions".into());
        }
        let cred = credential(&h).await?;
        let client = http_client()?;
        let url = github_repo_api_url(&h, &format!("pulls/{number}"));
        if h.provider == Provider::Gitea {
            return gitea_file_patch(&client, &cred, &h.host, &url, &file, Some(&expected)).await;
        }
        return gh_pinned_file_patch(&client, &cred, &h.host, &url, &file, &expected).await;
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    match h.provider {
        Provider::GitHub => {
            let url = github_repo_api_url(&h, &format!("pulls/{number}/files"));
            gh_file_patch(&client, &cred, &h.host, &url, &file).await
        }
        Provider::Gitea => {
            let url = github_repo_api_url(&h, &format!("pulls/{number}"));
            gitea_file_patch(&client, &cred, &h.host, &url, &file, None).await
        }
        Provider::Bitbucket => bb_file_patch(&client, &cred, &h, number, &file).await,
        Provider::GitLab => gl_file_patch(&client, &cred, &h, number, &file).await,
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn pr_conversation(path: String, number: u64) -> Result<PrConversation, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    match h.provider {
        Provider::GitHub => gh_conversation(&client, &cred, &h, number).await,
        Provider::Gitea => {
            let repo_url = github_repo_api_url(&h, "");
            gitea_conversation(&client, &cred, &h.host, &repo_url, number).await
        }
        Provider::Bitbucket => bb_conversation(&client, &cred, &h, number).await,
        Provider::GitLab => gl_conversation(&client, &cred, &h, number).await,
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn pr_checks(path: String, number: u64) -> Result<Vec<PrCheck>, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    match h.provider {
        Provider::GitHub => {
            let head_sha = gh_detail(&client, &cred, &h, number).await?.head_sha;
            gh_checks(&client, &cred, &h, &head_sha).await
        }
        Provider::Gitea => {
            let head_sha = gh_detail(&client, &cred, &h, number).await?.head_sha;
            gh_legacy_commit_statuses(&client, &cred, &h, &head_sha).await
        }
        Provider::Bitbucket => bb_checks(&client, &cred, &h, number).await,
        Provider::GitLab => gl_checks(&client, &cred, &h, number).await,
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn repo_commit_checks(path: String) -> Result<RepoCommitChecks, String> {
    let p = repo_path(&path);
    if !is_hub_path(&path) && !p.is_dir() {
        return Err(coded!(PathNotFolder));
    }
    let h = parse_origin_url(&p)?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    let head_sha = if is_hub_path(&path) {
        // No clone in the hub: use the default branch tip.
        if h.provider != Provider::GitHub {
            return Err(github_only(Label::HubChecks));
        }
        let url = github_repo_api_url(&h, "commits/HEAD");
        // 409 = empty repository: nothing to check yet.
        let Some(sha) = gh_default_head(&client, &cred, &h.host, &url).await? else {
            return Ok(RepoCommitChecks { head_sha: String::new(), checks: vec![] });
        };
        sha
    } else {
        run_git_merged_output(&p, &["rev-parse", "HEAD"])?
            .trim()
            .to_string()
    };
    if head_sha.is_empty() {
        return Err(coded!(GitNoHeadCommit));
    }
    let checks = match h.provider {
        Provider::GitHub => {
            match gh_checks(&client, &cred, &h, &head_sha).await {
                Ok(c) => c,
                // 422 = commit not yet pushed; return empty without error
                Err(e) if e.contains("422") || e.contains("No commit found") => vec![],
                Err(e) => return Err(e),
            }
        }
        Provider::Gitea => match gh_legacy_commit_statuses(&client, &cred, &h, &head_sha).await {
            Ok(c) => c,
            Err(e) if e.contains("404") || e.contains("422") => vec![],
            Err(e) => return Err(e),
        },
        Provider::Bitbucket => bb_checks_for_commit(&client, &cred, &h, &head_sha).await?,
        Provider::GitLab => match gl_checks_for_commit(&client, &cred, &h, &head_sha).await {
            Ok(c) => c,
            Err(e) if e.contains("404") => vec![],
            Err(e) => return Err(e),
        },
        Provider::Unsupported => return Err(unsupported_provider_err(&h.host)),
    };
    Ok(RepoCommitChecks { head_sha, checks })
}

async fn gl_post_inline_comments(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
    comments: &[ReviewDraftComment],
) -> Result<(), String> {
    if comments.is_empty() {
        return Ok(());
    }
    let mr = gl_get_json(client, cred, h, &format!("merge_requests/{number}")).await?;
    let url = gitlab_project_url(h, &format!("merge_requests/{number}/discussions"));
    for comment in comments {
        let payload = match gl_discussion_position(&mr, &comment.path, comment.line) {
            Some(position) => json!({ "body": comment.body, "position": position }),
            None => json!({ "body": comment.body }),
        };
        let res = gl_request(client, cred, reqwest::Method::POST, &url, Some(payload)).await?;
        gl_read_json(res, &h.host).await?;
    }
    Ok(())
}

async fn bb_post_comment(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
    body: &str,
    file_path: Option<&str>,
    line: Option<u64>,
    parent: Option<&str>,
) -> Result<(), String> {
    let api = bitbucket_api_base(&h.host)?;
    let url = format!(
        "{api}/repositories/{}/{}/pullrequests/{number}/comments",
        h.owner, h.repo
    );
    bb_post_json(
        client,
        cred,
        &url,
        &h.host,
        bb_inline_comment_payload(body, file_path, line, parent),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn pr_add_comment(
    path: String,
    number: u64,
    body: String,
    in_reply_to: Option<String>,
    file_path: Option<String>,
    line: Option<u64>,
) -> Result<(), String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    let reply = in_reply_to.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let anchor = match (file_path.as_deref(), line) {
        (Some(fp), Some(l)) if !fp.trim().is_empty() => Some(ReviewDraftComment {
            path: fp.to_string(),
            line: l,
            body: body.clone(),
            side: None,
            start_line: None,
            start_side: None,
        }),
        _ => None,
    };
    match h.provider {
        Provider::GitHub => {
            if let Some(reply_id) = reply {
                let url = github_repo_api_url(
                    &h,
                    &format!("pulls/{number}/comments/{reply_id}/replies"),
                );
                let res = github_request(
                    &client,
                    &cred,
                    reqwest::Method::POST,
                    &url,
                    Some(json!({ "body": body })),
                )
                .await?;
                github_read_json(res, &h.host).await?;
                return Ok(());
            }
            if let Some(comment) = anchor {
                let url = github_repo_api_url(&h, &format!("pulls/{number}/reviews"));
                let payload = gh_review_payload("COMMENT", "", std::slice::from_ref(&comment));
                let res =
                    github_request(&client, &cred, reqwest::Method::POST, &url, Some(payload))
                        .await?;
                github_read_json(res, &h.host).await?;
                return Ok(());
            }
            let url = github_repo_api_url(&h, &format!("issues/{number}/comments"));
            let res = github_request(
                &client,
                &cred,
                reqwest::Method::POST,
                &url,
                Some(json!({ "body": body })),
            )
            .await?;
            github_read_json(res, &h.host).await?;
            Ok(())
        }
        Provider::Gitea => {
            if let Some(comment) = anchor {
                let url = github_repo_api_url(&h, &format!("pulls/{number}/reviews"));
                let payload = gitea_review_payload("COMMENT", "", std::slice::from_ref(&comment));
                let res =
                    github_request(&client, &cred, reqwest::Method::POST, &url, Some(payload))
                        .await?;
                github_read_json(res, &h.host).await?;
                return Ok(());
            }
            let url = github_repo_api_url(&h, &format!("issues/{number}/comments"));
            let res = github_request(
                &client,
                &cred,
                reqwest::Method::POST,
                &url,
                Some(json!({ "body": body })),
            )
            .await?;
            github_read_json(res, &h.host).await?;
            Ok(())
        }
        Provider::GitLab => {
            if let Some(discussion_id) = reply {
                let url = gitlab_project_url(
                    &h,
                    &format!("merge_requests/{number}/discussions/{discussion_id}/notes"),
                );
                let res = gl_request(
                    &client,
                    &cred,
                    reqwest::Method::POST,
                    &url,
                    Some(json!({ "body": body })),
                )
                .await?;
                gl_read_json(res, &h.host).await?;
                return Ok(());
            }
            if let Some(comment) = anchor {
                return gl_post_inline_comments(&client, &cred, &h, number, &[comment]).await;
            }
            let url = gitlab_project_url(&h, &format!("merge_requests/{number}/notes"));
            let res = gl_request(
                &client,
                &cred,
                reqwest::Method::POST,
                &url,
                Some(json!({ "body": body })),
            )
            .await?;
            gl_read_json(res, &h.host).await?;
            Ok(())
        }
        Provider::Bitbucket => {
            bb_post_comment(
                &client,
                &cred,
                &h,
                number,
                &body,
                anchor.as_ref().map(|c| c.path.as_str()),
                anchor.as_ref().map(|c| c.line),
                reply.as_deref(),
            )
            .await
        }
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn pr_submit_review(
    path: String,
    number: u64,
    event: String,
    body: String,
    comments: Option<Vec<ReviewDraftComment>>,
) -> Result<(), String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    let ev = event.to_uppercase();
    let drafts = comments.unwrap_or_default();
    for draft in &drafts {
        let valid_side = |side: Option<&str>| side.is_none_or(|s| matches!(s, "LEFT" | "RIGHT"));
        if draft.line == 0 || draft.path.trim().is_empty() || !valid_side(draft.side.as_deref())
            || !valid_side(draft.start_side.as_deref()) {
            return Err("Invalid review comment anchor".into());
        }
        if let Some(start) = draft.start_line {
            if h.provider != Provider::GitHub { return Err("Multiline review comments are currently supported only on GitHub".into()); }
            if start == 0 || start >= draft.line { return Err("Invalid multiline review range".into()); }
        }
    }
    match h.provider {
        Provider::GitHub | Provider::Gitea => {
            let url = github_repo_api_url(&h, &format!("pulls/{number}/reviews"));
            let payload = if h.provider == Provider::Gitea {
                gitea_review_payload(&ev, &body, &drafts)
            } else {
                gh_review_payload(&ev, &body, &drafts)
            };
            let res = github_request(&client, &cred, reqwest::Method::POST, &url, Some(payload))
                .await?;
            github_read_json(res, &h.host).await?;
            Ok(())
        }
        Provider::GitLab => {
            gl_post_inline_comments(&client, &cred, &h, number, &drafts).await?;
            let action = match ev.as_str() {
                "APPROVE" | "APPROVED" => Some("approve"),
                "UNAPPROVE" | "REQUEST_CHANGES" => Some("unapprove"),
                _ => None,
            };
            if !body.trim().is_empty() {
                let url = gitlab_project_url(&h, &format!("merge_requests/{number}/notes"));
                let res = gl_request(
                    &client,
                    &cred,
                    reqwest::Method::POST,
                    &url,
                    Some(json!({ "body": body })),
                )
                .await?;
                gl_read_json(res, &h.host).await?;
            }
            if let Some(action) = action {
                let url = gitlab_project_url(&h, &format!("merge_requests/{number}/{action}"));
                let res =
                    gl_request(&client, &cred, reqwest::Method::POST, &url, Some(json!({}))).await?;
                if res.status() != reqwest::StatusCode::NO_CONTENT {
                    gl_read_json(res, &h.host).await?;
                }
            }
            Ok(())
        }
        Provider::Bitbucket => {
            for comment in &drafts {
                bb_post_comment(
                    &client,
                    &cred,
                    &h,
                    number,
                    &comment.body,
                    Some(comment.path.as_str()),
                    Some(comment.line),
                    None,
                )
                .await?;
            }
            let endpoint = match ev.as_str() {
                "APPROVE" => "approve",
                "REQUEST_CHANGES" => "request-changes",
                _ => {
                    if !body.trim().is_empty() {
                        let api = bitbucket_api_base(&h.host)?;
                        let url = format!(
                            "{api}/repositories/{}/{}/pullrequests/{number}/comments",
                            h.owner, h.repo
                        );
                        bb_post_json(
                            &client,
                            &cred,
                            &url,
                            &h.host,
                            json!({ "content": { "raw": body } }),
                        )
                        .await?;
                    }
                    return Ok(());
                }
            };
            let api = bitbucket_api_base(&h.host)?;
            let url = format!(
                "{api}/repositories/{}/{}/pullrequests/{number}/{endpoint}",
                h.owner, h.repo
            );
            bb_post_json(&client, &cred, &url, &h.host, json!({})).await?;
            if !body.trim().is_empty() {
                let api = bitbucket_api_base(&h.host)?;
                let c_url = format!(
                    "{api}/repositories/{}/{}/pullrequests/{number}/comments",
                    h.owner, h.repo
                );
                bb_post_json(
                    &client,
                    &cred,
                    &c_url,
                    &h.host,
                    json!({ "content": { "raw": body } }),
                )
                .await?;
            }
            Ok(())
        }
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn pr_merge(
    path: String,
    number: u64,
    strategy: String,
    message: Option<String>,
    delete_source_branch: Option<bool>,
    expected_head_sha: Option<String>,
) -> Result<PrMergeResult, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let expected_head_sha = guards::merge_precondition(h.provider, expected_head_sha.as_deref())?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    let delete_source = delete_source_branch.unwrap_or(false);
    match h.provider {
        Provider::GitHub => {
            let gh_strat = match strategy.as_str() {
                "squash" => "squash",
                "rebase" => "rebase",
                _ => "merge",
            };
            let url = github_repo_api_url(&h, &format!("pulls/{number}/merge"));
            let mut body = json!({ "merge_method": gh_strat });
            if let Some(m) = message.filter(|s| !s.trim().is_empty()) {
                body["commit_message"] = Value::String(m);
            }
            let v = guards::send_merge_request(&client, &cred, h.provider, &h.host, &url, body, expected_head_sha.as_deref()).await?;
            Ok(PrMergeResult {
                sha: v["sha"].as_str().map(|s| s.to_string()),
                merged: v["merged"].as_bool().unwrap_or(false),
                message: v["message"].as_str().map(|s| s.to_string()),
            })
        }
        Provider::Gitea => {
            let do_strat = match strategy.as_str() {
                "squash" => "squash",
                "rebase" => "rebase",
                _ => "merge",
            };
            let url = github_repo_api_url(&h, &format!("pulls/{number}/merge"));
            let mut body = json!({ "Do": do_strat, "delete_branch_after_merge": delete_source });
            if let Some(m) = message.filter(|s| !s.trim().is_empty()) {
                body["MergeMessageField"] = Value::String(m);
            }
            let res =
                github_request(&client, &cred, reqwest::Method::POST, &url, Some(body)).await?;
            if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
                let status = res.status();
                let text = res.text().await.unwrap_or_default();
                return Err(format!("Gitea {status}: {}", text.trim()));
            }
            Ok(PrMergeResult {
                sha: None,
                merged: true,
                message: None,
            })
        }
        Provider::GitLab => {
            let url = gitlab_project_url(&h, &format!("merge_requests/{number}/merge"));
            let squash = strategy.as_str() == "squash";
            let mut body = json!({
                "squash": squash,
                "should_remove_source_branch": delete_source
            });
            if let Some(m) = message.filter(|s| !s.trim().is_empty()) {
                if squash {
                    body["squash_commit_message"] = Value::String(m);
                } else {
                    body["merge_commit_message"] = Value::String(m);
                }
            }
            let v = guards::send_merge_request(&client, &cred, h.provider, &h.host, &url, body, expected_head_sha.as_deref()).await?;
            let state = str_or_empty(&v["state"]).to_lowercase();
            Ok(PrMergeResult {
                sha: v["merge_commit_sha"]
                    .as_str()
                    .or_else(|| v["squash_commit_sha"].as_str())
                    .map(|s| s.to_string()),
                merged: state == "merged",
                message: v["merge_error"].as_str().map(|s| s.to_string()),
            })
        }
        Provider::Bitbucket => {
            let bb_strat = match strategy.as_str() {
                "squash" => "squash",
                "rebase" => "fast_forward",
                _ => "merge_commit",
            };
            let api = bitbucket_api_base(&h.host)?;
            let url = format!(
                "{api}/repositories/{}/{}/pullrequests/{number}/merge",
                h.owner, h.repo
            );
            let mut body = json!({ "merge_strategy": bb_strat, "close_source_branch": delete_source });
            if let Some(m) = message.filter(|s| !s.trim().is_empty()) {
                body["message"] = Value::String(m);
            }
            let v = bb_post_json(&client, &cred, &url, &h.host, body).await?;
            Ok(PrMergeResult {
                sha: v["merge_commit"]["hash"].as_str().map(|s| s.to_string()),
                merged: str_or_empty(&v["state"]).to_lowercase() == "merged",
                message: v["description"].as_str().map(|s| s.to_string()),
            })
        }
        Provider::Unsupported => Err(unsupported_provider_err(&h.host)),
    }
}

#[tauri::command]
pub async fn pr_checkout(path: String, number: u64) -> Result<PrCheckoutResult, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    let (ref_spec, local_branch) = match h.provider {
        Provider::GitHub | Provider::Gitea => (
            format!("pull/{number}/head"),
            format!("pr-{number}"),
        ),
        Provider::GitLab => (
            format!("merge-requests/{number}/head"),
            format!("mr-{number}"),
        ),
        Provider::Bitbucket => {
            let client = http_client()?;
            let cred = credential(&h).await?;
            let detail = bb_detail(&client, &cred, &h, number).await?;
            let src = detail.base.source_branch.clone();
            if src.is_empty() {
                return Err(coded!(PrBitbucketSourceBranch));
            }
            (src.clone(), format!("pr-{number}"))
        }
        Provider::Unsupported => return Err(unsupported_provider_err(&h.host)),
    };

    off_runtime(move || {
        run_git_merged_output(
            &p,
            &[
                "fetch",
                "origin",
                &format!("{ref_spec}:{local_branch}"),
            ],
        )
        .or_else(|e| {
            // branch may already exist; retry with force update
            if e.contains("already exists") || e.contains("rejected") {
                run_git_merged_output(
                    &p,
                    &[
                        "fetch",
                        "origin",
                        &format!("+{ref_spec}:{local_branch}"),
                    ],
                )
            } else {
                Err(e)
            }
        })?;
        run_git_merged_output(&p, &["checkout", &local_branch])?;
        Ok(PrCheckoutResult {
            branch: local_branch,
        })
    })
    .await
}

// ========= GitHub Actions – Workflow Runs =========

#[derive(Serialize, Clone)]
pub struct WorkflowRun {
    id: u64,
    name: String,
    status: String,
    conclusion: Option<String>,
    workflow_id: u64,
    head_branch: Option<String>,
    head_sha: String,
    run_number: u64,
    event: String,
    created_at: String,
    updated_at: String,
    html_url: String,
    run_started_at: Option<String>,
    actor_login: Option<String>,
    actor_avatar: Option<String>,
    display_title: Option<String>,
    run_attempt: Option<u64>,
    /// e.g. ".github/workflows/release.yml@refs/heads/main"
    workflow_path: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct WorkflowStep {
    name: String,
    status: String,
    conclusion: Option<String>,
    number: u64,
    started_at: Option<String>,
    completed_at: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct WorkflowJob {
    id: u64,
    run_id: u64,
    name: String,
    status: String,
    conclusion: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    html_url: Option<String>,
    steps: Vec<WorkflowStep>,
}

#[tauri::command]
pub async fn list_workflow_runs(path: String) -> Result<Vec<WorkflowRun>, String> {
    let p = repo_path(&path);
    if !is_hub_path(&path) && !p.is_dir() {
        return Err(coded!(PathNotFolder));
    }
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::WorkflowRuns));
    }
    let cred = credential(&h).await?;
    workflow_runs(&http_client()?, &cred, &h).await
}

static WORKFLOW_RUNS: LazyLock<Revalidated<Vec<WorkflowRun>>> = LazyLock::new(Default::default);

async fn workflow_runs(client: &reqwest::Client, cred: &HttpsCredential, h: &RemoteHandle) -> Result<Vec<WorkflowRun>, String> {
    let url = github_repo_api_url(h, "actions/runs?per_page=30");
    github_revalidated(client, cred, &url, &WORKFLOW_RUNS, async |res| Ok(gh_map_workflow_runs(&github_read_json(res, &h.host).await?))).await
}

fn gh_map_workflow_runs(v: &Value) -> Vec<WorkflowRun> {
    let runs = v["workflow_runs"].as_array().map(Vec::as_slice).unwrap_or_default();
    let mut out = Vec::with_capacity(runs.len());
    for r in runs {
        out.push(WorkflowRun {
            id: r["id"].as_u64().unwrap_or(0),
            name: str_or_empty(&r["name"]),
            status: str_or_empty(&r["status"]),
            conclusion: r["conclusion"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            workflow_id: r["workflow_id"].as_u64().unwrap_or(0),
            head_branch: r["head_branch"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            head_sha: str_or_empty(&r["head_sha"]),
            run_number: r["run_number"].as_u64().unwrap_or(0),
            event: str_or_empty(&r["event"]),
            created_at: str_or_empty(&r["created_at"]),
            updated_at: str_or_empty(&r["updated_at"]),
            html_url: str_or_empty(&r["html_url"]),
            run_started_at: r["run_started_at"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            actor_login: r["actor"]["login"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            actor_avatar: r["actor"]["avatar_url"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            display_title: r["display_title"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            run_attempt: r["run_attempt"].as_u64(),
            workflow_path: r["path"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
        });
    }
    out
}

#[tauri::command]
pub async fn get_workflow_jobs(path: String, run_id: u64) -> Result<Vec<WorkflowJob>, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::WorkflowJobs));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let url = github_repo_api_url(&h, &format!("actions/runs/{run_id}/jobs?per_page=100"));
    github_revalidated(&client, &cred, &url, &WORKFLOW_JOBS, async |res| Ok(gh_map_workflow_jobs(&github_read_json(res, &h.host).await?))).await
}

static WORKFLOW_JOBS: LazyLock<Revalidated<Vec<WorkflowJob>>> = LazyLock::new(Default::default);

fn gh_map_workflow_jobs(v: &Value) -> Vec<WorkflowJob> {
    let jobs = v["jobs"].as_array().map(Vec::as_slice).unwrap_or_default();
    let mut out = Vec::with_capacity(jobs.len());
    for j in jobs {
        let steps: Vec<WorkflowStep> = j["steps"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .map(|s| WorkflowStep {
                        name: str_or_empty(&s["name"]),
                        status: str_or_empty(&s["status"]),
                        conclusion: s["conclusion"]
                            .as_str()
                            .filter(|v| !v.is_empty())
                            .map(|v| v.to_string()),
                        number: s["number"].as_u64().unwrap_or(0),
                        started_at: s["started_at"]
                            .as_str()
                            .filter(|v| !v.is_empty())
                            .map(|v| v.to_string()),
                        completed_at: s["completed_at"]
                            .as_str()
                            .filter(|v| !v.is_empty())
                            .map(|v| v.to_string()),
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(WorkflowJob {
            id: j["id"].as_u64().unwrap_or(0),
            run_id: j["run_id"].as_u64().unwrap_or(0),
            name: str_or_empty(&j["name"]),
            status: str_or_empty(&j["status"]),
            conclusion: j["conclusion"]
                .as_str()
                .filter(|v| !v.is_empty())
                .map(|v| v.to_string()),
            started_at: j["started_at"]
                .as_str()
                .filter(|v| !v.is_empty())
                .map(|v| v.to_string()),
            completed_at: j["completed_at"]
                .as_str()
                .filter(|v| !v.is_empty())
                .map(|v| v.to_string()),
            html_url: j["html_url"]
                .as_str()
                .filter(|v| !v.is_empty())
                .map(|v| v.to_string()),
            steps,
        });
    }
    out
}

#[tauri::command]
pub async fn rerun_workflow(path: String, run_id: u64) -> Result<(), String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::Rerun));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let url = github_repo_api_url(&h, &format!("actions/runs/{run_id}/rerun"));
    let res =
        github_request(&client, &cred, reqwest::Method::POST, &url, Some(json!({}))).await?;
    if res.status().is_success() {
        Ok(())
    } else {
        let status = res.status();
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        Err(coded!(GithubRerunFailed, status = status, body = body.trim()))
    }
}

#[tauri::command]
pub async fn cancel_workflow(path: String, run_id: u64) -> Result<(), String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::CancelRun));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let url = github_repo_api_url(&h, &format!("actions/runs/{run_id}/cancel"));
    let res = github_request(&client, &cred, reqwest::Method::POST, &url, None).await?;
    if res.status().is_success() {
        Ok(())
    } else {
        let status = res.status();
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        Err(format!("Cancel failed ({status}): {}", body.trim()))
    }
}

// ========= GitHub Enterprise — Check Runs Re-run =========

/// Re-request (re-run) a single Check Run.
/// Works on github.com and GitHub Enterprise (any host treated as GitHub).
/// The API requires the "checks:write" permission on the token.
#[tauri::command]
pub async fn pr_rerun_check(path: String, check_run_id: String) -> Result<(), String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::CheckRunRerun));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let url = github_repo_api_url(&h, &format!("check-runs/{check_run_id}/rerequest"));
    let res =
        github_request(&client, &cred, reqwest::Method::POST, &url, Some(json!({}))).await?;
    let status = res.status();
    if status.is_success() || status == reqwest::StatusCode::NO_CONTENT {
        Ok(())
    } else {
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        Err(coded!(GithubRerunFailed, status = status, body = body.trim()))
    }
}

/// Re-request (re-run) all Check Runs belonging to a Check Suite.
#[tauri::command]
pub async fn pr_rerun_check_suite(path: String, suite_id: String) -> Result<(), String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::CheckSuiteRerun));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let url = github_repo_api_url(&h, &format!("check-suites/{suite_id}/rerequest"));
    let res =
        github_request(&client, &cred, reqwest::Method::POST, &url, Some(json!({}))).await?;
    let status = res.status();
    if status.is_success() || status == reqwest::StatusCode::NO_CONTENT {
        Ok(())
    } else {
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        Err(coded!(GithubRerunFailed, status = status, body = body.trim()))
    }
}

// ========= GitHub Enterprise — Check Run Annotations =========

#[derive(Serialize)]
pub struct CheckAnnotation {
    path: String,
    start_line: u64,
    end_line: u64,
    annotation_level: String,
    title: Option<String>,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_details: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    blob_href: Option<String>,
}

/// Fetch inline annotations for a specific Check Run.
/// Annotations are file-level comments produced by CI tools (ESLint, TypeScript,
/// test reporters, etc.) and displayed in the PR diff view on GitHub.
#[tauri::command]
pub async fn pr_check_annotations(
    path: String,
    check_run_id: String,
) -> Result<Vec<CheckAnnotation>, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::Annotations));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let mut out = Vec::new();
    for page in 1..=10u32 {
        let url = github_repo_api_url(
            &h,
            &format!("check-runs/{check_run_id}/annotations?per_page=100&page={page}"),
        );
        let res = github_request(&client, &cred, reqwest::Method::GET, &url, None).await?;
        let v = github_read_json(res, &h.host).await?;
        let arr = v.as_array().map(Vec::as_slice).unwrap_or_default();
        let len = arr.len();
        for a in arr {
            out.push(CheckAnnotation {
                path: str_or_empty(&a["path"]),
                start_line: a["start_line"].as_u64().unwrap_or(0),
                end_line: a["end_line"].as_u64().unwrap_or(0),
                annotation_level: str_or_empty(&a["annotation_level"]),
                title: a["title"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string()),
                message: str_or_empty(&a["message"]),
                raw_details: a["raw_details"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string()),
                blob_href: a["blob_href"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string()),
            });
        }
        if len < 100 {
            break;
        }
    }
    Ok(out)
}

// ========= GitHub Enterprise — Branch Protection =========

#[derive(Serialize)]
pub struct BranchProtection {
    required_status_checks: Vec<String>,
    required_approving_review_count: Option<u64>,
    dismiss_stale_reviews: bool,
    require_code_owner_reviews: bool,
    enforce_admins: bool,
    allow_force_pushes: bool,
    allow_deletions: bool,
}

/// Fetch branch protection rules for the given branch.
/// Returns an error when no rules are configured (HTTP 404) or the token
/// lacks sufficient access (HTTP 403).
#[tauri::command]
pub async fn pr_branch_protection(
    path: String,
    branch: String,
) -> Result<BranchProtection, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::BranchProtection));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let enc_branch = encode_uri_component(&branch);
    let url = github_repo_api_url(&h, &format!("branches/{enc_branch}/protection"));
    let res = github_request(&client, &cred, reqwest::Method::GET, &url, None).await?;
    if res.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(coded!(GithubNoBranchProtection, branch = branch));
    }
    let v = github_read_json(res, &h.host).await?;

    // GHE 2.x uses "contexts" (plain strings); GHE 3.x / github.com use "checks"
    // (objects with "context" key). We support both.
    let required_status_checks: Vec<String> = v["required_status_checks"]["checks"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|c| c["context"].as_str().map(|s| s.to_string()))
                .collect()
        })
        .or_else(|| {
            v["required_status_checks"]["contexts"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| c.as_str().map(|s| s.to_string()))
                        .collect()
                })
        })
        .unwrap_or_default();

    Ok(BranchProtection {
        required_status_checks,
        required_approving_review_count: v["required_pull_request_reviews"]
            ["required_approving_review_count"]
            .as_u64(),
        dismiss_stale_reviews: v["required_pull_request_reviews"]["dismiss_stale_reviews"]
            .as_bool()
            .unwrap_or(false),
        require_code_owner_reviews: v["required_pull_request_reviews"]
            ["require_code_owner_reviews"]
            .as_bool()
            .unwrap_or(false),
        enforce_admins: v["enforce_admins"]["enabled"].as_bool().unwrap_or(false),
        allow_force_pushes: v["allow_force_pushes"]["enabled"].as_bool().unwrap_or(false),
        allow_deletions: v["allow_deletions"]["enabled"].as_bool().unwrap_or(false),
    })
}

// ========= GitHub Enterprise — Auto-Merge (GraphQL) =========

pub(crate) fn github_graphql_endpoint(host: &str) -> String {
    let base = github_api_base(host);
    match base.strip_suffix("/api/v3") {
        Some(server) => format!("{server}/api/graphql"),
        None => format!("{base}/graphql"),
    }
}

/// Enable or disable GitHub auto-merge for a pull request.
///
/// - `enable = true` + `merge_method` ("merge" | "squash" | "rebase") → enable auto-merge.
/// - `enable = false` → disable auto-merge.
///
/// Requires the PR's `node_id` (GraphQL global ID) returned by `pr_detail`.
/// Needs the "pull_requests:write" scope on the Personal Access Token.
/// Available on github.com and GitHub Enterprise 3.1+.
#[tauri::command]
pub async fn pr_set_auto_merge(
    path: String,
    pr_node_id: String,
    enable: bool,
    merge_method: Option<String>,
) -> Result<(), String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::AutoMerge));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let gql_url = github_graphql_endpoint(&h.host);

    let query_body = if enable {
        let method_str = match merge_method.as_deref().unwrap_or("merge") {
            "squash" => "SQUASH",
            "rebase" => "REBASE",
            _ => "MERGE",
        };
        json!({
            "query": "mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { pullRequest { autoMergeRequest { mergeMethod } } } }",
            "variables": { "id": pr_node_id, "method": method_str }
        })
    } else {
        json!({
            "query": "mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { id } } }",
            "variables": { "id": pr_node_id }
        })
    };

    let res = client
        .post(&gql_url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "l8git")
        .header("Authorization", format!("Bearer {}", cred.password))
        .json(&query_body)
        .send()
        .await
        .map_err(|e| format!("GitHub GraphQL: {e}"))?;

    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let status = res.status();
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        return Err(format!("GitHub GraphQL {status}: {}", body.trim()));
    }

    let v: Value = res
        .json()
        .await
        .map_err(|e| format!("GitHub GraphQL: {e}"))?;
    if let Some(errors) = v["errors"].as_array() {
        if !errors.is_empty() {
            let msg = errors
                .iter()
                .filter_map(|e| e["message"].as_str())
                .collect::<Vec<_>>()
                .join("; ");
            return Err(coded!(GithubGraphqlError, message = msg));
        }
    }
    Ok(())
}

// ========= GitHub — Review Threads (GraphQL) =========

#[derive(Serialize)]
pub struct GhReviewThread {
    pub id: String,
    pub resolved: bool,
    pub comment_ids: Vec<String>,
}

pub fn gh_map_review_threads(v: &Value) -> Vec<GhReviewThread> {
    v["data"]["repository"]["pullRequest"]["reviewThreads"]["nodes"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|node| {
            let id = node["id"].as_str().filter(|s| !s.is_empty())?.to_string();
            let comment_ids = node["comments"]["nodes"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .filter_map(|c| {
                    c["databaseId"]
                        .as_u64()
                        .map(|n| n.to_string())
                        .or_else(|| c["databaseId"].as_str().map(|s| s.to_string()))
                })
                .filter(|s| !s.is_empty())
                .collect();
            Some(GhReviewThread {
                id,
                resolved: node["isResolved"].as_bool().unwrap_or(false),
                comment_ids,
            })
        })
        .collect()
}

async fn github_graphql(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    body: Value,
) -> Result<Value, String> {
    let res = client
        .post(github_graphql_endpoint(host))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "l8git")
        .header("Authorization", format!("Bearer {}", cred.password))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("GitHub GraphQL: {e}"))?;

    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        return Err(format!("GitHub GraphQL {status}: {}", text.trim()));
    }

    let v: Value = res
        .json()
        .await
        .map_err(|e| format!("GitHub GraphQL: {e}"))?;
    if let Some(errors) = v["errors"].as_array() {
        if !errors.is_empty() {
            let msg = errors
                .iter()
                .filter_map(|e| e["message"].as_str())
                .collect::<Vec<_>>()
                .join("; ");
            return Err(coded!(GithubGraphqlError, message = msg));
        }
    }
    Ok(v)
}

#[tauri::command]
pub async fn pr_review_threads(path: String, number: u64) -> Result<Vec<GhReviewThread>, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Ok(Vec::new());
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let body = json!({
        "query": "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { nodes { id isResolved comments(first: 100) { nodes { databaseId } } } } } } }",
        "variables": { "owner": h.owner, "name": h.repo, "number": number }
    });
    let v = github_graphql(&client, &cred, &h.host, body).await?;
    Ok(gh_map_review_threads(&v))
}

#[tauri::command]
pub async fn pr_resolve_thread(
    path: String,
    thread_id: String,
    resolved: bool,
) -> Result<(), String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::ResolveThreads));
    }
    let cred = credential(&h).await?;
    let client = http_client()?;
    let query = if resolved {
        "mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }"
    } else {
        "mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }"
    };
    github_graphql(
        &client,
        &cred,
        &h.host,
        json!({ "query": query, "variables": { "id": thread_id } }),
    )
    .await?;
    Ok(())
}

// ========= Workflow File I/O =========

/// Returns sorted list of .yml/.yaml filenames inside .github/workflows/
#[tauri::command]
pub async fn list_workflow_files(path: String) -> Result<Vec<String>, String> {
    off_runtime(move || list_workflow_files_blocking(path)).await
}

fn list_workflow_files_blocking(path: String) -> Result<Vec<String>, String> {
    let p = repo_path(&path);
    let dir = p.join(".github").join("workflows");
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    let mut files: Vec<String> = std::fs::read_dir(&dir)
        .map_err(|e| coded!(FolderReadFailed, error = e))?
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.ends_with(".yml") || n.ends_with(".yaml"))
        .collect();
    files.sort();
    Ok(files)
}

/// Read a workflow file from .github/workflows/<filename>
#[tauri::command]
pub async fn read_workflow_file(path: String, filename: String) -> Result<String, String> {
    off_runtime(move || read_workflow_file_blocking(path, filename)).await
}

fn read_workflow_file_blocking(path: String, filename: String) -> Result<String, String> {
    let p = repo_path(&path);
    let safe = std::path::Path::new(&filename)
        .file_name()
        .ok_or_else(|| coded!(FileNameInvalid))?
        .to_string_lossy()
        .to_string();
    if !safe.ends_with(".yml") && !safe.ends_with(".yaml") {
        return Err(coded!(WorkflowExtension));
    }
    let file_path = p.join(".github").join("workflows").join(&safe);
    std::fs::read_to_string(&file_path)
        .map_err(|e| coded!(FileReadFailed, error = e))
}

/// Write a workflow file back to .github/workflows/<filename>
#[tauri::command]
pub async fn save_workflow_file(path: String, filename: String, content: String) -> Result<(), String> {
    off_runtime(move || save_workflow_file_blocking(path, filename, content)).await
}

fn save_workflow_file_blocking(path: String, filename: String, content: String) -> Result<(), String> {
    let p = repo_path(&path);
    let safe = std::path::Path::new(&filename)
        .file_name()
        .ok_or_else(|| coded!(FileNameInvalid))?
        .to_string_lossy()
        .to_string();
    if !safe.ends_with(".yml") && !safe.ends_with(".yaml") {
        return Err(coded!(WorkflowExtension));
    }
    let file_path = p.join(".github").join("workflows").join(&safe);
    std::fs::write(&file_path, content)
        .map_err(|e| coded!(FileWriteFailed, error = e))
}

#[tauri::command]
pub async fn pr_provider_capabilities(path: String) -> Result<ProviderCapabilities, String> {
    off_runtime(move || pr_provider_capabilities_blocking(path)).await
}

fn pr_provider_capabilities_blocking(path: String) -> Result<ProviderCapabilities, String> {
    let p = repo_path(&path);
    let h = parse_origin_url(&p)?;
    if h.provider == Provider::Unsupported {
        return Err(unsupported_provider_err(&h.host));
    }
    Ok(provider_capabilities(h.provider, &h.host))
}

#[cfg(test)]
mod origin_url_tests {
    use super::*;

    fn origin_url(path: &PathBuf) -> Option<String> {
        remote_config(path).origin
    }

    #[test]
    fn origin_url_follows_config_changes_in_main_and_linked_checkouts() {
        let root = std::env::temp_dir().join(format!("l8git-origin-url-{}", std::process::id()));
        let main = root.join("main");
        std::fs::create_dir_all(&main).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(root.clone());
        let git = |args: &[&str]| {
            let out = crate::cmd::git_command().arg("-C").arg(&main).args(args).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "-q"]);
        assert_eq!(origin_url(&main), None);
        git(&["remote", "add", "origin", "https://github.com/a/one.git"]);
        assert_eq!(origin_url(&main).as_deref(), Some("https://github.com/a/one.git"));
        git(&["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "init"]);
        let linked = root.join("linked");
        git(&["worktree", "add", "-q", "--detach", linked.to_str().unwrap()]);
        assert_eq!(git_config_files(&linked).map(|[config, _]| config.canonicalize().unwrap()), Some(main.join(".git/config").canonicalize().unwrap()));
        assert_eq!(origin_url(&linked).as_deref(), Some("https://github.com/a/one.git"));
        git(&["remote", "set-url", "origin", "https://github.com/a/second.git"]);
        assert_eq!(origin_url(&main).as_deref(), Some("https://github.com/a/second.git"));
        assert_eq!(origin_url(&linked).as_deref(), Some("https://github.com/a/second.git"));
        assert_eq!(remote_config(&main).provider, None);
        git(&["config", "l8git.provider", "gitlab"]);
        assert_eq!(remote_config(&linked).provider.as_deref(), Some("gitlab"));
        assert!(parse_origin_url(&main).unwrap().provider == Provider::GitLab);
        git(&["config", "extensions.worktreeConfig", "true"]);
        let out = crate::cmd::git_command().arg("-C").arg(&linked).args(["config", "--worktree", "l8git.provider", "gitea"]).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(remote_config(&linked).provider.as_deref(), Some("gitea"));
        assert_eq!(remote_config(&main).provider.as_deref(), Some("gitlab"));
    }
}

#[cfg(test)]
mod avatar_tests {
    use super::http_fixture::{reply, Fixture};
    use super::*;

    fn sha(n: usize) -> String {
        format!("{n:040x}")
    }

    #[test]
    fn cached_avatars_share_their_urls_and_stay_bounded() {
        let mut repo = RepoAvatars::default();
        let now = Instant::now();
        for n in 0..MAX_CACHED_AVATARS {
            repo.insert(&sha(n), (n % 2 == 0).then_some("https://avatar/1"), now);
        }
        assert_eq!((repo.commits.len(), repo.urls.len()), (MAX_CACHED_AVATARS, 1));
        repo.insert("next", None, now);
        assert_eq!((repo.commits.len(), repo.urls.len()), (1, 0));
    }

    fn history(pushed_from: usize) -> Fixture {
        Fixture::start(move |line, _| {
            let query = line.split("/commits?sha=").nth(1).unwrap();
            let start = usize::from_str_radix(&query[..40], 16).unwrap();
            if start < pushed_from {
                return reply(404, "", "{}");
            }
            let commits = (start..start + 100)
                .map(|n| json!({
                    "sha": sha(n),
                    "commit": { "message": "ignored" },
                    "author": if n % 10 == 0 { Value::Null } else { json!({ "login": "x", "avatar_url": format!("avatar-{n}") }) },
                }))
                .collect::<Vec<_>>();
            reply(200, "", &json!(commits).to_string())
        })
    }

    async fn listed(server: &Fixture, count: usize) -> (Vec<CommitAvatarEntry>, Vec<String>) {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let cred = HttpsCredential { username: None, password: "fixture".into() };
        let mut missing = (0..count).map(sha).collect::<Vec<_>>();
        let url = format!("{}/commits", server.url);
        let found = listed_commit_avatars_github(&client, &cred, &url, &mut missing).await;
        (found, missing)
    }

    #[tokio::test]
    async fn bitbucket_history_needs_one_list_request_per_hundred_commits() {
        let server = Fixture::start(|line, _| {
            let start = usize::from_str_radix(&line.split("/commits/").nth(1).unwrap()[..40], 16).unwrap();
            let commits = (start..start + 100)
                .map(|n| match n % 10 {
                    0 => json!({ "hash": sha(n), "author": {} }),
                    _ => json!({ "hash": sha(n), "author": { "user": { "links": { "avatar": { "href": format!("avatar-{n}") } } } } }),
                })
                .collect::<Vec<_>>();
            reply(200, "", &json!({ "values": commits }).to_string())
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let cred = HttpsCredential { username: Some("user".into()), password: "fixture".into() };
        let mut missing = (0..220).map(sha).collect::<Vec<_>>();
        let url = format!("{}/commits", server.url);
        let found = listed_commit_avatars_bitbucket(&client, &cred, &url, "fixture", &mut missing).await;
        assert!(missing.is_empty());
        assert_eq!((found.len(), server.requests().len()), (220, 3));
        for entry in found {
            let n = usize::from_str_radix(&entry.hash, 16).unwrap();
            assert_eq!(entry.author_avatar, (n % 10 != 0).then(|| format!("avatar-{n}")));
        }
    }

    #[tokio::test]
    async fn linear_history_needs_one_list_request_per_hundred_commits() {
        let server = history(0);
        let (found, missing) = listed(&server, 220).await;
        assert!(missing.is_empty());
        assert_eq!(server.requests().len(), 3);
        assert_eq!(found.len(), 220);
        for entry in found {
            let n = usize::from_str_radix(&entry.hash, 16).unwrap();
            let expected = (n % 10 != 0).then(|| format!("avatar-{n}"));
            assert_eq!(entry.author_avatar, expected);
        }
    }

    #[tokio::test]
    async fn unpushed_commits_stay_missing_and_requests_stay_bounded() {
        let server = history(5);
        let (found, missing) = listed(&server, 100).await;
        assert_eq!(found.len() + missing.len(), 100);
        assert!((0..5).all(|n| missing.contains(&sha(n))));
        assert!(missing.len() < 20, "{} left", missing.len());
        assert!(server.requests().len() <= 7);
    }

    #[tokio::test]
    async fn a_couple_of_new_commits_keep_using_single_lookups() {
        let server = history(0);
        let (found, missing) = listed(&server, 2).await;
        assert!(found.is_empty());
        assert_eq!(missing.len(), 2);
        assert!(server.requests().is_empty());
    }
}
