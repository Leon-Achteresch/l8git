//! Provider-specific HTTP reads and response mapping. Shared IPC models live in the parent.
use super::*;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

pub fn gitlab_api_base(host: &str) -> String {
    format!("https://{}/api/v4", host.trim().trim_end_matches('/'))
}

pub fn gitlab_project_id(h: &RemoteHandle) -> String {
    encode_uri_component(&format!("{}/{}", h.owner, h.repo))
}

pub fn gitlab_project_url(h: &RemoteHandle, suffix: &str) -> String {
    format!(
        "{}/projects/{}/{}",
        gitlab_api_base(&h.host),
        gitlab_project_id(h),
        suffix.trim_start_matches('/')
    )
}

pub fn gitlab_auth_header(username: Option<&str>, token: &str) -> (&'static str, String) {
    let user = username.unwrap_or("").trim().to_ascii_lowercase();
    let token = token.trim().to_string();
    let use_bearer = user == "oauth2" || user == "bearer" || token.starts_with("gloas-");
    if use_bearer {
        ("Authorization", format!("Bearer {token}"))
    } else {
        ("PRIVATE-TOKEN", token)
    }
}

pub(super) fn gl_builder(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    method: reqwest::Method,
    url: &str,
) -> reqwest::RequestBuilder {
    let (header, value) = gitlab_auth_header(cred.username.as_deref(), &cred.password);
    client
        .request(method, url)
        .header("User-Agent", "l8git")
        .header("Accept", "application/json")
        .header(header, value)
}

pub(super) async fn gl_request(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    method: reqwest::Method,
    url: &str,
    body: Option<Value>,
) -> Result<reqwest::Response, String> {
    let mut req = gl_builder(client, cred, method, url);
    if let Some(b) = body {
        req = req.json(&b);
    }
    req.send().await.map_err(|e| format!("GitLab: {e}"))
}

pub(super) async fn gl_read_json(res: reqwest::Response, host: &str) -> Result<Value, String> {
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(coded!(ProviderSignInRequired, provider = "GitLab", host = host));
    }
    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let status = res.status();
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        let msg = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| {
                v["message"]
                    .as_str()
                    .map(|s| s.to_string())
                    .or_else(|| v["error"].as_str().map(|s| s.to_string()))
            })
            .unwrap_or_else(|| body.trim().to_string());
        return Err(format!("GitLab {status}: {msg}"));
    }
    res.json::<Value>().await.map_err(|e| format!("GitLab: {e}"))
}

pub(super) async fn gl_get_json(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    suffix: &str,
) -> Result<Value, String> {
    let url = gitlab_project_url(h, suffix);
    let res = gl_request(client, cred, reqwest::Method::GET, &url, None).await?;
    gl_read_json(res, &h.host).await
}

pub(super) async fn gl_list<T: Clone + Serialize>(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    list_url: &str,
    max_pages: u64,
    cache: &ListPages<T>,
    map: impl Fn(&Value) -> T,
) -> Result<Vec<T>, String> {
    let (map, last) = (&map, &AtomicU64::new(max_pages));
    let pages = fetch_pages(max_pages, |page| async move {
        if page > last.load(Relaxed) {
            return Ok((Vec::new(), false));
        }
        let url = format!("{list_url}?per_page={LIST_PAGE_SIZE}&page={page}");
        let count_pages = |res: &reqwest::Response| {
            last.fetch_min(header_value(res, "x-total-pages").unwrap_or(max_pages), Relaxed);
        };
        let request = gl_builder(client, cred, reqwest::Method::GET, &url);
        let (items, full) = revalidated(cache, &url, request, "GitLab", count_pages, async |res| {
            let items = into_array(gl_read_json(res, host).await?);
            Ok((items.iter().map(map).collect(), items.len() >= LIST_PAGE_SIZE))
        })
        .await?;
        Ok((items, full && page < last.load(Relaxed)))
    })
    .await?;
    Ok(pages.into_iter().flatten().collect())
}

pub(super) fn gl_user_name(v: &Value) -> String {
    first_non_empty(str_or_empty(&v["name"]), str_or_empty(&v["username"]))
}

