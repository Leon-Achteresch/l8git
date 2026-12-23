//! Provider-specific HTTP reads and response mapping. Shared IPC models live in the parent.
use super::*;

pub(super) async fn bb_read_json(res: reqwest::Response, host: &str) -> Result<Value, String> {
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(coded!(ProviderSignInRequired, provider = "Bitbucket", host = host));
    }
    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let status = res.status();
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        return Err(format!("Bitbucket {status}: {}", body.trim()));
    }
    res.json::<Value>()
        .await
        .map_err(|e| format!("Bitbucket: {e}"))
}

pub(super) async fn bb_post_json(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    url: &str,
    host: &str,
    body: Value,
) -> Result<Value, String> {
    let basic_b64 = cred
        .username
        .as_ref()
        .filter(|u| !u.is_empty())
        .map(|user| {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.encode(format!("{user}:{}", cred.password))
        });
    let mut req = client
        .post(url)
        .header("User-Agent", "l8git")
        .header("Content-Type", "application/json");
    req = if let Some(ref b) = basic_b64 {
        req.header("Authorization", format!("Basic {b}"))
    } else {
        req.header("Authorization", format!("Bearer {}", cred.password))
    };
    let res = req
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Bitbucket: {e}"))?;
    bb_read_json(res, host).await
}

pub fn bb_map_pr(v: &Value) -> PullRequest {
    let state_raw = str_or_empty(&v["state"]).to_lowercase();
    let state = match state_raw.as_str() {
        "open" => "open".to_string(),
        "merged" => "merged".to_string(),
        "declined" | "superseded" => "closed".to_string(),
        other => other.to_string(),
    };
    let reviewers = v["reviewers"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|r| Reviewer {
                    login: str_or_empty(&r["display_name"]),
                    avatar: r["links"]["avatar"]["href"].as_str().map(|s| s.to_string()),
                })
                .collect()
        })
        .unwrap_or_default();
    PullRequest {
        number: v["id"].as_u64().unwrap_or(0),
        title: str_or_empty(&v["title"]),
        state,
        is_draft: v["draft"].as_bool().unwrap_or(false),
        author: str_or_empty(&v["author"]["display_name"]),
        author_avatar: v["author"]["links"]["avatar"]["href"]
            .as_str()
            .map(|s| s.to_string()),
        source_branch: str_or_empty(&v["source"]["branch"]["name"]),
        target_branch: str_or_empty(&v["destination"]["branch"]["name"]),
        html_url: str_or_empty(&v["links"]["html"]["href"]),
        created_at: str_or_empty(&v["created_on"]),
        updated_at: str_or_empty(&v["updated_on"]),
        labels: Vec::new(),
        reviewers,
        provider: Provider::Bitbucket.as_str().to_string(),
        node_id: None,
    }
}

