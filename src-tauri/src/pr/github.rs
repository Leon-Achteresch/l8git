//! Provider-specific HTTP reads and response mapping. Shared IPC models live in the parent.
use super::*;

fn github_builder(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    method: reqwest::Method,
    url: &str,
) -> reqwest::RequestBuilder {
    client
        .request(method, url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "l8git")
        .header("Authorization", format!("Bearer {}", cred.password))
}

pub(super) async fn github_request(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    method: reqwest::Method,
    url: &str,
    body: Option<Value>,
) -> Result<reqwest::Response, String> {
    let mut req = github_builder(client, cred, method, url);
    if let Some(b) = body {
        req = req.json(&b);
    }
    req.send().await.map_err(|e| format!("GitHub: {e}"))
}

pub(super) async fn github_read_json(res: reqwest::Response, host: &str) -> Result<Value, String> {
    github_read(res, host).await
}

async fn github_read<T: serde::de::DeserializeOwned>(res: reqwest::Response, host: &str) -> Result<T, String> {
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(coded!(ProviderSignInRequired, provider = "GitHub", host = host));
    }
    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let status = res.status();
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        // Detect SAML SSO enforcement (GitHub Enterprise + github.com orgs with SAML)
        if status == reqwest::StatusCode::FORBIDDEN
            && (body.contains("SAML enforcement")
                || body.contains("saml_enforcement")
                || body.contains("organization SAML"))
        {
            return Err(coded!(ProviderGithubSaml, host = host));
        }
        return Err(format!("GitHub {status}: {}", body.trim()));
    }
    res.json::<T>().await.map_err(|e| format!("GitHub: {e}"))
}

pub fn gh_map_pr(v: &Value) -> PullRequest {
    let labels = v["labels"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|l| l["name"].as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let reviewers = v["requested_reviewers"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|r| Reviewer {
                    login: str_or_empty(&r["login"]),
                    avatar: r["avatar_url"].as_str().map(|s| s.to_string()),
                })
                .collect()
        })
        .unwrap_or_default();
    let is_draft = v["draft"].as_bool().unwrap_or(false);
    let merged = v["merged_at"].is_string();
    let state_raw = str_or_empty(&v["state"]);
    let state = if merged {
        "merged".to_string()
    } else if is_draft && state_raw == "open" {
        "draft".to_string()
    } else {
        state_raw
    };
    PullRequest {
        number: v["number"].as_u64().unwrap_or(0),
        title: str_or_empty(&v["title"]),
        state,
        is_draft,
        author: str_or_empty(&v["user"]["login"]),
        author_avatar: v["user"]["avatar_url"].as_str().map(|s| s.to_string()),
        source_branch: str_or_empty(&v["head"]["ref"]),
        target_branch: str_or_empty(&v["base"]["ref"]),
        html_url: str_or_empty(&v["html_url"]),
        created_at: str_or_empty(&v["created_at"]),
        updated_at: str_or_empty(&v["updated_at"]),
        labels,
        reviewers,
        provider: Provider::GitHub.as_str().to_string(),
        node_id: v["node_id"].as_str().filter(|s| !s.is_empty()).map(|s| s.to_string()),
    }
}

