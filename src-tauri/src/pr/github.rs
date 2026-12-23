//! Provider-specific HTTP reads and response mapping. Shared IPC models live in the parent.
use super::*;
use std::any::Any;
use std::sync::atomic::AtomicUsize;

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

pub(crate) struct Reply {
    etag: String,
    used: Instant,
    bytes: usize,
    value: Arc<dyn Any + Send + Sync>,
}

pub(crate) struct Replies {
    max_bytes: usize,
    entries: Mutex<HashMap<String, Reply>>,
}

pub(super) static REPLIES: LazyLock<Replies> = LazyLock::new(|| Replies::new(6 * 1024 * 1024));

const MAX_REPLIES: usize = 320;
const IN_USE_FOR: Duration = Duration::from_secs(120);

impl Replies {
    pub(crate) fn new(max_bytes: usize) -> Self {
        Self { max_bytes, entries: Mutex::default() }
    }

    pub(crate) fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Reply>> {
        self.entries.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn store(&self, key: &str, reply: Reply) {
        let mut entries = self.entries();
        entries.remove(key);
        let mut held = reply.bytes + entries.values().map(|entry| entry.bytes).sum::<usize>();
        while entries.len() >= MAX_REPLIES || held > self.max_bytes {
            let oldest = entries.iter().min_by_key(|(_, entry)| entry.used).filter(|(_, entry)| entry.used.elapsed() >= IN_USE_FOR);
            let Some(oldest) = oldest.map(|(key, _)| key.clone()) else { return };
            held -= entries.remove(&oldest).map_or(0, |entry| entry.bytes);
        }
        entries.insert(key.to_string(), reply);
        crate::cache_sweep::schedule();
    }

    pub(crate) fn sweep(&self) -> bool {
        let mut entries = self.entries();
        entries.retain(|_, entry| entry.used.elapsed() < crate::cache_sweep::UNUSED_FOR);
        if entries.is_empty() {
            entries.shrink_to_fit();
        }
        !entries.is_empty()
    }
}

struct ByteCount(usize);

impl std::io::Write for ByteCount {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0 += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub(super) async fn github_revalidated<T: Clone + Serialize + Send + Sync + 'static>(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    url: &str,
    cache: &Replies,
    read: impl AsyncFnOnce(reqwest::Response) -> Result<T, String>,
) -> Result<T, String> {
    let request = github_builder(client, cred, reqwest::Method::GET, url);
    revalidated(cache, url, request, "GitHub", |_| (), read).await
}

pub(crate) async fn revalidated<T: Clone + Serialize + Send + Sync + 'static>(
    cache: &Replies,
    key: &str,
    mut request: reqwest::RequestBuilder,
    source: &str,
    seen: impl FnOnce(&reqwest::Response),
    read: impl AsyncFnOnce(reqwest::Response) -> Result<T, String>,
) -> Result<T, String> {
    let known = cache.entries().get(key).and_then(|entry| Some((entry.etag.clone(), entry.value.clone().downcast::<T>().ok()?)));
    if let Some((etag, _)) = &known {
        request = request.header(reqwest::header::IF_NONE_MATCH, etag);
    }
    let res = request.send().await.map_err(|e| format!("{source}: {e}"))?;
    seen(&res);
    if let Some((_, value)) = known.filter(|_| res.status() == StatusCode::NOT_MODIFIED) {
        if let Some(entry) = cache.entries().get_mut(key) {
            entry.used = Instant::now();
        }
        return Ok(T::clone(&value));
    }
    let etag = header_value::<String>(&res, reqwest::header::ETAG.as_str()).filter(|_| res.status() == StatusCode::OK);
    let value = read(res).await?;
    let Some(etag) = etag else { return Ok(value) };
    let mut size = ByteCount(0);
    let bytes = serde_json::to_writer(&mut size, &value).map_or(usize::MAX, |()| size.0);
    if bytes <= cache.max_bytes {
        cache.store(key, Reply { etag, used: Instant::now(), bytes, value: Arc::new(value.clone()) });
    }
    Ok(value)
}

pub(super) async fn github_read_json(res: reqwest::Response, host: &str) -> Result<Value, String> {
    github_read(res, host).await
}