pub(super) async fn bb_detail(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<PullRequestDetail, String> {
    let api = bitbucket_api_base(&h.host)?;
    let url = format!(
        "{api}/repositories/{}/{}/pullrequests/{number}",
        h.owner, h.repo
    );
    let res = bitbucket_send_authed(client, &url, cred, &h.host).await?;
    let v = bb_read_json(res, &h.host).await?;
    let base = bb_map_pr(&v);
    let body = v["summary"]["raw"].as_str().unwrap_or("").to_string();
    let head_sha = str_or_empty(&v["source"]["commit"]["hash"]);
    Ok(PullRequestDetail {
        body_markdown: body,
        mergeable: None,
        merge_commit_sha: v["merge_commit"]["hash"].as_str().map(|s| s.to_string()),
        head_sha,
        auto_merge_method: None,
        base,
    })
}

fn bb_map_commit(c: &Value) -> PrCommit {
    let hash = str_or_empty(&c["hash"]);
    PrCommit {
        short_hash: hash.chars().take(7).collect(),
        hash,
        author: first_non_empty(
            str_or_empty(&c["author"]["user"]["display_name"]),
            str_or_empty(&c["author"]["raw"]),
        ),
        email: String::new(),
        date: str_or_empty(&c["date"]),
        subject: c["message"]
            .as_str()
            .unwrap_or("")
            .lines()
            .next()
            .unwrap_or("")
            .to_string(),
        author_avatar: c["author"]["user"]["links"]["avatar"]["href"]
            .as_str()
            .map(|s| s.to_string()),
    }
}

pub(super) async fn bb_commits(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<Vec<PrCommit>, String> {
    let api = bitbucket_api_base(&h.host)?;
    let url = format!(
        "{api}/repositories/{}/{}/pullrequests/{number}/commits?pagelen=50&fields={COMMIT_FIELDS}",
        h.owner, h.repo
    );
    bitbucket_collect_pages(client, cred, &url, &h.host, |c| Some(bb_map_commit(&c)))
    .await
}

fn quoted_new_path(names: &str) -> Option<String> {
    let at = names.find(" \"b/")?;
    crate::git::unquote_path(&names[at + 1..])?.strip_prefix("b/").map(str::to_owned)
}

fn diff_header_path(line: &str) -> String {
    let names = line.trim_end().trim_start_matches("diff --git ");
    quoted_new_path(names).unwrap_or_else(|| {
        names.split_whitespace().nth(1).unwrap_or("").trim_start_matches("b/").to_owned()
    })
}

fn starts_file_diff(section: &str, target_path: &str) -> bool {
    let mut lines = section.lines();
    let Some(names) = lines.next().and_then(|line| line.strip_prefix("diff --git ")) else {
        return false;
    };
    if names.ends_with('"') {
        return quoted_new_path(names).as_deref() == Some(target_path);
    }
    let Some(old) = names.strip_suffix(target_path).and_then(|rest| rest.strip_suffix(" b/")) else {
        return false;
    };
    old.strip_prefix("a/") == Some(target_path)
        || lines.take(5).any(|line| {
            line.strip_prefix("rename to ").or_else(|| line.strip_prefix("copy to ")) == Some(target_path)
        })
}

pub(super) fn file_diff<'a>(diff_text: &'a str, target_path: &str) -> Option<&'a str> {
    let mut start = None;
    let mut offset = 0;
    for line in diff_text.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            if let Some(start) = start {
                return Some(&diff_text[start..offset]);
            }
            start = starts_file_diff(&diff_text[offset..], target_path).then_some(offset);
        }
        offset += line.len();
    }
    start.map(|start| &diff_text[start..])
}

pub fn split_unified_diff_by_file(diff_text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut current: Option<(String, String)> = None;
    for line in diff_text.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            if let Some(entry) = current.take() {
                out.push(entry);
            }
            current = Some((diff_header_path(line), line.to_string()));
        } else if let Some(entry) = current.as_mut() {
            entry.1.push_str(line);
        }
    }
    if let Some(entry) = current.take() {
        out.push(entry);
    }
    out
}