pub(super) async fn gh_detail(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<PullRequestDetail, String> {
    let url = github_repo_api_url(h, &format!("pulls/{number}"));
    let res = github_request(client, cred, reqwest::Method::GET, &url, None).await?;
    let v = github_read_json(res, &h.host).await?;
    let base = gh_map_pr(&v);
    Ok(PullRequestDetail {
        body_markdown: v["body"].as_str().unwrap_or("").to_string(),
        mergeable: v["mergeable"].as_bool(),
        merge_commit_sha: v["merge_commit_sha"].as_str().map(|s| s.to_string()),
        head_sha: str_or_empty(&v["head"]["sha"]),
        auto_merge_method: v["auto_merge"]["merge_method"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        base,
    })
}

pub(super) async fn gh_commits(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<Vec<PrCommit>, String> {
    let commits = fetch_pages(MAX_COMMIT_PAGES, |page| async move {
        let url = github_repo_api_url(
            h,
            &format!("pulls/{number}/commits?per_page=100&limit=100&page={page}"),
        );
        let res = github_request(client, cred, reqwest::Method::GET, &url, None).await?;
        let linked = has_next_page(&res);
        let commits = into_array(github_read_json(res, &h.host).await?);
        let more = linked || commits.len() >= 100;
        Ok((commits, more))
    })
    .await?;
    Ok(commits
        .into_iter()
        .flatten()
        .map(|c| {
            let hash = str_or_empty(&c["sha"]);
            PrCommit {
                short_hash: hash.chars().take(7).collect(),
                hash,
                author: str_or_empty(&c["commit"]["author"]["name"]),
                email: str_or_empty(&c["commit"]["author"]["email"]),
                date: str_or_empty(&c["commit"]["author"]["date"]),
                subject: c["commit"]["message"]
                    .as_str()
                    .unwrap_or("")
                    .lines()
                    .next()
                    .unwrap_or("")
                    .to_string(),
                author_avatar: c["author"]["avatar_url"].as_str().map(|s| s.to_string()),
            }
        })
        .collect())
}

pub(crate) fn has_next_page(response: &reqwest::Response) -> bool {
    response
        .headers()
        .get(reqwest::header::LINK)
        .and_then(|links| links.to_str().ok())
        .is_some_and(|links| links.contains("rel=\"next\""))
}

async fn fetch_pages<T, F: std::future::Future<Output = Result<(T, bool), String>>>(
    max_pages: u64,
    fetch: impl Fn(u64) -> F,
) -> Result<Vec<T>, String> {
    let (first, mut more) = fetch(1).await?;
    let mut pages = vec![first];
    let mut next = 2;
    while more && next <= max_pages {
        let (a, b, c) = tokio::join!(fetch(next), fetch(next + 1), fetch(next + 2));
        for page in [a, b, c].into_iter().take((max_pages + 1 - next) as usize) {
            if !more {
                break;
            }
            let (page, has_next) = page?;
            pages.push(page);
            more = has_next;
        }
        next += 3;
    }
    Ok(pages)
}

const MAX_COMMIT_PAGES: u64 = 20;
const MAX_FILE_PAGES: u64 = 20;
const FILES_PER_PAGE: usize = 100;
const FILE_CACHE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
pub(super) struct GhFile {
    pub(super) filename: Option<String>,
    pub(super) previous_filename: Option<String>,
    pub(super) status: Option<String>,
    pub(super) additions: Option<u64>,
    pub(super) deletions: Option<u64>,
    pub(super) raw_url: Option<String>,
    pub(super) patch: Option<String>,
}

impl GhFile {
    fn path(&self) -> &str {
        self.filename.as_deref().unwrap_or("")
    }

    pub(super) fn listed(&self) -> PrFile {
        // Patch payload intentionally omitted — fetched on demand.
        PrFile {
            raw_url: self.raw_url.clone(),
            path: self.path().to_owned(),
            previous_path: self.previous_filename.clone().filter(|previous| !previous.is_empty() && self.filename.as_ref() != Some(previous)),
            status: self.status.clone().unwrap_or_default(),
            additions: self.additions.unwrap_or(0),
            deletions: self.deletions.unwrap_or(0),
            patch: None,
        }
    }

    fn heap_bytes(&self) -> usize {
        [&self.filename, &self.previous_filename, &self.status, &self.raw_url, &self.patch]
            .into_iter()
            .flatten()
            .map(String::capacity)
            .sum::<usize>()
            + std::mem::size_of::<Self>()
    }
}

#[derive(Clone)]
pub(super) struct FilePage {
    pub(super) url: String,
    pub(super) etag: Option<String>,
    pub(super) pins: Option<guards::PatchPins>,
    pub(super) more: bool,
    pub(super) files: Arc<Vec<GhFile>>,
}

impl FilePage {
    pub(super) fn patch(&self, target_path: &str) -> Option<String> {
        self.files
            .iter()
            .find(|file| file.path() == target_path)
            .map(|file| file.patch.clone().unwrap_or_default())
    }
}

#[derive(Default)]
pub(super) struct FileCache {
    pages: Vec<(String, usize, FilePage)>,
    bytes: usize,
    used: Option<Instant>,
}

impl FileCache {
    pub(super) fn page(&self, url: &str) -> Option<FilePage> {
        self.pages.iter().find(|(_, _, page)| page.url == url).map(|(_, _, page)| page.clone())
    }

    pub(super) fn page_with(&self, files_url: &str, target_path: &str) -> Option<FilePage> {
        self.pages
            .iter()
            .find(|(owner, _, page)| owner == files_url && page.files.iter().any(|file| file.path() == target_path))
            .map(|(_, _, page)| page.clone())
    }

    fn remove(&mut self, at: usize) {
        self.bytes -= self.pages.remove(at).1;
    }

    pub(super) fn store(&mut self, files_url: &str, page: FilePage) {
        if let Some(at) = self.pages.iter().position(|(_, _, cached)| cached.url == page.url) {
            self.remove(at);
        }
        let bytes = page.files.iter().map(GhFile::heap_bytes).sum::<usize>();
        if bytes > FILE_CACHE_BYTES {
            return;
        }
        while self.bytes + bytes > FILE_CACHE_BYTES {
            let Some(at) = self.pages.iter().position(|(owner, _, _)| owner != files_url) else {
                return;
            };
            self.remove(at);
        }
        self.bytes += bytes;
        self.pages.push((files_url.to_string(), bytes, page));
        crate::cache_sweep::schedule();
    }
}

static FILE_CACHE: Mutex<FileCache> = Mutex::new(FileCache { pages: Vec::new(), bytes: 0, used: None });

pub(super) fn file_cache() -> std::sync::MutexGuard<'static, FileCache> {
    let mut cache = FILE_CACHE.lock().unwrap_or_else(|error| error.into_inner());
    cache.used = Some(Instant::now());
    cache
}

pub(super) fn sweep_file_cache() -> bool {
    let mut cache = FILE_CACHE.lock().unwrap_or_else(|error| error.into_inner());
    if cache.used.is_some_and(|used| used.elapsed() >= crate::cache_sweep::UNUSED_FOR) {
        *cache = FileCache::default();
    }
    !cache.pages.is_empty()
}

async fn gh_file_page(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    files_url: &str,
    page: u64,
) -> Result<FilePage, String> {
    let url = format!("{files_url}?per_page={FILES_PER_PAGE}&limit={FILES_PER_PAGE}&page={page}");
    let cached = file_cache().page(&url).filter(|page| page.etag.is_some());
    let mut request = github_builder(client, cred, reqwest::Method::GET, &url);
    if let Some(etag) = cached.as_ref().and_then(|page| page.etag.as_deref()) {
        request = request.header(reqwest::header::IF_NONE_MATCH, etag);
    }
    let response = request.send().await.map_err(|e| format!("GitHub: {e}"))?;
    if let Some(page) = cached.filter(|_| response.status() == StatusCode::NOT_MODIFIED) {
        return Ok(page);
    }
    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let linked = has_next_page(&response);
    let files = github_read::<Option<Vec<GhFile>>>(response, host).await?.unwrap_or_default();
    let more = linked || files.len() >= FILES_PER_PAGE;
    let page = FilePage { url, etag, pins: None, more, files: Arc::new(files) };
    if !page.files.is_empty() {
        file_cache().store(files_url, page.clone());
    }
    Ok(page)
}

pub(super) async fn gh_files(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    files_url: &str,
) -> Result<Vec<PrFile>, String> {
    let pages = fetch_pages(MAX_FILE_PAGES, |page| async move {
        let page = gh_file_page(client, cred, host, files_url, page).await?;
        let more = page.more;
        Ok((page, more))
    })
    .await?;
    Ok(pages.iter().flat_map(|page| page.files.iter().map(GhFile::listed)).collect())
}

async fn gh_page_with_file(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    files_url: &str,
    target_path: &str,
) -> Result<Option<FilePage>, String> {
    let has_target = |page: &FilePage| page.files.iter().any(|file| file.path() == target_path);
    let known = file_cache().page_with(files_url, target_path).filter(|page| page.etag.is_some());
    if let Some(number) = known.and_then(|page| page.url.rsplit_once("&page=")?.1.parse().ok()) {
        let page = gh_file_page(client, cred, host, files_url, number).await?;
        if has_target(&page) {
            return Ok(Some(page));
        }
    }
    for number in 1..=MAX_FILE_PAGES {
        let page = gh_file_page(client, cred, host, files_url, number).await?;
        if has_target(&page) {
            return Ok(Some(page));
        }
        if !page.more {
            break;
        }
    }
    Ok(None)
}

pub(super) async fn gh_file_patch(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    files_url: &str,
    target_path: &str,
) -> Result<Option<String>, String> {
    let page = gh_page_with_file(client, cred, host, files_url, target_path).await?;
    Ok(page.and_then(|page| page.patch(target_path)))
}

pub(super) async fn gh_pinned_file_patch(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    pull_url: &str,
    target_path: &str,
    expected: &guards::PatchPins,
) -> Result<Option<String>, String> {
    let files_url = format!("{pull_url}/files");
    let revisions = || guards::read_github_patch_pins(client, cred, host, pull_url);
    let reviewed = file_cache()
        .page_with(&files_url, target_path)
        .filter(|page| page.pins.as_ref() == Some(expected));
    if let Some(page) = reviewed {
        guards::require_current(expected, revisions().await?)?;
        return Ok(page.patch(target_path));
    }
    let page = guards::with_pinned_patch(expected, revisions, || {
        gh_page_with_file(client, cred, host, &files_url, target_path)
    })
    .await?;
    let patch = page.as_ref().and_then(|page| page.patch(target_path));
    if let Some(page) = page {
        file_cache().store(&files_url, FilePage { pins: Some(expected.clone()), ..page });
    }
    Ok(patch)
}

pub fn gh_map_review_comment(c: &Value) -> PrComment {
    let id = c["id"].as_u64().map(|n| n.to_string()).unwrap_or_default();
    let in_reply_to = c["in_reply_to_id"]
        .as_u64()
        .map(|n| n.to_string())
        .filter(|s| !s.is_empty());
    let thread_id = in_reply_to
        .clone()
        .or_else(|| Some(id.clone()))
        .filter(|s| !s.is_empty());
    PrComment {
        id,
        author: str_or_empty(&c["user"]["login"]),
        author_avatar: c["user"]["avatar_url"].as_str().map(|s| s.to_string()),
        created_at: str_or_empty(&c["created_at"]),
        body: str_or_empty(&c["body"]),
        kind: "inline".into(),
        file_path: c["path"].as_str().map(|s| s.to_string()),
        line: c["line"].as_u64().or_else(|| c["original_line"].as_u64()),
        in_reply_to,
        thread_id,
    }
}

pub fn gh_review_payload(event: &str, body: &str, comments: &[ReviewDraftComment]) -> Value {
    let mapped: Vec<Value> = comments
        .iter()
        .map(|c| {
            let mut value = json!({
                "path": c.path,
                "line": c.line,
                "side": c.side.clone().unwrap_or_else(|| "RIGHT".to_string()),
                "body": c.body,
            });
            if let Some(start) = c.start_line {
                value["start_line"] = json!(start);
                value["start_side"] = json!(c
                    .start_side
                    .as_deref()
                    .or(c.side.as_deref())
                    .unwrap_or("RIGHT"));
            }
            value
        })
        .collect();
    if mapped.is_empty() {
        json!({ "event": event, "body": body })
    } else {
        json!({ "event": event, "body": body, "comments": mapped })
    }
}

pub fn gitea_review_payload(event: &str, body: &str, comments: &[ReviewDraftComment]) -> Value {
    let mapped: Vec<Value> = comments
        .iter()
        .map(|c| {
            json!({
                "path": c.path,
                "body": c.body,
                "new_position": c.line,
            })
        })
        .collect();
    let event = if event == "APPROVE" { "APPROVED" } else { event };
    if mapped.is_empty() {
        json!({ "event": event, "body": body })
    } else {
        json!({ "event": event, "body": body, "comments": mapped })
    }
}

pub(super) async fn gh_conversation(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<PrConversation, String> {
    let issue_url = github_repo_api_url(
        h,
        &format!("issues/{number}/comments?per_page=100"),
    );
    let review_comments_url = github_repo_api_url(
        h,
        &format!("pulls/{number}/comments?per_page=100"),
    );
    let reviews_url = github_repo_api_url(
        h,
        &format!("pulls/{number}/reviews?per_page=100"),
    );

    let fetch = |url: String| async move {
        let res = github_request(client, cred, reqwest::Method::GET, &url, None).await?;
        github_read_json(res, &h.host).await
    };
    let (issue_v, rc_v, rv_v) =
        tokio::join!(fetch(issue_url), fetch(review_comments_url), fetch(reviews_url));
    let (issue_v, rc_v, rv_v) = (issue_v?, rc_v?, rv_v?);

    let mut comments = Vec::new();
    for c in issue_v.as_array().map(Vec::as_slice).unwrap_or_default() {
        comments.push(PrComment {
            id: c["id"].as_u64().map(|n| n.to_string()).unwrap_or_default(),
            author: str_or_empty(&c["user"]["login"]),
            author_avatar: c["user"]["avatar_url"].as_str().map(|s| s.to_string()),
            created_at: str_or_empty(&c["created_at"]),
            body: str_or_empty(&c["body"]),
            kind: "issue".into(),
            file_path: None,
            line: None,
            in_reply_to: None,
            thread_id: None,
        });
    }
    for c in rc_v.as_array().map(Vec::as_slice).unwrap_or_default() {
        comments.push(gh_map_review_comment(c));
    }

    let mut reviews = Vec::new();
    for r in rv_v.as_array().map(Vec::as_slice).unwrap_or_default() {
        reviews.push(PrReview {
            id: r["id"].as_u64().map(|n| n.to_string()).unwrap_or_default(),
            author: str_or_empty(&r["user"]["login"]),
            author_avatar: r["user"]["avatar_url"].as_str().map(|s| s.to_string()),
            state: str_or_empty(&r["state"]),
            submitted_at: str_or_empty(&r["submitted_at"]),
            body: str_or_empty(&r["body"]),
        });
    }

    Ok(PrConversation { comments, reviews })
}

pub(super) async fn gh_legacy_commit_statuses(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    head_sha: &str,
) -> Result<Vec<PrCheck>, String> {
    let url = github_repo_api_url(h, &format!("commits/{head_sha}/status"));
    let res = github_request(client, cred, reqwest::Method::GET, &url, None).await?;
    let v = github_read_json(res, &h.host).await?;
    let mut out = Vec::new();
    for s in v["statuses"].as_array().map(Vec::as_slice).unwrap_or_default() {
        let ctx = str_or_empty(&s["context"]);
        if ctx.is_empty() {
            continue;
        }
        let st = str_or_empty(&s["state"]);
        let target = s["target_url"]
            .as_str()
            .filter(|u| !u.is_empty())
            .map(|u| u.to_string());
        let ext = s["id"]
            .as_i64()
            .map(|n| n.to_string())
            .or_else(|| s["id"].as_u64().map(|n| n.to_string()));
        out.push(PrCheck {
            name: ctx,
            status: st.clone(),
            conclusion: Some(st),
            html_url: target.clone(),
            details_url: target,
            ci_kind: Some("github_legacy_status".into()),
            key: None,
            head_sha: Some(head_sha.to_string()),
            started_at: None,
            completed_at: None,
            created_at: s["created_at"].as_str().map(|x| x.to_string()),
            updated_at: s["updated_at"].as_str().map(|x| x.to_string()),
            description: s["description"].as_str().map(|x| x.to_string()),
            output_title: None,
            output_summary: None,
            output_text: None,
            app_name: None,
            app_slug: None,
            check_suite_id: None,
            check_run_id: None,
            external_id: ext,
            annotations_count: None,
            status_uuid: None,
        });
    }
    Ok(out)
}

pub(super) async fn gh_checks(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    head_sha: &str,
) -> Result<Vec<PrCheck>, String> {
    let mut out = Vec::new();
    for page in 1..=40u32 {
        let url = github_repo_api_url(
            h,
            &format!("commits/{head_sha}/check-runs?per_page=100&page={page}"),
        );
        let res = github_request(client, cred, reqwest::Method::GET, &url, None).await?;
        let v = github_read_json(res, &h.host).await?;
        let arr = v["check_runs"].as_array().map(Vec::as_slice).unwrap_or_default();
        let page_len = arr.len();
        for c in arr {
            let outv = &c["output"];
            let text_raw = outv["text"].as_str().unwrap_or("");
            let output_text = if text_raw.is_empty() {
                None
            } else {
                Some(trunc_chars(text_raw, 80_000))
            };
            let ann = outv["annotations_count"].as_u64();
            let suite_id = c
                .get("check_suite")
                .and_then(|cs| cs.get("id"))
                .and_then(|id| id.as_u64().map(|n| n.to_string()).or_else(|| id.as_i64().map(|n| n.to_string())));
            let run_id = c["id"]
                .as_u64()
                .map(|n| n.to_string())
                .or_else(|| c["id"].as_i64().map(|n| n.to_string()));
            out.push(PrCheck {
                name: str_or_empty(&c["name"]),
                status: str_or_empty(&c["status"]),
                conclusion: c["conclusion"].as_str().map(|s| s.to_string()),
                html_url: c["html_url"].as_str().map(|s| s.to_string()),
                details_url: c["details_url"]
                    .as_str()
                    .filter(|u| !u.is_empty())
                    .map(|s| s.to_string()),
                ci_kind: Some("github_check_run".into()),
                key: None,
                head_sha: c["head_sha"].as_str().map(|s| s.to_string()),
                started_at: c["started_at"].as_str().map(|s| s.to_string()),
                completed_at: c["completed_at"].as_str().map(|s| s.to_string()),
                created_at: None,
                updated_at: None,
                description: None,
                output_title: outv["title"]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .map(|s| s.to_string()),
                output_summary: outv["summary"]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .map(|s| s.to_string()),
                output_text,
                app_name: c["app"]["name"]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .map(|s| s.to_string()),
                app_slug: c["app"]["slug"]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .map(|s| s.to_string()),
                check_suite_id: suite_id,
                check_run_id: run_id,
                external_id: c["external_id"]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .map(|s| s.to_string()),
                annotations_count: ann,
                status_uuid: None,
            });
        }
        if page_len < 100 {
            break;
        }
    }
    if let Ok(mut legacy) = gh_legacy_commit_statuses(client, cred, h, head_sha).await {
        out.append(&mut legacy);
    }
    Ok(out)
}

// ---------- Bitbucket mapping ----------

#[cfg(test)]
mod tests {
    use super::super::http_fixture::{reply, Fixture};
    use super::*;

    const BASE: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn head(revision: u32) -> String {
        format!("{revision:040x}")
    }

    fn pr_server(revision: Arc<std::sync::atomic::AtomicU32>, with_etag: bool) -> Fixture {
        Fixture::start(move |line, headers| {
            let revision = revision.load(std::sync::atomic::Ordering::SeqCst);
            if !line.contains("/files") {
                return reply(200, "", &json!({ "head": { "sha": head(revision) }, "base": { "sha": BASE } }).to_string());
            }
            let etag = format!("W/\"{revision}\"");
            if headers.to_ascii_lowercase().contains(&format!("if-none-match: {}", etag.to_ascii_lowercase())) {
                return reply(304, "", "");
            }
            let page: usize = line.split("&page=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
            let files = (0..150usize)
                .skip((page - 1) * 100)
                .take(100)
                .map(|n| json!({ "filename": format!("f{n}.txt"), "previous_filename": format!("f{n}.txt"), "status": "modified", "additions": n, "deletions": 1, "raw_url": "raw", "patch": format!("patch {n} r{revision}"), "extra": { "ignored": [1, 2] } }))
                .collect::<Vec<_>>();
            let header = if with_etag { format!("ETag: {etag}\r\n") } else { String::new() };
            reply(200, &header, &json!(files).to_string())
        })
    }

    fn setup() -> (reqwest::Client, HttpsCredential) {
        (
            reqwest::Client::builder().no_proxy().build().unwrap(),
            HttpsCredential { username: None, password: "fixture".into() },
        )
    }

    #[tokio::test]
    async fn listing_files_makes_later_patch_reads_conditional() {
        let revision = Arc::new(std::sync::atomic::AtomicU32::new(1));
        let server = pr_server(revision.clone(), true);
        let (client, cred) = setup();
        let files_url = format!("{}/pulls/1/files", server.url);
        let files = gh_files(&client, &cred, "fixture", &files_url).await.unwrap();
        assert_eq!(files.len(), 150);
        assert_eq!((files[149].path.as_str(), files[149].additions, files[149].status.as_str()), ("f149.txt", 149, "modified"));
        assert!(files.iter().all(|file| file.patch.is_none() && file.previous_path.is_none()));

        let before = server.requests().len();
        for n in [0, 120, 120] {
            let patch = gh_file_patch(&client, &cred, "fixture", &files_url, &format!("f{n}.txt")).await.unwrap();
            assert_eq!(patch.unwrap(), format!("patch {n} r1"));
        }
        assert_eq!(server.requests().len() - before, 3);

        revision.store(2, std::sync::atomic::Ordering::SeqCst);
        let patch = gh_file_patch(&client, &cred, "fixture", &files_url, "f120.txt").await.unwrap();
        assert_eq!(patch.unwrap(), "patch 120 r2");
        assert_eq!(gh_file_patch(&client, &cred, "fixture", &files_url, "missing").await.unwrap(), None);
    }

    #[tokio::test]
    async fn gitea_lists_every_page_and_small_requests_need_one_read() {
        let server = Fixture::start(|line, _| {
            let query = |name: &str| line.split(['?', '&', ' ']).find_map(|part| part.strip_prefix(name)?.parse::<usize>().ok());
            let (limit, page) = (query("limit=").unwrap_or(30).min(50), query("page=").unwrap());
            let total = if line.contains("/pulls/1/") { 124 } else { 7 };
            let rows = ((page - 1) * limit..total.min(page * limit))
                .map(|n| json!({ "filename": format!("f{n}.txt"), "sha": format!("{n:040x}") }))
                .collect::<Vec<_>>();
            let link = if page * limit < total { "Link: <http://gitea/?page=2>; rel=\"next\",<http://gitea/?page=3>; rel=\"last\"\r\n" } else { "" };
            reply(200, link, &if rows.is_empty() { Value::Null } else { json!(rows) }.to_string())
        });
        let (client, cred) = setup();
        for (number, total, requests) in [(1, 124, 4), (2, 7, 1)] {
            let files_url = format!("{}/pulls/{number}/files", server.url);
            let before = server.requests().len();
            let files = gh_files(&client, &cred, "fixture", &files_url).await.unwrap();
            assert_eq!(server.requests().len() - before, requests);
            assert_eq!(files.len(), total);
            assert!(files.iter().enumerate().all(|(n, file)| file.path == format!("f{n}.txt")));
            let last = format!("f{}.txt", total - 1);
            assert!(gh_page_with_file(&client, &cred, "fixture", &files_url, &last).await.unwrap().is_some());
        }
    }

    #[tokio::test]
    async fn pages_stop_at_the_limit_and_keep_their_order() {
        let read = std::sync::Mutex::new(Vec::new());
        let pages = fetch_pages(6, |page| {
            read.lock().unwrap().push(page);
            async move { Ok((page, true)) }
        })
        .await
        .unwrap();
        assert_eq!(pages, [1, 2, 3, 4, 5, 6]);
        assert_eq!(fetch_pages(20, |page| async move { Ok((page, page < 3)) }).await.unwrap(), [1, 2, 3]);
        assert!(fetch_pages(20, |page| async move { if page == 3 { Err("gone".into()) } else { Ok((page, true)) } }).await.is_err());
    }

    #[tokio::test]
    async fn pinned_patches_need_one_revision_check_after_the_first_read() {
        let revision = Arc::new(std::sync::atomic::AtomicU32::new(1));
        let server = pr_server(revision.clone(), false);
        let (client, cred) = setup();
        let pull_url = format!("{}/pulls/2", server.url);
        let expected = guards::patch_precondition(Some(&head(1)), Some(BASE)).unwrap().unwrap();
        for (file, requests) in [("f1.txt", 3), ("f1.txt", 1), ("f2.txt", 1)] {
            let before = server.requests().len();
            let patch = gh_pinned_file_patch(&client, &cred, "fixture", &pull_url, file, &expected).await.unwrap();
            assert_eq!(patch.unwrap(), format!("patch {} r1", &file[1..2]));
            assert_eq!(server.requests().len() - before, requests, "{file}");
        }
        revision.store(2, std::sync::atomic::Ordering::SeqCst);
        let error = gh_pinned_file_patch(&client, &cred, "fixture", &pull_url, "f1.txt", &expected).await.unwrap_err();
        assert!(error.contains("changed before patch load"), "{error}");
        let moved = guards::patch_precondition(Some(&head(2)), Some(BASE)).unwrap().unwrap();
        let patch = gh_pinned_file_patch(&client, &cred, "fixture", &pull_url, "f1.txt", &moved).await.unwrap();
        assert_eq!(patch.unwrap(), "patch 1 r2");
    }

    #[test]
    fn file_cache_keeps_the_open_pr_and_stays_within_its_byte_cap() {
        let page = |url: &str, bytes: usize| FilePage {
            url: url.into(),
            etag: None,
            pins: None,
            more: false,
            files: Arc::new(vec![GhFile {
                filename: Some(url.into()), previous_filename: None, status: None,
                additions: None, deletions: None, raw_url: None, patch: Some("x".repeat(bytes)),
            }]),
        };
        let mut cache = FileCache::default();
        cache.store("old", page("old1", FILE_CACHE_BYTES / 2));
        cache.store("new", page("new1", FILE_CACHE_BYTES / 3));
        cache.store("new", page("new2", FILE_CACHE_BYTES / 3));
        assert!(cache.page("old1").is_none() && cache.page("new1").is_some() && cache.page("new2").is_some());
        cache.store("new", page("new3", FILE_CACHE_BYTES / 2));
        assert!(cache.page("new3").is_none() && cache.page("new1").is_some());
        cache.store("new", page("new4", FILE_CACHE_BYTES * 2));
        assert!(cache.page("new4").is_none());
        assert!(cache.bytes <= FILE_CACHE_BYTES);
        assert_eq!(cache.bytes, cache.pages.iter().map(|(_, bytes, _)| bytes).sum::<usize>());
    }
}