pub fn gl_map_mr(v: &Value) -> PullRequest {
    let title = str_or_empty(&v["title"]);
    let title_lc = title.trim().to_lowercase();
    let is_draft = v["draft"]
        .as_bool()
        .or_else(|| v["work_in_progress"].as_bool())
        .unwrap_or_else(|| title_lc.starts_with("draft:") || title_lc.starts_with("wip:"));
    let state_raw = str_or_empty(&v["state"]).to_lowercase();
    let state = match state_raw.as_str() {
        "opened" | "open" | "locked" => {
            if is_draft {
                "draft".to_string()
            } else {
                "open".to_string()
            }
        }
        "merged" => "merged".to_string(),
        "closed" => "closed".to_string(),
        other => other.to_string(),
    };
    let labels = v["labels"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|l| {
                    l.as_str()
                        .map(|s| s.to_string())
                        .or_else(|| l["name"].as_str().map(|s| s.to_string()))
                })
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let reviewers = v["reviewers"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|r| Reviewer {
                    login: gl_user_name(r),
                    avatar: r["avatar_url"].as_str().map(|s| s.to_string()),
                })
                .collect()
        })
        .unwrap_or_default();
    let number = v["iid"]
        .as_u64()
        .or_else(|| v["number"].as_u64())
        .unwrap_or(0);
    PullRequest {
        number,
        title,
        state,
        is_draft,
        author: gl_user_name(&v["author"]),
        author_avatar: v["author"]["avatar_url"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        source_branch: str_or_empty(&v["source_branch"]),
        target_branch: str_or_empty(&v["target_branch"]),
        html_url: str_or_empty(&v["web_url"]),
        created_at: str_or_empty(&v["created_at"]),
        updated_at: str_or_empty(&v["updated_at"]),
        labels,
        reviewers,
        provider: Provider::GitLab.as_str().to_string(),
        node_id: None,
    }
}

pub fn gl_mergeable(v: &Value) -> Option<bool> {
    let detailed = str_or_empty(&v["detailed_merge_status"]).to_lowercase();
    if !detailed.is_empty() {
        return match detailed.as_str() {
            "mergeable" => Some(true),
            "checking" | "unchecked" | "preparing" | "ci_still_running" => None,
            _ => Some(false),
        };
    }
    match str_or_empty(&v["merge_status"]).to_lowercase().as_str() {
        "can_be_merged" => Some(true),
        "cannot_be_merged" | "cannot_be_merged_recheck" => Some(false),
        _ => None,
    }
}