pub(super) async fn bb_files(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<Vec<PrFile>, String> {
    let api = bitbucket_api_base(&h.host)?;
    let diffstat_url = format!(
        "{api}/repositories/{}/{}/pullrequests/{number}/diffstat?pagelen=100",
        h.owner, h.repo
    );
    // Patches are fetched lazily via `pr_file_patch`; only metadata is
    // needed in the list response.
    bitbucket_collect_pages(client, cred, &diffstat_url, &h.host, |s| {
        let path = s["new"]["path"]
            .as_str()
            .or_else(|| s["old"]["path"].as_str())
            .unwrap_or("")
            .to_string();
        let previous_path = s["old"]["path"].as_str().filter(|previous| !previous.is_empty() && *previous != path).map(str::to_string);
        Some(PrFile {
            raw_url: s["new"]["links"]["self"]["href"].as_str().or_else(|| s["old"]["links"]["self"]["href"].as_str()).map(str::to_owned),
            path,
            previous_path,
            status: str_or_empty(&s["status"]),
            additions: s["lines_added"].as_u64().unwrap_or(0),
            deletions: s["lines_removed"].as_u64().unwrap_or(0),
            patch: None,
        })
    })
    .await
}

const LIST_PAGE_SIZE: u64 = 50;
const PULL_REQUEST_FIELDS: &str = "next,size,values.id,values.title,values.state,values.draft,values.author.display_name,values.author.links.avatar.href,values.source.branch.name,values.destination.branch.name,values.links.html.href,values.created_on,values.updated_on";
const COMMIT_FIELDS: &str = "next,size,values.hash,values.date,values.message,values.author.raw,values.author.user.display_name,values.author.user.links.avatar.href";
const COMMENT_FIELDS: &str = "next,size,values.id,values.deleted,values.inline.path,values.inline.to,values.inline.from,values.parent.id,values.user.display_name,values.user.links.avatar.href,values.created_on,values.content.raw";

pub(super) async fn bb_list_page(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    page: u64,
    state: &str,
) -> Result<(Vec<PullRequest>, bool, u64), String> {
    let api = bitbucket_api_base(&h.host)?;
    let url = format!(
        "{api}/repositories/{}/{}/pullrequests?pagelen={LIST_PAGE_SIZE}&page={page}&{state}&sort=-updated_on&fields={PULL_REQUEST_FIELDS}",
        h.owner, h.repo
    );
    let res = bitbucket_send_authed(client, &url, cred, &h.host).await?;
    let body = bb_read_json(res, &h.host).await?;
    let prs = body["values"].as_array().ok_or("Invalid pull request response")?;
    let more = body["next"].as_str().is_some_and(|next| !next.is_empty());
    let last = body["size"].as_u64().unwrap_or(0).div_ceil(LIST_PAGE_SIZE);
    Ok((prs.iter().map(bb_map_pr).collect(), more, last))
}

const DIFF_CACHE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Default)]
pub(super) struct DiffCache {
    diffs: Vec<(String, Arc<String>)>,
    used: Option<Instant>,
}

impl DiffCache {
    pub(super) fn get(&self, revisions_url: &str) -> Option<Arc<String>> {
        self.diffs.iter().find(|(url, _)| url == revisions_url).map(|(_, diff)| diff.clone())
    }

    pub(super) fn store(&mut self, revisions_url: &str, diff: &Arc<String>) {
        if diff.len() > DIFF_CACHE_BYTES {
            return;
        }
        self.diffs.retain(|(url, _)| url != revisions_url);
        self.diffs.push((revisions_url.to_owned(), diff.clone()));
        while self.diffs.iter().map(|(_, diff)| diff.len()).sum::<usize>() > DIFF_CACHE_BYTES {
            self.diffs.remove(0);
        }
        crate::cache_sweep::schedule();
    }
}

static DIFF_CACHE: Mutex<DiffCache> = Mutex::new(DiffCache { diffs: Vec::new(), used: None });

pub(super) fn diff_cache() -> std::sync::MutexGuard<'static, DiffCache> {
    let mut cache = DIFF_CACHE.lock().unwrap_or_else(|error| error.into_inner());
    cache.used = Some(Instant::now());
    cache
}

pub(super) fn sweep_diff_cache() -> bool {
    let mut cache = DIFF_CACHE.lock().unwrap_or_else(|error| error.into_inner());
    if cache.used.is_some_and(|used| used.elapsed() >= crate::cache_sweep::UNUSED_FOR) {
        *cache = DiffCache::default();
    }
    !cache.diffs.is_empty()
}

fn pinned_diff_url(diff_url: &str, response: &reqwest::Response) -> Option<String> {
    if !response.status().is_redirection() {
        return None;
    }
    let source = reqwest::Url::parse(diff_url).ok()?;
    let target = source.join(response.headers().get(reqwest::header::LOCATION)?.to_str().ok()?).ok()?;
    let (_, revisions) = target.path().rsplit_once(':')?;
    let (head, base) = revisions.split_once("%0D").or_else(|| revisions.split_once("%0d"))?;
    let is_commit = |hash: &str| hash.len() >= 12 && hash.bytes().all(|byte| byte.is_ascii_hexdigit());
    (source.origin() == target.origin() && is_commit(head) && is_commit(base)).then(|| target.into())
}