pub(super) async fn github_read<T: serde::de::DeserializeOwned>(res: reqwest::Response, host: &str) -> Result<T, String> {
    let res = github_checked(res, host).await?;
    res.json::<T>().await.map_err(|e| format!("GitHub: {e}"))
}

pub(super) async fn github_checked(res: reqwest::Response, host: &str) -> Result<reqwest::Response, String> {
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
    Ok(res)
}

pub(super) fn gh_map_provider_pr(h: &RemoteHandle, v: &Value) -> PullRequest {
    PullRequest { provider: h.provider.as_str().to_string(), ..gh_map_pr(v) }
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

#[derive(Deserialize)]
#[serde(from = "Value")]
pub(super) struct GhPullRequest(pub(super) PullRequest);

impl From<Value> for GhPullRequest {
    fn from(pr: Value) -> Self {
        Self(gh_map_pr(&pr))
    }
}

pub(super) async fn gh_detail(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<PullRequestDetail, String> {
    let url = github_repo_api_url(h, &format!("pulls/{number}"));
    github_revalidated(client, cred, &url, &REPLIES, async |res| {
        let v = github_read_json(res, &h.host).await?;
        let base = gh_map_provider_pr(h, &v);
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
    })
    .await
}

pub(super) async fn gh_default_head(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    url: &str,
) -> Result<Option<String>, String> {
    let sha_only = [(reqwest::header::ACCEPT, reqwest::header::HeaderValue::from_static("application/vnd.github.sha"))];
    let request = github_builder(client, cred, reqwest::Method::GET, url).headers(sha_only.into_iter().collect());
    let res = request.send().await.map_err(|e| format!("GitHub: {e}"))?;
    if res.status() == StatusCode::CONFLICT {
        return Ok(None);
    }
    let sha = github_checked(res, host).await?.text().await.map_err(|e| format!("GitHub: {e}"))?;
    guards::full_sha(sha.trim()).map(Some)
}

pub(super) async fn gh_commits(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<Vec<PrCommit>, String> {
    let url = github_repo_api_url(h, &format!("pulls/{number}/commits"));
    gh_list(client, cred, &h.host, (&url, None), MAX_COMMIT_PAGES, &REPLIES, |c| {
        let hash = str_or_empty(&c["sha"]);
        Some(PrCommit {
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
        })
    })
    .await
}

pub(crate) fn has_next_page(response: &reqwest::Response) -> bool {
    response
        .headers()
        .get(reqwest::header::LINK)
        .and_then(|links| links.to_str().ok())
        .is_some_and(|links| links.contains("rel=\"next\""))
}

pub(super) fn linked_last_page(response: &reqwest::Response) -> Option<u64> {
    let links = response.headers().get(reqwest::header::LINK)?.to_str().ok()?;
    crate::providers::last_page(links).map(u64::from)
}

fn last_page_or(response: &reqwest::Response, unlinked: u64) -> u64 {
    linked_last_page(response).unwrap_or(if has_next_page(response) { u64::MAX } else { unlinked })
}

pub(super) fn header_value<T: std::str::FromStr>(response: &reqwest::Response, name: &str) -> Option<T> {
    response.headers().get(name)?.to_str().ok()?.parse().ok()
}

pub(super) async fn gh_list<T: Clone + Serialize + Send + Sync + 'static>(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    (list_url, key): (&str, Option<&str>),
    max_pages: u64,
    cache: &Replies,
    map: impl Fn(Value) -> Option<T>,
) -> Result<Vec<T>, String> {
    let (map, full_page, last) = (&map, &AtomicUsize::new(0), &AtomicU64::new(0));
    let pages = fetch_pages(max_pages, last, |page| async move {
        let (rows, more, last_page) = github_revalidated(client, cred, &list_page_url(list_url, page), cache, async |res| {
            gh_list_page(res, host, key, page, full_page, map).await
        })
        .await?;
        last.fetch_max(last_page, Relaxed);
        Ok((rows, more))
    })
    .await?;
    Ok(pages.into_iter().flatten().collect())
}

fn list_page_url(list_url: &str, page: u64) -> String {
    format!("{list_url}?per_page={LIST_PAGE_SIZE}&limit={LIST_PAGE_SIZE}&page={page}")
}

async fn gh_list_page<T>(
    res: reqwest::Response,
    host: &str,
    key: Option<&str>,
    page: u64,
    full_page: &AtomicUsize,
    map: impl Fn(Value) -> Option<T>,
) -> Result<(Vec<T>, bool, u64), String> {
    let (linked, last) = (has_next_page(&res), last_page_or(&res, page));
    let total = header_value::<usize>(&res, "x-total-count");
    let mut body = github_read_json(res, host).await?;
    let items = into_array(match key {
        Some(key) => body.get_mut(key).map(Value::take).unwrap_or_default(),
        None => body,
    });
    let page_size = full_page.fetch_max(items.len(), Relaxed).max(items.len());
    let more = linked || match total {
        Some(total) => !items.is_empty() && page as usize * page_size < total,
        None => items.len() >= LIST_PAGE_SIZE,
    };
    let last = total.map_or(last, |total| last.max(total.div_ceil(page_size.max(1)) as u64));
    Ok((items.into_iter().filter_map(map).collect(), more, last))
}

pub(super) async fn fetch_pages<T, F: std::future::Future<Output = Result<(T, bool), String>>>(
    max_pages: u64,
    last: &AtomicU64,
    fetch: impl Fn(u64) -> F,
) -> Result<Vec<T>, String> {
    let (first, mut more) = fetch(1).await?;
    let mut pages = vec![first];
    let mut next = 2;
    while more && next <= max_pages {
        let known = last.load(Relaxed).min(max_pages);
        let ahead = async |page| match page <= known {
            true => Some(fetch(page).await),
            false => None,
        };
        let (a, b, c) = tokio::join!(fetch(next), ahead(next + 1), ahead(next + 2));
        for page in [Some(a), b, c].into_iter().flatten() {
            if !more {
                break;
            }
            let (page, has_next) = page?;
            pages.push(page);
            more = has_next;
            next += 1;
        }
    }
    Ok(pages)
}

const LIST_PAGE_SIZE: usize = 100;
const MAX_COMMIT_PAGES: u64 = 20;
const MAX_CHECK_PAGES: u64 = 40;
pub(super) const MAX_CONVERSATION_PAGES: u64 = 20;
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
    pub(super) last: u64,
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
    let (linked, last) = (has_next_page(&response), last_page_or(&response, page));
    let files = github_read::<Option<Vec<GhFile>>>(response, host).await?.unwrap_or_default();
    let more = linked || files.len() >= FILES_PER_PAGE;
    let page = FilePage { url, etag, pins: None, more, last, files: Arc::new(files) };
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
    let last = &AtomicU64::new(0);
    let pages = fetch_pages(MAX_FILE_PAGES, last, |page| async move {
        let page = gh_file_page(client, cred, host, files_url, page).await?;
        last.fetch_max(page.last, Relaxed);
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
    let issue_url = github_repo_api_url(h, &format!("issues/{number}/comments"));
    let inline_url = github_repo_api_url(h, &format!("pulls/{number}/comments"));
    let reviews_url = github_repo_api_url(h, &format!("pulls/{number}/reviews"));
    let (mut comments, inline, reviews) = tokio::try_join!(
        gh_list(client, cred, &h.host, (&issue_url, None), MAX_CONVERSATION_PAGES, &REPLIES, |c| Some(gh_map_issue_comment(&c))),
        gh_list(client, cred, &h.host, (&inline_url, None), MAX_CONVERSATION_PAGES, &REPLIES, |c| Some(gh_map_review_comment(&c))),
        gh_list(client, cred, &h.host, (&reviews_url, None), MAX_CONVERSATION_PAGES, &REPLIES, |r| Some(gh_map_review(&r))),
    )?;
    comments.extend(inline);
    Ok(PrConversation { comments, reviews })
}

pub(super) fn gh_map_issue_comment(c: &Value) -> PrComment {
    PrComment {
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
    }
}

pub(super) fn gh_map_review(r: &Value) -> PrReview {
    PrReview {
        id: r["id"].as_u64().map(|n| n.to_string()).unwrap_or_default(),
        author: str_or_empty(&r["user"]["login"]),
        author_avatar: r["user"]["avatar_url"].as_str().map(|s| s.to_string()),
        state: str_or_empty(&r["state"]),
        submitted_at: str_or_empty(&r["submitted_at"]),
        body: str_or_empty(&r["body"]),
    }
}

pub(super) async fn gh_legacy_commit_statuses(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    head_sha: &str,
) -> Result<Vec<PrCheck>, String> {
    let url = github_repo_api_url(h, &format!("commits/{head_sha}/status"));
    gh_list(client, cred, &h.host, (&url, Some("statuses")), MAX_CHECK_PAGES, &REPLIES, |s| gh_map_commit_status(&s, &h.host, head_sha)).await
}

fn gh_map_commit_status(s: &Value, host: &str, head_sha: &str) -> Option<PrCheck> {
    let ctx = str_or_empty(&s["context"]);
    if ctx.is_empty() {
        return None;
    }
    let st = first_non_empty(str_or_empty(&s["state"]), str_or_empty(&s["status"]));
    let target = s["target_url"].as_str().filter(|u| !u.is_empty()).map(|u| match u {
        path if path.starts_with('/') && !path.starts_with("//") => format!("https://{host}{path}"),
        url => url.to_string(),
    });
    let ext = s["id"]
        .as_i64()
        .map(|n| n.to_string())
        .or_else(|| s["id"].as_u64().map(|n| n.to_string()));
    Some(PrCheck {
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
    })
}

pub(super) async fn gh_checks(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    head_sha: &str,
) -> Result<Vec<PrCheck>, String> {
    let url = github_repo_api_url(h, &format!("commits/{head_sha}/check-runs"));
    let (runs, legacy) = tokio::join!(
        gh_list(client, cred, &h.host, (&url, Some("check_runs")), MAX_CHECK_PAGES, &REPLIES, |c| Some(gh_map_check_run(&c))),
        gh_legacy_commit_statuses(client, cred, h, head_sha),
    );
    let mut out = runs?;
    out.extend(legacy.unwrap_or_default());
    Ok(out)
}

pub(super) fn gh_map_check_run(c: &Value) -> PrCheck {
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
    PrCheck {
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
    }
}

#[cfg(test)]
mod tests {
    use super::super::http_fixture::{reply, Fixture};
    use super::*;

    const MIB: usize = 1024 * 1024;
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
    async fn unchanged_lists_are_revalidated_and_never_outlive_access() {
        use std::sync::atomic::{AtomicU16, AtomicU32, Ordering::SeqCst};
        let (revision, status) = (Arc::new(AtomicU32::new(1)), Arc::new(AtomicU16::new(200)));
        let (served, code) = (revision.clone(), status.clone());
        let server = Fixture::start(move |line, headers| {
            if code.load(SeqCst) != 200 {
                return reply(code.load(SeqCst), "", "gone");
            }
            let etag = format!("\"{}\"", served.load(SeqCst));
            if line.contains("/plain") {
                return reply(200, "", "1");
            }
            if headers.to_ascii_lowercase().contains(&format!("if-none-match: {etag}")) {
                return reply(304, "", "");
            }
            reply(200, &format!("ETag: {etag}\r\n"), &served.load(SeqCst).to_string())
        });
        let (client, cred) = setup();
        let cache = Replies::new(MIB);
        let parsed = AtomicU32::new(0);
        let read = async |path: &str| {
            github_revalidated(&client, &cred, &format!("{}/{path}", server.url), &cache, async |res| {
                parsed.fetch_add(1, SeqCst);
                github_read::<u64>(res, "fixture").await
            })
            .await
        };
        assert_eq!((read("list").await, read("list").await, parsed.load(SeqCst)), (Ok(1), Ok(1), 1));
        revision.store(2, SeqCst);
        assert_eq!((read("list").await, read("list").await, parsed.load(SeqCst)), (Ok(2), Ok(2), 2));
        assert_eq!((read("plain").await, cache.entries().len()), (Ok(1), 1));
        status.store(404, SeqCst);
        assert!(read("list").await.unwrap_err().contains("404"));
        assert!(cache.sweep());
        status.store(200, SeqCst);
        let url = format!("{}/list", server.url);
        let other_type = github_revalidated(&client, &cred, &url, &cache, async |res| {
            assert_eq!(res.status(), StatusCode::OK);
            github_read::<Value>(res, "fixture").await
        });
        assert_eq!(other_type.await, Ok(json!(2)));
        assert_eq!(cache.entries().len(), 1);
    }

    #[test]
    fn a_full_cache_only_drops_replies_that_are_no_longer_in_use() {
        let cache = Replies::new(100);
        let store = |key: &str, bytes: usize, idle: u64| {
            let used = Instant::now().checked_sub(Duration::from_secs(idle)).unwrap();
            cache.store(key, Reply { etag: String::new(), used, bytes, value: Arc::new(()) });
            let entries = cache.entries();
            assert!(entries.values().map(|entry| entry.bytes).sum::<usize>() <= 100);
            let mut keys: Vec<_> = entries.keys().cloned().collect();
            keys.sort_unstable();
            keys.concat()
        };
        assert_eq!(store("a", 40, 10), "a");
        assert_eq!(store("b", 40, 122), "ab");
        assert_eq!(store("c", 20, 121), "abc");
        assert_eq!(store("d", 30, 0), "acd");
        assert_eq!(store("e", 50, 0), "ad");
        assert_eq!(store("d", 60, 0), "ad");
        assert_eq!(store("a", 90, 0), "d");
        cache.entries().clear();
        for n in 0..MAX_REPLIES {
            store(&format!("{n:03}"), 0, if n == 7 { 121 } else { 0 });
        }
        assert!(store("x", 0, 0).ends_with('x') && !cache.entries().contains_key("007"));
        assert!(!store("y", 0, 0).ends_with('y') && cache.entries().len() == MAX_REPLIES);
    }

    #[tokio::test]
    async fn replies_of_every_kind_share_one_byte_cap() {
        let server = Fixture::start(|line, headers| {
            if headers.to_ascii_lowercase().contains("if-none-match") {
                return reply(304, "", "");
            }
            let megabytes: usize = line.split(['/', ' ']).nth(2).unwrap().parse().unwrap();
            reply(200, "ETag: \"1\"\r\n", &json!("x".repeat(megabytes * MIB)).to_string())
        });
        let (client, cred) = setup();
        let cache = Replies::new(10 * MIB);
        for (path, held) in [("3/a", 1), ("3/b", 2), ("3/c", 3), ("3/a", 3), ("5/d", 3), ("11/e", 3)] {
            let url = format!("{}/{path}", server.url);
            if path.ends_with('b') {
                github_revalidated(&client, &cred, &url, &cache, async |res| github_read::<Value>(res, "fixture").await).await.unwrap();
            } else {
                github_revalidated(&client, &cred, &url, &cache, async |res| github_read::<String>(res, "fixture").await).await.unwrap();
            }
            assert_eq!(cache.entries().len(), held, "{path}");
        }
        assert!(cache.entries().values().map(|entry| entry.bytes).sum::<usize>() <= 10 * MIB);
    }

    #[tokio::test]
    async fn unchanged_check_pages_are_not_read_again() {
        use std::sync::atomic::{AtomicU32, Ordering::SeqCst};
        let revision = Arc::new(AtomicU32::new(1));
        let served = revision.clone();
        let server = Fixture::start(move |line, headers| {
            let page: u64 = line.split("&page=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
            let revision = if page == 2 { served.load(SeqCst) } else { 0 };
            let etag = format!("W/\"{page}-{revision}\"");
            if headers.contains(&etag) {
                return reply(304, "", "");
            }
            let rows = (0..150u64)
                .skip((page as usize - 1) * 100)
                .take(100)
                .map(|n| json!({ "id": n, "name": format!("check {n} r{revision}"), "status": "completed", "conclusion": "success" }))
                .collect::<Vec<_>>();
            let link = if page == 1 { "Link: <http://host/?page=2>; rel=\"next\"\r\n" } else { "" };
            reply(200, &format!("ETag: {etag}\r\n{link}"), &json!({ "total_count": 150, "check_runs": rows }).to_string())
        });
        let (client, cred) = setup();
        let url = format!("{}/check-runs", server.url);
        let cache = Replies::new(MIB);
        let read = async || {
            let checks = gh_list(&client, &cred, "fixture", (&url, Some("check_runs")), MAX_CHECK_PAGES, &cache, |c| Some(gh_map_check_run(&c))).await.unwrap();
            serde_json::to_value(checks).unwrap()
        };
        let first = read().await;
        assert_eq!((first.as_array().unwrap().len(), &first[149]["name"]), (150, &json!("check 149 r1")));
        assert_eq!(read().await, first);
        revision.store(2, SeqCst);
        let changed = read().await;
        assert_eq!((&changed[0], &changed[149]["name"]), (&first[0], &json!("check 149 r2")));
    }

    #[tokio::test]
    async fn the_default_head_is_read_as_a_bare_sha() {
        let server = Fixture::start(|line, headers| {
            let accepted = headers.lines().filter(|line| line.to_ascii_lowercase().starts_with("accept:")).collect::<Vec<_>>();
            assert_eq!(accepted.len(), 1);
            assert!(accepted[0].ends_with(" application/vnd.github.sha"));
            match line.split(' ').nth(1).unwrap() {
                "/full" => reply(200, "", &format!("{}\n", head(7))),
                "/empty" => reply(409, "", "{\"message\":\"Git Repository is empty.\"}"),
                "/json" => reply(200, "", "{\"sha\":\"1\"}"),
                _ => reply(404, "", "{\"message\":\"Not Found\"}"),
            }
        });
        let (client, cred) = setup();
        let read = async |path: &str| gh_default_head(&client, &cred, "fixture", &format!("{}/{path}", server.url)).await;
        assert_eq!((read("full").await, read("empty").await), (Ok(Some(head(7))), Ok(None)));
        assert!(read("json").await.is_err());
        assert!(read("gone").await.unwrap_err().contains("404"));
    }

    #[tokio::test]
    async fn lists_with_different_rows_keep_their_own_pages() {
        let server = Fixture::start(|line, headers| {
            let etag = format!("ETag: \"{}\"\r\n", line.split(['/', '?']).nth(1).unwrap());
            if headers.to_ascii_lowercase().contains("if-none-match") {
                return reply(304, &etag, "");
            }
            reply(200, &etag, &json!([{ "id": 1, "body": line.contains("/inline").to_string(), "path": "a.rs", "line": 3 }]).to_string())
        });
        let (client, cred) = setup();
        let cache = Replies::new(MIB);
        let (issue_url, inline_url) = (format!("{}/issue", server.url), format!("{}/inline", server.url));
        let read = async || {
            let issue = gh_list(&client, &cred, "fixture", (&issue_url, None), 20, &cache, |c| Some(gh_map_issue_comment(&c))).await.unwrap();
            let inline = gh_list(&client, &cred, "fixture", (&inline_url, None), 20, &cache, |c| Some(gh_map_review_comment(&c))).await.unwrap();
            json!([issue, inline])
        };
        let first = read().await;
        assert_eq!((&first[0][0]["kind"], &first[1][0]["kind"], &first[1][0]["body"]), (&json!("issue"), &json!("inline"), &json!("true")));
        assert_eq!(read().await, first);
        assert_eq!(server.requests().len(), 4);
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
        for (number, total, requests) in [(1, 124, 3), (2, 7, 1)] {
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
    async fn lists_read_every_page_with_a_link_a_total_or_only_full_pages() {
        for (mode, size, total, requests) in [("link", 100, 230, 4), ("last", 100, 150, 2), ("last", 100, 200, 3), ("last", 100, 430, 5), ("total", 50, 60, 2), ("total", 50, 180, 4), ("plain", 100, 230, 3), ("plain", 100, 100, 2)] {
            let server = Fixture::start(move |line, _| {
                let query = |name: &str| line.split(['?', '&', ' ']).find_map(|part| part.strip_prefix(name)?.parse::<usize>().ok());
                let page = query("page=").unwrap();
                let total = if line.contains("/many") { total } else { 3 };
                let rows = ((page - 1) * size..total.min(page * size).max((page - 1) * size)).collect::<Vec<_>>();
                let headers = match mode {
                    "link" if page * size < total => "Link: <http://host/?page=9>; rel=\"next\"\r\n".to_string(),
                    "last" if page * size < total => format!("Link: <http://host/?page=9>; rel=\"next\", <http://host/?page={}>; rel=\"last\"\r\n", total.div_ceil(size)),
                    "total" => format!("X-Total-Count: {total}\r\n"),
                    _ => String::new(),
                };
                reply(200, &headers, &json!({ "rows": rows }).to_string())
            });
            let (client, cred) = setup();
            for (path, total, requests) in [("many", total as u64, requests), ("few", 3, 1)] {
                let url = format!("{}/{path}", server.url);
                let rows = gh_list(&client, &cred, "fixture", (&url, Some("rows")), 20, &Replies::new(MIB), |row| row.as_u64()).await.unwrap();
                assert_eq!(rows, (0..total).collect::<Vec<_>>(), "{mode} {path}");
                assert_eq!(server.requests().iter().filter(|line| line.contains(path)).count(), requests, "{mode} {path}");
            }
        }
    }

    #[tokio::test]
    async fn rows_on_a_new_page_are_found_while_earlier_pages_are_unchanged() {
        use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
        let rows = Arc::new(AtomicU64::new(0));
        let served = rows.clone();
        let server = Fixture::start(move |line, headers| {
            let page: u64 = line.split("&page=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
            let rows = served.load(SeqCst);
            let body = json!(((page - 1) * 100..(page * 100).min(rows).max((page - 1) * 100)).collect::<Vec<_>>()).to_string();
            let etag = format!("\"{page}-{}\"", body.len());
            if headers.contains(&etag) {
                return reply(304, "", "");
            }
            let link = match (page, page * 100 < rows) {
                (_, true) => format!("Link: <http://host/?page=9>; rel=\"next\", <http://host/?page={}>; rel=\"last\"\r\n", rows.div_ceil(100)),
                (1, false) => String::new(),
                _ => "Link: <http://host/?page=1>; rel=\"first\"\r\n".into(),
            };
            reply(200, &format!("ETag: {etag}\r\n{link}"), &body)
        });
        let (client, cred) = setup();
        let (url, cache) = (format!("{}/rows", server.url), Replies::new(MIB));
        for total in [99, 100, 101, 200, 201, 201, 650, 700, 650, 40] {
            rows.store(total, SeqCst);
            let found = gh_list(&client, &cred, "fixture", (&url, None), 20, &cache, |row| row.as_u64()).await.unwrap();
            assert_eq!(found, (0..total).collect::<Vec<_>>());
        }
    }

    #[tokio::test]
    async fn an_unexpected_list_body_is_an_empty_list() {
        for body in ["[1]", "null", "7", "\"text\"", "{\"rows\":null}", "{\"other\":[1]}"] {
            let server = Fixture::start(move |_, _| reply(200, "", body));
            let (client, cred) = setup();
            let rows = gh_list(&client, &cred, "fixture", (&server.url, Some("rows")), 20, &Replies::new(MIB), Some).await.unwrap();
            assert!(rows.is_empty(), "{body}");
        }
    }

    #[test]
    fn commit_statuses_of_github_and_gitea_keep_state_and_target() {
        let map = |status: Value| gh_map_commit_status(&status, "codeberg.org", "abc");
        let gitea = map(json!({ "id": 4, "context": "ci", "status": "failure", "target_url": "/o/r/actions/1" })).unwrap();
        assert_eq!(gitea.conclusion.as_deref(), Some("failure"));
        assert_eq!(gitea.details_url.as_deref(), Some("https://codeberg.org/o/r/actions/1"));
        let github = map(json!({ "context": "ci", "state": "success", "target_url": "https://ci.example/1" })).unwrap();
        assert_eq!((github.status.as_str(), github.details_url.as_deref()), ("success", Some("https://ci.example/1")));
        assert_eq!(map(json!({ "context": "ci", "state": "pending", "target_url": "//evil.example/x" })).unwrap().details_url.as_deref(), Some("//evil.example/x"));
        assert!(map(json!({ "state": "success" })).is_none());
    }

    #[tokio::test]
    async fn pages_stop_at_the_limit_and_keep_their_order() {
        let read = std::sync::Mutex::new(Vec::new());
        for (last, wanted) in [(0, 6), (3, 6), (99, 6)] {
            let pages = fetch_pages(6, &AtomicU64::new(last), |page| {
                read.lock().unwrap().push(page);
                async move { Ok((page, true)) }
            })
            .await
            .unwrap();
            assert_eq!(pages, (1..=wanted).collect::<Vec<_>>());
            assert_eq!(std::mem::take(&mut *read.lock().unwrap()), pages);
        }
        let last = AtomicU64::new(99);
        assert_eq!(fetch_pages(20, &last, |page| async move { Ok((page, page < 3)) }).await.unwrap(), [1, 2, 3]);
        assert!(fetch_pages(20, &last, |page| async move { if page == 3 { Err("gone".into()) } else { Ok((page, true)) } }).await.is_err());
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
            last: 1,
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