pub fn gl_map_detail(v: &Value) -> PullRequestDetail {
    let base = gl_map_mr(v);
    PullRequestDetail {
        body_markdown: v["description"].as_str().unwrap_or("").to_string(),
        mergeable: gl_mergeable(v),
        merge_commit_sha: v["merge_commit_sha"]
            .as_str()
            .or_else(|| v["squash_commit_sha"].as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        head_sha: first_non_empty(
            str_or_empty(&v["sha"]),
            str_or_empty(&v["diff_refs"]["head_sha"]),
        ),
        auto_merge_method: if v["merge_when_pipeline_succeeds"].as_bool().unwrap_or(false) {
            Some(if v["squash"].as_bool().unwrap_or(false) {
                "squash".to_string()
            } else {
                "merge".to_string()
            })
        } else {
            None
        },
        base,
    }
}

pub fn gl_map_commit(v: &Value) -> PrCommit {
    let hash = str_or_empty(&v["id"]);
    let short_hash = first_non_empty(str_or_empty(&v["short_id"]), hash.chars().take(7).collect());
    PrCommit {
        hash,
        short_hash,
        author: str_or_empty(&v["author_name"]),
        email: str_or_empty(&v["author_email"]),
        date: first_non_empty(
            str_or_empty(&v["authored_date"]),
            str_or_empty(&v["created_at"]),
        ),
        subject: first_non_empty(
            str_or_empty(&v["title"]),
            v["message"]
                .as_str()
                .unwrap_or("")
                .lines()
                .next()
                .unwrap_or("")
                .to_string(),
        ),
        author_avatar: None,
    }
}

pub fn gl_diff_path(v: &Value) -> String {
    first_non_empty(str_or_empty(&v["new_path"]), str_or_empty(&v["old_path"]))
}

pub fn gl_diff_status(v: &Value) -> String {
    if v["new_file"].as_bool().unwrap_or(false) {
        "added".into()
    } else if v["deleted_file"].as_bool().unwrap_or(false) {
        "removed".into()
    } else if v["renamed_file"].as_bool().unwrap_or(false) {
        "renamed".into()
    } else {
        "modified".into()
    }
}

pub fn gl_diff_counts(diff: &str) -> (u64, u64) {
    let mut additions = 0u64;
    let mut deletions = 0u64;
    for line in diff.lines() {
        if line.starts_with("+++") || line.starts_with("---") {
            continue;
        }
        if line.starts_with('+') {
            additions += 1;
        } else if line.starts_with('-') {
            deletions += 1;
        }
    }
    (additions, deletions)
}

pub fn gl_diff_patch(v: &Value) -> String {
    let new_path = first_non_empty(str_or_empty(&v["new_path"]), str_or_empty(&v["old_path"]));
    let old_path = first_non_empty(str_or_empty(&v["old_path"]), new_path.clone());
    let is_new = v["new_file"].as_bool().unwrap_or(false);
    let is_deleted = v["deleted_file"].as_bool().unwrap_or(false);
    let left = if is_new {
        "/dev/null".to_string()
    } else {
        format!("a/{old_path}")
    };
    let right = if is_deleted {
        "/dev/null".to_string()
    } else {
        format!("b/{new_path}")
    };
    let body = v["diff"].as_str().unwrap_or("");
    let mut out = format!("diff --git a/{old_path} b/{new_path}\n--- {left}\n+++ {right}\n");
    out.push_str(body);
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

pub fn gl_map_file(v: &Value) -> PrFile {
    let (additions, deletions) = gl_diff_counts(v["diff"].as_str().unwrap_or(""));
    PrFile {
        raw_url: None,
        path: gl_diff_path(v),
        previous_path: v["old_path"].as_str().filter(|previous| !previous.is_empty() && *previous != gl_diff_path(v)).map(str::to_string),
        status: gl_diff_status(v),
        additions,
        deletions,
        patch: None,
    }
}

pub fn gl_map_note(v: &Value) -> Option<PrComment> {
    if v["system"].as_bool().unwrap_or(false) {
        return None;
    }
    let body = str_or_empty(&v["body"]);
    if body.trim().is_empty() {
        return None;
    }
    let position = &v["position"];
    let file_path = position["new_path"]
        .as_str()
        .or_else(|| position["old_path"].as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let line = position["new_line"].as_u64().or_else(|| position["old_line"].as_u64());
    let kind = if file_path.is_some() { "inline" } else { "issue" };
    Some(PrComment {
        id: v["id"]
            .as_u64()
            .map(|n| n.to_string())
            .unwrap_or_else(|| str_or_empty(&v["id"])),
        author: gl_user_name(&v["author"]),
        author_avatar: v["author"]["avatar_url"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        created_at: str_or_empty(&v["created_at"]),
        body,
        kind: kind.into(),
        file_path,
        line,
        in_reply_to: None,
        thread_id: None,
    })
}

pub fn gl_map_discussion(d: &Value) -> Vec<PrComment> {
    let discussion_id = d["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let mut out: Vec<PrComment> = Vec::new();
    let mut root: Option<String> = None;
    for note in d["notes"].as_array().into_iter().flatten() {
        let Some(mut c) = gl_map_note(note) else {
            continue;
        };
        c.thread_id = discussion_id.clone().or_else(|| Some(c.id.clone()));
        c.in_reply_to = root.clone();
        if root.is_none() {
            root = Some(c.id.clone());
        }
        out.push(c);
    }
    out
}

pub fn gl_discussion_position(mr: &Value, path: &str, line: u64) -> Option<Value> {
    let refs = &mr["diff_refs"];
    let base = refs["base_sha"].as_str().filter(|s| !s.is_empty())?;
    let head = refs["head_sha"].as_str().filter(|s| !s.is_empty())?;
    let start = refs["start_sha"].as_str().filter(|s| !s.is_empty())?;
    Some(json!({
        "base_sha": base,
        "head_sha": head,
        "start_sha": start,
        "position_type": "text",
        "new_path": path,
        "old_path": path,
        "new_line": line,
    }))
}

pub fn gl_approvals_to_reviews(v: &Value) -> Vec<PrReview> {
    let at = first_non_empty(str_or_empty(&v["updated_at"]), str_or_empty(&v["created_at"]));
    v["approved_by"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|entry| {
                    let user = if entry["user"].is_object() {
                        &entry["user"]
                    } else {
                        entry
                    };
                    PrReview {
                        id: format!("approval-{}", str_or_empty(&user["username"])),
                        author: gl_user_name(user),
                        author_avatar: user["avatar_url"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string()),
                        state: "APPROVED".into(),
                        submitted_at: at.clone(),
                        body: String::new(),
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn gl_status_to_check_state(raw: &str) -> (String, Option<String>) {
    match raw.trim().to_lowercase().as_str() {
        "success" | "passed" => ("completed".into(), Some("success".into())),
        "failed" => ("completed".into(), Some("failure".into())),
        "canceled" | "cancelled" | "canceling" => ("completed".into(), Some("cancelled".into())),
        "skipped" => ("completed".into(), Some("skipped".into())),
        "manual" => ("completed".into(), Some("action_required".into())),
        "running" => ("in_progress".into(), None),
        "created" | "pending" | "preparing" | "scheduled" | "waiting_for_resource"
        | "waiting_for_callback" => ("queued".into(), None),
        other => (other.to_string(), None),
    }
}

pub(super) fn gl_empty_check(name: String, status: String, conclusion: Option<String>, kind: &str) -> PrCheck {
    PrCheck {
        name,
        status,
        conclusion,
        html_url: None,
        details_url: None,
        ci_kind: Some(kind.to_string()),
        key: None,
        head_sha: None,
        started_at: None,
        completed_at: None,
        created_at: None,
        updated_at: None,
        description: None,
        output_title: None,
        output_summary: None,
        output_text: None,
        app_name: None,
        app_slug: None,
        check_suite_id: None,
        check_run_id: None,
        external_id: None,
        annotations_count: None,
        status_uuid: None,
    }
}

pub(super) fn opt_str(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(|s| s.to_string())
}

pub fn gl_pipeline_to_pr_check(v: &Value) -> PrCheck {
    let (status, conclusion) = gl_status_to_check_state(&str_or_empty(&v["status"]));
    let id = v["id"].as_u64();
    let name = match id {
        Some(n) => format!("Pipeline #{n}"),
        None => "Pipeline".to_string(),
    };
    let link = opt_str(&v["web_url"]);
    let mut check = gl_empty_check(name, status, conclusion, "gitlab_pipeline");
    check.html_url = link.clone();
    check.details_url = link;
    check.key = opt_str(&v["source"]);
    check.head_sha = opt_str(&v["sha"]);
    check.created_at = opt_str(&v["created_at"]);
    check.updated_at = opt_str(&v["updated_at"]);
    check.description = opt_str(&v["ref"]);
    check.check_suite_id = id.map(|n| n.to_string());
    check.app_name = Some("GitLab CI".into());
    check
}

pub fn gl_job_to_pr_check(v: &Value) -> PrCheck {
    let (status, conclusion) = gl_status_to_check_state(&str_or_empty(&v["status"]));
    let link = opt_str(&v["web_url"]);
    let mut check = gl_empty_check(str_or_empty(&v["name"]), status, conclusion, "gitlab_job");
    check.html_url = link.clone();
    check.details_url = link;
    check.key = opt_str(&v["stage"]);
    check.head_sha = opt_str(&v["commit"]["id"])
        .or_else(|| opt_str(&v["pipeline"]["sha"]));
    check.started_at = opt_str(&v["started_at"]);
    check.completed_at = opt_str(&v["finished_at"]);
    check.created_at = opt_str(&v["created_at"]);
    check.external_id = v["id"].as_u64().map(|n| n.to_string());
    check.check_suite_id = v["pipeline"]["id"].as_u64().map(|n| n.to_string());
    check.app_name = Some("GitLab CI".into());
    check
}

pub fn gl_commit_status_to_pr_check(v: &Value) -> PrCheck {
    let (status, conclusion) = gl_status_to_check_state(&str_or_empty(&v["status"]));
    let link = opt_str(&v["target_url"]);
    let name = first_non_empty(str_or_empty(&v["name"]), str_or_empty(&v["stage"]));
    let mut check = gl_empty_check(name, status, conclusion, "gitlab_commit_status");
    check.html_url = link.clone();
    check.details_url = link;
    check.key = opt_str(&v["stage"]);
    check.head_sha = opt_str(&v["sha"]);
    check.started_at = opt_str(&v["started_at"]);
    check.completed_at = opt_str(&v["finished_at"]);
    check.created_at = opt_str(&v["created_at"]);
    check.description = opt_str(&v["description"]);
    check.external_id = v["id"].as_u64().map(|n| n.to_string());
    check.app_name = Some("GitLab CI".into());
    check
}

pub(super) async fn gl_detail(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<PullRequestDetail, String> {
    let url = gitlab_project_url(h, &format!("merge_requests/{number}"));
    let request = gl_builder(client, cred, reqwest::Method::GET, &url);
    revalidated(&PR_DETAILS, &url, request, "GitLab", |_| (), async |res| Ok(gl_map_detail(&gl_read_json(res, &h.host).await?))).await
}

pub(super) async fn gl_commits(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<Vec<PrCommit>, String> {
    let url = gitlab_project_url(h, &format!("merge_requests/{number}/commits"));
    gl_list(client, cred, &h.host, &url, 20, &COMMIT_PAGES, gl_map_commit).await
}

const LIST_PAGE_SIZE: usize = 100;
const MAX_DIFF_PAGES: u64 = 20;

fn gl_cached_file(v: &Value) -> GhFile {
    let file = gl_map_file(v);
    GhFile {
        filename: Some(file.path),
        previous_filename: file.previous_path,
        status: Some(file.status),
        additions: Some(file.additions),
        deletions: Some(file.deletions),
        raw_url: None,
        patch: Some(gl_diff_patch(v)),
    }
}

async fn gl_diff_page(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    mr_url: &str,
    url: String,
) -> Result<(FilePage, u64), String> {
    let cached = file_cache().page(&url).filter(|page| page.etag.is_some());
    let mut request = gl_builder(client, cred, reqwest::Method::GET, &url);
    if let Some(etag) = cached.as_ref().and_then(|page| page.etag.as_deref()) {
        request = request.header(reqwest::header::IF_NONE_MATCH, etag);
    }
    let response = request.send().await.map_err(|e| format!("GitLab: {e}"))?;
    let last = header_value(&response, "x-total-pages").unwrap_or(MAX_DIFF_PAGES);
    if let Some(page) = cached.filter(|_| response.status() == StatusCode::NOT_MODIFIED) {
        return Ok((page, last));
    }
    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = gl_read_json(response, host).await?;
    let diffs = body.as_array().or_else(|| body["changes"].as_array());
    let files: Vec<_> = diffs.into_iter().flatten().map(gl_cached_file).collect();
    let more = files.len() >= LIST_PAGE_SIZE;
    let page = FilePage { url, etag, pins: None, more, files: Arc::new(files) };
    if !page.files.is_empty() {
        file_cache().store(mr_url, page.clone());
    }
    Ok((page, last))
}

fn diffs_url(mr_url: &str, page: u64) -> String {
    format!("{mr_url}/diffs?per_page={LIST_PAGE_SIZE}&page={page}")
}

fn is_rate_limit(error: &str) -> bool {
    error.contains("__PROVIDER_RATE_LIMIT__:")
}

pub(super) async fn gl_files(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<Vec<PrFile>, String> {
    gl_files_at(client, cred, &h.host, &gitlab_project_url(h, &format!("merge_requests/{number}"))).await
}

async fn gl_files_at(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    mr_url: &str,
) -> Result<Vec<PrFile>, String> {
    let last = &AtomicU64::new(MAX_DIFF_PAGES);
    let paged = fetch_pages(MAX_DIFF_PAGES, |number| async move {
        if number > last.load(Relaxed) {
            return Ok((Vec::new(), false));
        }
        let (page, total) = gl_diff_page(client, cred, host, mr_url, diffs_url(mr_url, number)).await?;
        last.fetch_min(total, Relaxed);
        let more = page.more && number < last.load(Relaxed);
        Ok((page.files.iter().map(GhFile::listed).collect::<Vec<_>>(), more))
    })
    .await;
    match paged {
        Ok(pages) => Ok(pages.into_iter().flatten().collect()),
        Err(error) if is_rate_limit(&error) => Err(error),
        Err(_) => {
            let (page, _) = gl_diff_page(client, cred, host, mr_url, format!("{mr_url}/changes")).await?;
            Ok(page.files.iter().map(GhFile::listed).collect())
        }
    }
}

pub(super) async fn gl_file_patch(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
    target_path: &str,
) -> Result<Option<String>, String> {
    let mr_url = gitlab_project_url(h, &format!("merge_requests/{number}"));
    gl_file_patch_at(client, cred, &h.host, &mr_url, target_path).await
}

async fn gl_file_patch_at(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    mr_url: &str,
    target_path: &str,
) -> Result<Option<String>, String> {
    let known = file_cache().page_with(mr_url, target_path);
    if let Some(known) = known {
        match gl_diff_page(client, cred, host, mr_url, known.url).await {
            Ok((page, _)) => {
                if let Some(patch) = page.patch(target_path) {
                    return Ok(Some(patch));
                }
            }
            Err(error) if is_rate_limit(&error) => return Err(error),
            Err(_) => {}
        }
    }
    let paged: Result<Option<String>, String> = async {
        for number in 1..=MAX_DIFF_PAGES {
            let (page, _) = gl_diff_page(client, cred, host, mr_url, diffs_url(mr_url, number)).await?;
            let patch = page.patch(target_path);
            if patch.is_some() || !page.more {
                return Ok(patch);
            }
        }
        Ok(None)
    }
    .await;
    match paged {
        Err(error) if !is_rate_limit(&error) => {
            let (page, _) = gl_diff_page(client, cred, host, mr_url, format!("{mr_url}/changes")).await?;
            Ok(page.patch(target_path))
        }
        known => known,
    }
}

pub(super) static DISCUSSION_PAGES: LazyLock<ListPages<Vec<PrComment>>> = LazyLock::new(Default::default);

pub(super) async fn gl_conversation(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<PrConversation, String> {
    let discussions_url = gitlab_project_url(h, &format!("merge_requests/{number}/discussions"));
    let approvals_suffix = format!("merge_requests/{number}/approvals");
    let (discussions, approvals) = tokio::join!(
        gl_list(client, cred, &h.host, &discussions_url, 10, &DISCUSSION_PAGES, gl_map_discussion),
        gl_get_json(client, cred, h, &approvals_suffix),
    );
    let mut comments: Vec<PrComment> = discussions?.into_iter().flatten().collect();
    comments.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    let reviews = match approvals {
        Ok(v) => gl_approvals_to_reviews(&v),
        Err(_) => Vec::new(),
    };
    Ok(PrConversation { comments, reviews })
}

pub(super) async fn gl_checks(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<Vec<PrCheck>, String> {
    let url = gitlab_project_url(h, &format!("merge_requests/{number}/pipelines"));
    let mut out = gl_list(client, cred, &h.host, &url, 1, &CHECK_PAGES, gl_pipeline_to_pr_check).await?;
    if let Some(latest) = out.first().and_then(|pipeline| pipeline.check_suite_id.clone()) {
        let url = gitlab_project_url(h, &format!("pipelines/{latest}/jobs"));
        if let Ok(jobs) = gl_list(client, cred, &h.host, &url, 2, &CHECK_PAGES, gl_job_to_pr_check).await {
            out.extend(jobs);
        }
    }
    Ok(out)
}

pub(super) async fn gl_checks_for_commit(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    sha: &str,
) -> Result<Vec<PrCheck>, String> {
    let enc = encode_uri_component(sha);
    let url = gitlab_project_url(h, &format!("repository/commits/{enc}/statuses"));
    gl_list(client, cred, &h.host, &url, 2, &CHECK_PAGES, gl_commit_status_to_pr_check).await
}

#[cfg(test)]
mod tests {
    use super::super::http_fixture::{reply, Fixture};
    use super::*;

    fn diffs(range: std::ops::Range<usize>, revision: u32) -> Vec<Value> {
        range
            .map(|n| {
                json!({
                    "old_path": format!("old{n}.txt"),
                    "new_path": format!("f{n}.txt"),
                    "renamed_file": true,
                    "diff": format!("@@ -1 +1 @@\n-a\n+b{n} r{revision}\n"),
                })
            })
            .collect()
    }

    fn server(revision: Arc<std::sync::atomic::AtomicU32>, with_etag: bool) -> Fixture {
        Fixture::start(move |line, headers| {
            let revision = revision.load(std::sync::atomic::Ordering::SeqCst);
            let etag = format!("w/\"{revision}\"");
            if with_etag && headers.to_ascii_lowercase().contains(&format!("if-none-match: {etag}")) {
                return reply(304, "X-Total-Pages: 3\r\n", "");
            }
            let page: usize = line.split("&page=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
            let body = json!(diffs((page - 1) * 100..(page * 100).min(250), revision)).to_string();
            let header = if with_etag { format!("ETag: {etag}\r\n") } else { String::new() };
            reply(200, &format!("X-Total-Pages: 3\r\n{header}"), &body)
        })
    }

    fn setup() -> (reqwest::Client, HttpsCredential) {
        (
            reqwest::Client::builder().no_proxy().build().unwrap(),
            HttpsCredential { username: None, password: "fixture".into() },
        )
    }

    #[tokio::test]
    async fn lists_stop_at_the_reported_last_page() {
        for (total, rows, requests) in [(Some(3), 300, 3), (Some(3), 250, 3), (Some(1), 100, 1), (None, 300, 4), (None, 40, 1)] {
            let server = Fixture::start(move |line, _| {
                let page: u64 = line.split("&page=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
                let header = total.map_or(String::new(), |total: u64| format!("X-Total-Pages: {total}\r\n"));
                reply(200, &header, &json!(((page - 1) * 100..(page * 100).min(rows)).collect::<Vec<_>>()).to_string())
            });
            let (client, cred) = setup();
            let url = format!("{}/rows", server.url);
            let found = gl_list(&client, &cred, "fixture", &url, 10, &ListPages::default(), |row| row.as_u64().unwrap()).await.unwrap();
            assert_eq!(found, (0..rows).collect::<Vec<_>>());
            assert_eq!(server.requests().len(), requests);
            let capped = gl_list(&client, &cred, "fixture", &url, 2, &ListPages::default(), |row| row.as_u64().unwrap()).await.unwrap();
            assert_eq!(capped.len() as u64, rows.min(200));
        }
    }

    #[tokio::test]
    async fn rows_on_a_new_page_are_found_while_earlier_pages_are_unchanged() {
        use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
        let rows = Arc::new(AtomicU64::new(100));
        let served = rows.clone();
        let server = Fixture::start(move |line, headers| {
            let page: u64 = line.split("&page=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
            let rows = served.load(SeqCst);
            let body = json!(((page - 1) * 100..(page * 100).min(rows)).collect::<Vec<_>>()).to_string();
            let answer = format!("X-Total-Pages: {}\r\nETag: \"{page}-{}\"\r\n", rows.div_ceil(100), body.len());
            match headers.contains(&format!("\"{page}-{}\"", body.len())) {
                true => reply(304, &answer, ""),
                false => reply(200, &answer, &body),
            }
        });
        let (client, cred) = setup();
        let (url, cache) = (format!("{}/rows", server.url), ListPages::default());
        for (total, requests) in [(100, 1), (100, 1), (101, 2), (101, 2), (99, 1)] {
            rows.store(total, SeqCst);
            let before = server.requests().len();
            let found = gl_list(&client, &cred, "fixture", &url, 10, &cache, |row| row.as_u64().unwrap()).await.unwrap();
            assert_eq!(found, (0..total).collect::<Vec<_>>());
            assert_eq!(server.requests().len() - before, requests, "{total}");
        }
    }

    #[tokio::test]
    async fn file_click_reads_only_the_page_that_lists_the_file() {
        for with_etag in [true, false] {
            let revision = Arc::new(std::sync::atomic::AtomicU32::new(1));
            let server = server(revision.clone(), with_etag);
            let (client, cred) = setup();
            let mr_url = format!("{}/merge_requests/1", server.url);
            let files = gl_files_at(&client, &cred, "fixture", &mr_url).await.unwrap();
            assert_eq!(files.len(), 250);
            assert_eq!((files[0].additions, files[0].deletions), (1, 1));
            assert_eq!(files[249].previous_path.as_deref(), Some("old249.txt"));
            assert!(files.iter().all(|file| file.patch.is_none()));
            assert_eq!(server.requests().len(), 3);

            let expected = |n: usize, revision| gl_diff_patch(&diffs(n..n + 1, revision)[0]);
            for (n, now) in [(230, 1), (0, 1), (230, 2)] {
                revision.store(now, std::sync::atomic::Ordering::SeqCst);
                let before = server.requests().len();
                let patch = gl_file_patch_at(&client, &cred, "fixture", &mr_url, &format!("f{n}.txt")).await.unwrap();
                assert_eq!(patch, Some(expected(n, now)));
                assert_eq!(server.requests().len() - before, 1);
            }
            assert_eq!(gl_file_patch_at(&client, &cred, "fixture", &mr_url, "gone.txt").await.unwrap(), None);
        }
    }

    #[tokio::test]
    async fn older_gitlab_without_diffs_endpoint_uses_changes() {
        let server = Fixture::start(|line, _| {
            if line.contains("/diffs") {
                return reply(404, "", "{}");
            }
            reply(200, "", &json!({ "changes": diffs(0..3, 1) }).to_string())
        });
        let (client, cred) = setup();
        let mr_url = format!("{}/merge_requests/1", server.url);
        assert_eq!(gl_files_at(&client, &cred, "fixture", &mr_url).await.unwrap().len(), 3);
        let patch = gl_file_patch_at(&client, &cred, "fixture", &mr_url, "f2.txt").await.unwrap();
        assert_eq!(patch, Some(gl_diff_patch(&diffs(2..3, 1)[0])));
        assert_eq!(server.requests().len(), 3);
    }

    #[tokio::test]
    async fn a_redirect_to_another_host_never_carries_the_token() {
        let token_seen = Arc::new(Mutex::new(Vec::new()));
        let seen = token_seen.clone();
        let other = Fixture::start(move |_, headers| {
            seen.lock().unwrap().push(headers.to_ascii_lowercase().contains("fixture"));
            reply(200, "", "{}")
        });
        let target = other.url.clone();
        let gitlab = Fixture::start(move |line, headers| match line.split(' ').nth(1).unwrap() {
            "/api/v4/away" => reply(302, &format!("Location: {target}/steal\r\n"), ""),
            "/api/v4/hop" => reply(302, "Location: /relay\r\n", ""),
            "/relay" => reply(307, &format!("Location: {target}/api/v4/steal\r\n"), ""),
            "/api/v4/renamed" => reply(301, "Location: /api/v4/project\r\n", ""),
            _ => reply(200, "", &json!({ "authed": headers.to_ascii_lowercase().contains("private-token: fixture") }).to_string()),
        });
        let client = http_client().unwrap();
        let (_, cred) = setup();
        for path in ["away", "hop"] {
            for method in [reqwest::Method::GET, reqwest::Method::POST] {
                let url = format!("{}/api/v4/{path}", gitlab.url);
                let response = gl_request(&client, &cred, method, &url, None).await.unwrap();
                assert!(response.status().is_redirection());
                assert!(gl_read_json(response, "fixture").await.is_err());
            }
        }
        assert!(other.requests().is_empty());
        let url = format!("{}/api/v4/renamed", gitlab.url);
        let response = gl_request(&client, &cred, reqwest::Method::GET, &url, None).await.unwrap();
        assert_eq!(gl_read_json(response, "fixture").await.unwrap()["authed"], json!(true));
        client.get(format!("{}/relay", gitlab.url)).send().await.unwrap();
        assert_eq!(*token_seen.lock().unwrap(), [false]);
    }

    #[tokio::test]
    async fn rate_limit_is_reported_without_a_second_download() {
        let server = Fixture::start(|_, _| reply(429, "Retry-After: 30\r\n", "{}"));
        let (client, cred) = setup();
        let mr_url = format!("{}/merge_requests/1", server.url);
        let error = gl_file_patch_at(&client, &cred, "fixture", &mr_url, "f.txt").await.unwrap_err();
        assert!(is_rate_limit(&error), "{error}");
        assert_eq!(server.requests().len(), 1);
    }
}