async fn bb_diff_text(res: reqwest::Response, host: &str) -> Result<Arc<String>, String> {
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(coded!(ProviderSignInRequired, provider = "Bitbucket", host = host));
    }
    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let body = res.text().await.unwrap_or_default();
        return Err(format!("Bitbucket: {}", body.trim()));
    }
    res.text().await.map(Arc::new).map_err(|e| format!("Bitbucket: {e}"))
}

async fn bb_diff(
    client: &reqwest::Client,
    direct: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    diff_url: &str,
) -> Result<Arc<String>, String> {
    let mut response = bitbucket_send_authed(direct, diff_url, cred, host).await?;
    let pinned = pinned_diff_url(diff_url, &response);
    if let Some(url) = pinned.as_deref() {
        if let Some(diff) = diff_cache().get(url) {
            return Ok(diff);
        }
        response = bitbucket_send_authed(client, url, cred, host).await?;
    } else if response.status().is_redirection() {
        response = bitbucket_send_authed(client, diff_url, cred, host).await?;
    }
    let diff = bb_diff_text(response, host).await?;
    if let Some(url) = pinned {
        diff_cache().store(&url, &diff);
    }
    Ok(diff)
}

pub(super) async fn bb_file_patch(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
    target_path: &str,
) -> Result<Option<String>, String> {
    let api = bitbucket_api_base(&h.host)?;
    let diff_url = format!(
        "{api}/repositories/{}/{}/pullrequests/{number}/diff",
        h.owner, h.repo
    );
    let direct = crate::providers::http_client_without_redirects()?;
    let diff = bb_diff(client, &direct, cred, &h.host, &diff_url).await?;
    Ok(file_diff(&diff, target_path).map(str::to_owned))
}

pub fn bb_map_comment(c: &Value) -> Option<PrComment> {
    if c["deleted"].as_bool().unwrap_or(false) {
        return None;
    }
    let file_path = c["inline"]["path"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let line = c["inline"]["to"]
        .as_u64()
        .or_else(|| c["inline"]["from"].as_u64());
    let kind = if file_path.is_some() { "inline" } else { "issue" };
    let id = c["id"].as_u64().map(|n| n.to_string()).unwrap_or_default();
    let in_reply_to = c["parent"]["id"].as_u64().map(|n| n.to_string());
    let thread_id = in_reply_to
        .clone()
        .or_else(|| Some(id.clone()))
        .filter(|s| !s.is_empty());
    Some(PrComment {
        id,
        author: str_or_empty(&c["user"]["display_name"]),
        author_avatar: c["user"]["links"]["avatar"]["href"]
            .as_str()
            .map(|s| s.to_string()),
        created_at: str_or_empty(&c["created_on"]),
        body: c["content"]["raw"].as_str().unwrap_or("").to_string(),
        kind: kind.into(),
        file_path,
        line,
        in_reply_to,
        thread_id,
    })
}

pub fn bb_inline_comment_payload(
    body: &str,
    file_path: Option<&str>,
    line: Option<u64>,
    parent: Option<&str>,
) -> Value {
    let mut payload = json!({ "content": { "raw": body } });
    if let (Some(p), Some(l)) = (file_path, line) {
        payload["inline"] = json!({ "path": p, "to": l });
    }
    if let Some(parent_id) = parent.and_then(|p| p.trim().parse::<u64>().ok()) {
        payload["parent"] = json!({ "id": parent_id });
    }
    payload
}

pub(super) async fn bb_conversation(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<PrConversation, String> {
    let api = bitbucket_api_base(&h.host)?;
    let url = format!(
        "{api}/repositories/{}/{}/pullrequests/{number}/comments?pagelen=100&fields={COMMENT_FIELDS}",
        h.owner, h.repo
    );
    let comments = bitbucket_collect_pages(client, cred, &url, &h.host, |c| bb_map_comment(&c)).await?;
    Ok(PrConversation {
        comments,
        reviews: Vec::new(),
    })
}

pub fn bb_commit_status_to_pr_check(v: &Value) -> PrCheck {
    let key = str_or_empty(&v["key"]);
    let nm = str_or_empty(&v["name"]);
    let display = first_non_empty(nm, key.clone());
    let st = str_or_empty(&v["state"]);
    let link = v["url"]
        .as_str()
        .filter(|u| !u.is_empty())
        .map(|s| s.to_string())
        .or_else(|| {
            v["links"]["html"]["href"]
                .as_str()
                .filter(|u| !u.is_empty())
                .map(|s| s.to_string())
        });
    let commit_hash = v["commit"]["hash"]
        .as_str()
        .filter(|u| !u.is_empty())
        .map(|s| s.to_string());
    let status_uuid = v.get("uuid").and_then(|u| u.as_str().map(|s| s.to_string()));
    PrCheck {
        name: display,
        status: st.clone(),
        conclusion: Some(st),
        html_url: link.clone(),
        details_url: link,
        ci_kind: Some("bitbucket_commit_status".into()),
        key: if key.is_empty() { None } else { Some(key) },
        head_sha: commit_hash,
        started_at: None,
        completed_at: None,
        created_at: v["created_on"].as_str().map(|s| s.to_string()),
        updated_at: v["updated_on"].as_str().map(|s| s.to_string()),
        description: v["description"].as_str().map(|s| s.to_string()),
        output_title: None,
        output_summary: None,
        output_text: None,
        app_name: None,
        app_slug: None,
        check_suite_id: None,
        check_run_id: None,
        external_id: None,
        annotations_count: None,
        status_uuid,
    }
}

pub(super) async fn bb_checks(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    number: u64,
) -> Result<Vec<PrCheck>, String> {
    let api = bitbucket_api_base(&h.host)?;
    let url = format!(
        "{api}/repositories/{}/{}/pullrequests/{number}/statuses?pagelen=100",
        h.owner, h.repo
    );
    bitbucket_collect_pages(client, cred, &url, &h.host, |status| Some(bb_commit_status_to_pr_check(&status))).await
}

pub(super) async fn bb_checks_for_commit(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    h: &RemoteHandle,
    commit_hash: &str,
) -> Result<Vec<PrCheck>, String> {
    let enc = encode_uri_component(commit_hash);
    let api = bitbucket_api_base(&h.host)?;
    let url = format!(
        "{api}/repositories/{}/{}/commit/{enc}/statuses?pagelen=100",
        h.owner, h.repo
    );
    bitbucket_collect_pages(client, cred, &url, &h.host, |status| Some(bb_commit_status_to_pr_check(&status))).await
}

#[cfg(test)]
mod tests {
    use super::super::http_fixture::{reply, Fixture};
    use super::*;

    const DIFF: &str = "diff --git a/one.txt b/one.txt\n--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/two.txt b/two.txt\n@@ -1 +1 @@\n-c\n+d\n";

    fn copy_field(from: &Value, to: &mut Value, path: &[&str]) {
        let Some((key, rest)) = path.split_first() else {
            *to = from.clone();
            return;
        };
        match from {
            Value::Array(items) => {
                if to.is_null() {
                    *to = Value::Array(vec![json!({}); items.len()]);
                }
                for (item, slot) in items.iter().zip(to.as_array_mut().unwrap()) {
                    copy_field(item, slot, path);
                }
            }
            Value::Object(map) => {
                if let Some(value) = map.get(*key) {
                    copy_field(value, &mut to[*key], rest);
                }
            }
            _ => {}
        }
    }

    fn assert_fields_cover<T: serde::Serialize>(fields: &str, unmapped: &[&str], values: Value, map: impl Fn(&Value) -> T) {
        let full = json!({ "next": "https://api.bitbucket.org/2.0/x?page=2", "size": 51, "page": 1, "pagelen": 50, "values": values });
        let project = |dropped: &str| {
            let mut reply = Value::Null;
            for field in fields.split(',').filter(|field| *field != dropped) {
                copy_field(&full, &mut reply, &field.split('.').collect::<Vec<_>>());
            }
            reply
        };
        let projected = project("");
        assert!(projected.get("pagelen").is_none());
        for key in ["next", "size"] {
            assert_eq!(projected[key], full[key], "{key}");
        }
        let mapped = |reply: &Value| {
            let items = reply["values"].as_array().unwrap().iter().map(&map);
            serde_json::to_value(items.collect::<Vec<_>>()).unwrap()
        };
        let expected = mapped(&full);
        assert_eq!(mapped(&projected), expected);
        for field in fields.split(',').filter(|field| field.starts_with("values.")) {
            assert_ne!(mapped(&project(field)), expected, "{field} is requested but not used");
        }
        for (key, value) in expected[0].as_object().unwrap() {
            let empty = value.is_null() || value == "" || *value == json!([]);
            assert_eq!(empty, unmapped.contains(&key.as_str()), "{key} = {value}");
        }
    }

    fn account(name: &str) -> Value {
        json!({
            "type": "user",
            "uuid": format!("{{{name}}}"),
            "account_id": "557058:1",
            "nickname": name,
            "display_name": format!("{name} Example"),
            "links": {
                "self": { "href": format!("https://api.bitbucket.org/2.0/users/{name}") },
                "avatar": { "href": format!("https://avatar.example/{name}.png") },
                "html": { "href": format!("https://bitbucket.org/{name}/") }
            }
        })
    }

    #[test]
    fn requested_pull_request_fields_cover_the_mapper() {
        let endpoint = |branch: &str, hash: &str| {
            json!({
                "branch": { "name": branch, "links": {} },
                "commit": { "type": "commit", "hash": hash, "links": { "html": { "href": "https://bitbucket.org/c" } } },
                "repository": { "type": "repository", "full_name": "team/app", "name": "app", "uuid": "{r}" }
            })
        };
        let open = json!({
            "type": "pullrequest",
            "id": 7,
            "title": "Add search",
            "description": "Body",
            "summary": { "type": "rendered", "raw": "Body", "markup": "markdown", "html": "<p>Body</p>" },
            "state": "OPEN",
            "draft": true,
            "author": account("ada"),
            "source": endpoint("feature/search", "aaaaaaaaaaaa"),
            "destination": endpoint("main", "bbbbbbbbbbbb"),
            "merge_commit": { "hash": "cccccccccccc" },
            "closed_by": account("bob"),
            "comment_count": 3,
            "task_count": 1,
            "close_source_branch": true,
            "reason": "done",
            "created_on": "2026-01-02T03:04:05.678901+00:00",
            "updated_on": "2026-02-03T04:05:06.789012+00:00",
            "links": {
                "self": { "href": "https://api.bitbucket.org/2.0/repositories/team/app/pullrequests/7" },
                "html": { "href": "https://bitbucket.org/team/app/pull-requests/7" },
                "diff": { "href": "https://api.bitbucket.org/2.0/repositories/team/app/diff/a..b" }
            }
        });
        let mut superseded = open.clone();
        superseded["state"] = json!("SUPERSEDED");
        superseded["author"] = Value::Null;
        superseded["source"]["branch"] = json!({ "name": "gone" });
        superseded.as_object_mut().unwrap().remove("draft");
        assert_fields_cover(
            PULL_REQUEST_FIELDS,
            &["labels", "reviewers", "node_id"],
            json!([open, superseded]),
            bb_map_pr,
        );
    }

    #[test]
    fn requested_comment_fields_cover_the_mapper() {
        let comment = |id: u64, inline: Value, parent: Value| {
            json!({
                "type": "pullrequest_comment",
                "id": id,
                "created_on": "2026-01-02T03:04:05.678901+00:00",
                "updated_on": "2026-01-03T03:04:05.678901+00:00",
                "content": { "type": "rendered", "raw": "Please *fix*", "markup": "markdown", "html": "<p>Please</p>" },
                "user": account("ada"),
                "deleted": false,
                "pending": false,
                "inline": inline,
                "parent": parent,
                "resolution": { "type": "comment_resolution", "user": account("bob") },
                "pullrequest": { "type": "pullrequest", "id": 7, "title": "Add search" },
                "links": { "html": { "href": "https://bitbucket.org/team/app/pull-requests/7/_/diff#comment-1" } }
            })
        };
        let inline = |from: Value, to: Value| {
            json!({ "path": "src/a.rs", "from": from, "to": to, "start_from": null, "start_to": 3, "outdated": false })
        };
        let mut deleted = comment(13, Value::Null, Value::Null);
        deleted["deleted"] = json!(true);
        let mut anonymous = comment(14, Value::Null, Value::Null);
        for key in ["inline", "parent", "user", "deleted"] {
            anonymous.as_object_mut().unwrap().remove(key);
        }
        assert_fields_cover(
            COMMENT_FIELDS,
            &[],
            json!([
                comment(10, inline(Value::Null, json!(12)), json!({ "id": 9, "links": {} })),
                comment(11, inline(json!(8), Value::Null), Value::Null),
                comment(12, Value::Null, json!({ "id": 10 })),
                deleted,
                anonymous,
            ]),
            bb_map_comment,
        );
    }

    #[test]
    fn requested_commit_fields_cover_the_mapper() {
        let commit = |user: Value| {
            json!({
                "type": "commit",
                "hash": "0123456789abcdef0123456789abcdef01234567",
                "date": "2026-01-02T03:04:05+00:00",
                "author": { "type": "author", "raw": "Ada <ada@example.com>", "user": user },
                "committer": { "raw": "Bot <bot@example.com>" },
                "message": "Subject line\n\nBody",
                "summary": { "raw": "Subject line\n\nBody", "html": "<p>Subject line</p>" },
                "parents": [{ "type": "commit", "hash": "89abcdef" }],
                "repository": { "full_name": "team/app" },
                "links": { "html": { "href": "https://bitbucket.org/team/app/commits/0123456" } }
            })
        };
        let mut unlinked = commit(Value::Null);
        unlinked["author"].as_object_mut().unwrap().remove("user");
        assert_fields_cover(
            COMMIT_FIELDS,
            &["email"],
            json!([commit(account("ada")), commit(Value::Null), unlinked]),
            bb_map_commit,
        );
    }

    #[test]
    fn file_diff_matches_the_full_split() {
        for diff in [DIFF, "", "no header\n", "preamble\ndiff --git a/x b/x\nno newline", "diff --git a/x b/x\n1\ndiff --git a/x b/x\n2\n"] {
            for path in ["one.txt", "two.txt", "x", "missing", ""] {
                let expected = split_unified_diff_by_file(diff).into_iter().find(|(p, _)| p == path).map(|(_, d)| d);
                assert_eq!(file_diff(diff, path).map(str::to_owned), expected, "{path} in {diff:?}");
            }
        }
    }

    #[test]
    fn file_diff_finds_names_with_spaces_and_renames() {
        let plan = "diff --git a/Plan b/notes.txt b/Plan b/notes.txt\n@@ -1 +1 @@\n-a\n+b\n";
        let notes = "diff --git a/notes.txt b/notes.txt\n@@ -1 +1 @@\n-c\n+d\n";
        let moved = "diff --git a/old.txt b/new name.txt\nsimilarity index 90%\nrename from old.txt\nrename to new name.txt\n@@ -1 +1 @@\n-e\n+f\n";
        let diff = format!("{plan}{notes}{moved}");
        for (path, expected) in [("Plan b/notes.txt", Some(plan)), ("notes.txt", Some(notes)), ("new name.txt", Some(moved)), ("name.txt", None), ("old.txt", None)] {
            assert_eq!(file_diff(&diff, path), expected, "{path}");
        }
    }

    #[test]
    fn file_diff_finds_the_names_git_writes_in_quotes() {
        let names = ["we\"ird.txt", "back\\slash.txt", "tab\there.txt", "ä ö.txt", "a \"b/c.txt", "plain.txt"];
        let headers = [
            r#""a/we\"ird.txt" "b/we\"ird.txt""#,
            r#""a/back\\slash.txt" "b/back\\slash.txt""#,
            r#""a/tab\there.txt" "b/tab\there.txt""#,
            r#""a/\303\244 \303\266.txt" "b/\303\244 \303\266.txt""#,
            r#""a/a \"b/c.txt" "b/a \"b/c.txt""#,
            "a/plain.txt b/plain.txt",
        ];
        let sections = headers.iter().enumerate().map(|(n, names)| format!("diff --git {names}\n@@ -1 +1 @@\n-{n}\n+x\n")).collect::<Vec<_>>();
        let diff = sections.concat();
        for (name, section) in names.iter().zip(&sections) {
            assert_eq!(file_diff(&diff, name), Some(section.as_str()), "{name}");
        }
        assert_eq!(split_unified_diff_by_file(&diff).iter().map(|(path, _)| path.as_str()).collect::<Vec<_>>(), names);
        for missing in ["ird.txt", "we\\\"ird.txt", "c.txt", "b/c.txt", "\"b/we\\\"ird.txt\"", ""] {
            assert_eq!(file_diff(&diff, missing), None, "{missing}");
        }

        let to_quoted = "diff --git a/plain.txt \"b/we\\\"ird.txt\"\nsimilarity index 90%\nrename from plain.txt\nrename to \"we\\\"ird.txt\"\n@@ -1 +1 @@\n-a\n+b\n";
        let to_plain = "diff --git \"a/we\\\"ird.txt\" b/plain.txt\nsimilarity index 90%\nrename from \"we\\\"ird.txt\"\nrename to plain.txt\n@@ -1 +1 @@\n-a\n+b\n";
        assert_eq!(file_diff(to_quoted, "we\"ird.txt"), Some(to_quoted));
        assert_eq!(file_diff(to_quoted, "plain.txt"), None);
        assert_eq!(file_diff(to_plain, "plain.txt"), Some(to_plain));
        assert_eq!(file_diff(to_plain, "we\"ird.txt"), None);
        assert_eq!(file_diff("diff --git \"a/x\\q\" \"b/x\\q\"\n@@ -1 +1 @@\n", "x\\q"), None);
    }

    #[tokio::test]
    async fn repeated_clicks_reuse_the_diff_until_the_revisions_move() {
        let revisions = Arc::new(Mutex::new("aaaaaaaaaaaa%0Dbbbbbbbbbbbb".to_owned()));
        let current = revisions.clone();
        let server = Fixture::start(move |line, _| {
            if line.contains("/pullrequests/7/diff") {
                let location = format!("Location: /diff/w/r:{}?from_pullrequest_id=7\r\n", current.lock().unwrap());
                return reply(302, &location, "");
            }
            reply(200, "", DIFF)
        });
        let cred = HttpsCredential { username: Some("user".into()), password: "fixture".into() };
        let direct = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = format!("{}/pullrequests/7/diff", server.url);
        for _ in 0..3 {
            assert_eq!(bb_diff(&client, &direct, &cred, "fixture", &url).await.unwrap().as_str(), DIFF);
        }
        assert_eq!(server.requests().iter().filter(|line| line.contains("/diff/w/r:")).count(), 1);
        *revisions.lock().unwrap() = "cccccccccccc%0Dbbbbbbbbbbbb".into();
        bb_diff(&client, &direct, &cred, "fixture", &url).await.unwrap();
        assert_eq!(server.requests().iter().filter(|line| line.contains("/diff/w/r:")).count(), 2);
    }

    #[tokio::test]
    async fn unpinned_diff_responses_are_never_cached() {
        let server = Fixture::start(|_, _| reply(200, "", DIFF));
        let cred = HttpsCredential { username: Some("user".into()), password: "fixture".into() };
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = format!("{}/pullrequests/8/diff", server.url);
        for _ in 0..2 {
            bb_diff(&client, &client, &cred, "fixture", &url).await.unwrap();
        }
        assert_eq!(server.requests().len(), 2);
    }

    #[test]
    fn diff_cache_stays_within_its_byte_cap() {
        let mut cache = DiffCache::default();
        let half = Arc::new("x".repeat(DIFF_CACHE_BYTES / 2));
        for url in ["a", "b", "c"] {
            cache.store(url, &half);
        }
        assert!(cache.get("a").is_none() && cache.get("b").is_some() && cache.get("c").is_some());
        cache.store("huge", &Arc::new("x".repeat(DIFF_CACHE_BYTES + 1)));
        assert!(cache.get("huge").is_none() && cache.get("c").is_some());
    }
}
