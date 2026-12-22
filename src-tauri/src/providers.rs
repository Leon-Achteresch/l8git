use crate::coded;
use crate::error::{required, Label};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::credentials::{https_credential, HttpsCredential};

#[derive(Serialize)]
pub struct RemoteRepo {
    pub name: String,
    pub full_name: String,
    pub clone_url: String,
    pub description: Option<String>,
    pub private: bool,
    pub default_branch: Option<String>,
}

const HTTP_CLIENT_LIFETIME: Duration = Duration::from_secs(5 * 60);

pub(crate) type SharedClient = Mutex<Option<(Instant, reqwest::Client)>>;

pub(crate) fn http_client() -> Result<reqwest::Client, String> {
    static SHARED: SharedClient = Mutex::new(None);
    shared_client(&SHARED, gitlab_safe_redirects())
}

fn gitlab_safe_redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        let leaves_gitlab = attempt.previous().first().is_some_and(|start| {
            start.path().starts_with("/api/v4/") && start.origin() != attempt.url().origin()
        });
        if leaves_gitlab {
            return attempt.stop();
        }
        reqwest::redirect::Policy::default().redirect(attempt)
    })
}

pub(crate) fn http_client_without_redirects() -> Result<reqwest::Client, String> {
    static SHARED: SharedClient = Mutex::new(None);
    shared_client(&SHARED, reqwest::redirect::Policy::none())
}

pub(crate) async fn read_capped(mut response: reqwest::Response, limit: usize) -> reqwest::Result<Option<Vec<u8>>> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if body.len() + chunk.len() > limit {
            return Ok(None);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}

pub(crate) fn shared_client(shared: &SharedClient, redirects: reqwest::redirect::Policy) -> Result<reqwest::Client, String> {
    let mut shared = shared.lock().unwrap_or_else(|error| error.into_inner());
    if let Some((created, client)) = shared.as_ref() {
        if created.elapsed() < HTTP_CLIENT_LIFETIME {
            return Ok(client.clone());
        }
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .pool_idle_timeout(Duration::from_secs(30))
        .redirect(redirects)
        .build()
        .map_err(|e| format!("HTTP-Client: {e}"))?;
    *shared = Some((Instant::now(), client.clone()));
    Ok(client)
}

fn github_api_base(host: &str) -> String {
    if crate::pr::detect_provider(host) == crate::pr::Provider::Gitea {
        return crate::pr::gitea_api_base(host);
    }
    crate::pr::github_api_base(host)
}

fn bitbucket_secret_likely_jwt(secret: &str) -> bool {
    let parts: Vec<&str> = secret.split('.').collect();
    parts.len() >= 3
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.len() <= 2048
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        })
}

pub(crate) async fn bitbucket_send_authed(
    client: &reqwest::Client,
    url: &str,
    cred: &HttpsCredential,
    host: &str,
) -> Result<reqwest::Response, String> {
    let basic_b64 = cred.username.as_ref().filter(|u| !u.is_empty()).map(|user| {
        base64::engine::general_purpose::STANDARD.encode(format!("{user}:{}", cred.password))
    });
    let mut res = if let Some(ref b64) = basic_b64 {
        client
            .get(url)
            .header("User-Agent", "l8git")
            .header("Authorization", format!("Basic {b64}"))
            .send()
            .await
            .map_err(|e| format!("Bitbucket: {e}"))?
    } else if bitbucket_secret_likely_jwt(&cred.password) {
        client
            .get(url)
            .header("User-Agent", "l8git")
            .header("Authorization", format!("Bearer {}", cred.password))
            .send()
            .await
            .map_err(|e| format!("Bitbucket: {e}"))?
    } else {
        return Err(coded!(BitbucketUsernameMissing, host = host));
    };
    if res.status() == reqwest::StatusCode::UNAUTHORIZED && basic_b64.is_some() {
        res = client
            .get(url)
            .header("User-Agent", "l8git")
            .header("Authorization", format!("Bearer {}", cred.password))
            .send()
            .await
            .map_err(|e| format!("Bitbucket: {e}"))?;
    }
    Ok(res)
}

pub(crate) async fn bitbucket_collect_paginated_values(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    start_url: &str,
    host: &str,
) -> Result<Vec<Value>, String> {
    bitbucket_collect_pages(client, cred, start_url, host, Some).await
}

async fn bitbucket_collect_pages<T>(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    start_url: &str,
    host: &str,
    keep: impl Fn(Value) -> Option<T>,
) -> Result<Vec<T>, String> {
    const MAX_PAGES: usize = 500;
    let expected_host = reqwest::Url::parse(start_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .ok_or_else(|| coded!(BitbucketInvalidApiUrl))?;
    let mut out = Vec::new();
    let mut next: Option<String> = Some(start_url.to_string());
    let mut pages = 0usize;
    while let Some(url) = next.take() {
        pages += 1;
        if pages > MAX_PAGES {
            return Err(coded!(BitbucketPageLimit));
        }
        let page_host = reqwest::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));
        if page_host.as_deref() != Some(expected_host.as_str()) {
            return Err(coded!(BitbucketForeignHost));
        }
        let res = bitbucket_send_authed(client, &url, cred, host).await?;
        if res.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(coded!(BitbucketCredentialsRejected, host = host));
        }
        if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
            let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
            return Err(format!("Bitbucket: {}", body.trim()));
        }
        let mut root: Value = res.json().await.map_err(|e| format!("Bitbucket: {e}"))?;
        if let Some(Value::Array(values)) = root.get_mut("values").map(Value::take) {
            out.extend(values.into_iter().filter_map(&keep));
        }
        if let Some(n) = root["next"].as_str() {
            if !n.is_empty() {
                next = Some(n.to_string());
            }
        }
    }
    Ok(out)
}

fn bitbucket_remote_repo_from_value(v: &Value) -> Option<RemoteRepo> {
    let slug = v["slug"].as_str().unwrap_or("").to_string();
    let full_name = v["full_name"].as_str().unwrap_or("").to_string();
    let description = v["description"].as_str().map(|s| s.to_string());
    let private = v["is_private"].as_bool().unwrap_or(false);
    let default_branch = v["mainbranch"]["name"]
        .as_str()
        .map(|s| s.to_string());
    let mut clone_url = String::new();
    if let Some(clones) = v["links"]["clone"].as_array() {
        for c in clones {
            if c["name"].as_str() == Some("https") {
                if let Some(h) = c["href"].as_str() {
                    clone_url = h.to_string();
                    break;
                }
            }
        }
        if clone_url.is_empty() {
            if let Some(c) = clones.first() {
                if let Some(h) = c["href"].as_str() {
                    clone_url = h.to_string();
                }
            }
        }
    }
    if clone_url.is_empty() {
        return None;
    }
    Some(RemoteRepo {
        name: slug,
        full_name,
        clone_url,
        description,
        private,
        default_branch,
    })
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct GithubRepoRow {
    name: Value,
    full_name: Value,
    clone_url: Value,
    description: Value,
    private: Value,
    default_branch: Value,
}

struct GithubRepoPage {
    repos: Vec<RemoteRepo>,
    more: bool,
    last: u32,
}

fn last_page(links: &str) -> Option<u32> {
    let link = links.split(',').find(|link| link.contains("rel=\"last\""))?;
    let url = link.split_once('<')?.1.split_once('>')?.0;
    let url = reqwest::Url::parse(url).ok()?;
    let page = url.query_pairs().find(|(name, _)| name == "page")?.1.parse();
    page.ok()
}

async fn github_page(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    page: u32,
) -> Result<GithubRepoPage, String> {
    let url = format!(
        "{}/user/repos?per_page=100&limit=100&sort=updated&page={page}",
        github_api_base(host)
    );
    let res = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "l8git")
        .header("Authorization", format!("Bearer {}", cred.password))
        .send()
        .await
        .map_err(|e| format!("GitHub: {e}"))?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(coded!(ProviderSignInRequired, provider = "GitHub", host = host));
    }
    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        return Err(format!("GitHub: {}", body.trim()));
    }
    let linked = crate::pr::has_next_page(&res);
    let last = res
        .headers()
        .get(reqwest::header::LINK)
        .and_then(|links| last_page(links.to_str().ok()?))
        .unwrap_or(page);
    let rows: Vec<GithubRepoRow> = res.json().await.map_err(|e| format!("GitHub: {e}"))?;
    let more = linked || rows.len() >= 100;
    let text = |value: &Value| value.as_str().map(str::to_string);
    let repos = rows
        .iter()
        .filter_map(|row| {
            Some(RemoteRepo {
                clone_url: text(&row.clone_url).filter(|url| !url.is_empty())?,
                name: text(&row.name).unwrap_or_default(),
                full_name: text(&row.full_name).unwrap_or_default(),
                description: text(&row.description),
                private: row.private.as_bool().unwrap_or(false),
                default_branch: text(&row.default_branch),
            })
        })
        .collect();
    Ok(GithubRepoPage { repos, more, last })
}

async fn github_list(host: &str) -> Result<Vec<RemoteRepo>, String> {
    let cred = https_credential(host).await?;
    let client = http_client()?;
    // Paginate: GitHub returns max 100 per page; large GHE installations can
    // have thousands of repos. We fetch up to 20 pages (2 000 repos) which
    // covers virtually all real-world cases.
    const MAX_PAGES: u32 = 20;
    let fetch = |page| github_page(&client, &cred, host, page);
    let first = fetch(1).await?;
    let last = first.last.min(MAX_PAGES);
    let mut out = first.repos;
    let mut more = first.more;
    let mut next = 2;
    while more && next <= MAX_PAGES {
        let ahead = |page| async move {
            match page <= last {
                true => Some(fetch(page).await),
                false => None,
            }
        };
        let (a, b, c) = tokio::join!(fetch(next), ahead(next + 1), ahead(next + 2));
        for page in [Some(a), b, c].into_iter().flatten() {
            if !more {
                break;
            }
            let page = page?;
            out.extend(page.repos);
            more = page.more;
            next += 1;
        }
    }
    Ok(out)
}

async fn gitlab_list(host: &str) -> Result<Vec<RemoteRepo>, String> {
    let cred = https_credential(host).await?;
    let client = http_client()?;
    let base = format!("https://{host}");
    let url = format!(
        "{}/api/v4/projects?membership=true&per_page=100&order_by=last_activity_at",
        base.trim_end_matches('/')
    );
    let res = client
        .get(&url)
        .header("User-Agent", "l8git")
        .header("PRIVATE-TOKEN", cred.password)
        .send()
        .await
        .map_err(|e| format!("GitLab: {e}"))?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(coded!(ProviderSignInRequired, provider = "GitLab", host = host));
    }
    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        return Err(format!("GitLab: {}", body.trim()));
    }
    let arr: Vec<Value> = res.json().await.map_err(|e| format!("GitLab: {e}"))?;
    let mut out = Vec::new();
    for v in arr {
        let name = v["name"].as_str().unwrap_or("").to_string();
        let full_name = v["path_with_namespace"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let clone_url = v["http_url_to_repo"].as_str().unwrap_or("").to_string();
        if clone_url.is_empty() {
            continue;
        }
        let description = v["description"].as_str().map(|s| s.to_string());
        let private = v["visibility"].as_str() == Some("private");
        let default_branch = v["default_branch"].as_str().map(|s| s.to_string());
        out.push(RemoteRepo {
            name,
            full_name,
            clone_url,
            description,
            private,
            default_branch,
        });
    }
    Ok(out)
}

async fn bitbucket_list(host: &str) -> Result<Vec<RemoteRepo>, String> {
    let cred = https_credential(host).await?;
    let client = http_client()?;
    let workspaces_url = "https://api.bitbucket.org/2.0/user/workspaces?pagelen=100";
    let workspace_rows =
        bitbucket_collect_paginated_values(&client, &cred, workspaces_url, host).await?;
    let mut workspace_slugs: Vec<String> = Vec::new();
    for row in workspace_rows {
        let slug = row
            .get("workspace")
            .and_then(|w| w.get("slug"))
            .and_then(|s| s.as_str());
        if let Some(s) = slug {
            if !s.is_empty() {
                workspace_slugs.push(s.to_string());
            }
        }
    }
    workspace_slugs.sort();
    workspace_slugs.dedup();
    let list = |workspace: Option<&String>| {
        let url = workspace
            .map(|slug| format!("https://api.bitbucket.org/2.0/repositories/{slug}?pagelen=100"));
        let (client, cred) = (&client, &cred);
        async move {
            match url {
                Some(url) => {
                    let keep = |row: Value| bitbucket_remote_repo_from_value(&row);
                    bitbucket_collect_pages(client, cred, &url, host, keep).await
                }
                None => Ok(Vec::new()),
            }
        }
    };
    let mut out: Vec<RemoteRepo> = Vec::new();
    for group in workspace_slugs.chunks(3) {
        let (a, b, c) = tokio::join!(list(group.first()), list(group.get(1)), list(group.get(2)));
        for repos in [a, b, c] {
            out.extend(repos?);
        }
    }
    out.sort_by(|a, b| a.full_name.cmp(&b.full_name));
    Ok(out)
}

#[derive(Serialize)]
pub struct CreatedRepo {
    pub clone_url: String,
    pub ssh_url: Option<String>,
    pub full_name: String,
    pub web_url: Option<String>,
}

fn validate_repo_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err(required(Label::RepoName));
    }
    if name.len() > 100 {
        return Err(coded!(RepoNameTooLong));
    }
    // Allow letters, digits and the characters commonly accepted as repo slugs.
    let ok = name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !ok {
        return Err(coded!(RepoNameInvalidChars));
    }
    Ok(())
}

async fn github_create(
    host: &str,
    name: &str,
    private: bool,
    description: Option<&str>,
) -> Result<CreatedRepo, String> {
    let cred = https_credential(host).await?;
    let client = http_client()?;
    let url = format!("{}/user/repos", github_api_base(host));
    let mut body = serde_json::json!({
        "name": name,
        "private": private,
        "auto_init": false,
    });
    if let Some(d) = description.filter(|d| !d.is_empty()) {
        body["description"] = Value::String(d.to_string());
    }
    let res = client
        .post(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "l8git")
        .header("Authorization", format!("Bearer {}", cred.password))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("GitHub: {e}"))?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(coded!(ProviderSignInRequired, provider = "GitHub", host = host));
    }
    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let status = res.status();
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        let msg = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v["message"].as_str().map(|s| s.to_string()))
            .unwrap_or_else(|| body.trim().to_string());
        return Err(format!("GitHub ({status}): {msg}"));
    }
    let v: Value = res.json().await.map_err(|e| format!("GitHub: {e}"))?;
    let clone_url = v["clone_url"].as_str().unwrap_or("").to_string();
    if clone_url.is_empty() {
        return Err(coded!(ProviderNoCloneUrl, provider = "GitHub"));
    }
    Ok(CreatedRepo {
        clone_url,
        ssh_url: v["ssh_url"].as_str().map(|s| s.to_string()),
        full_name: v["full_name"].as_str().unwrap_or(name).to_string(),
        web_url: v["html_url"].as_str().map(|s| s.to_string()),
    })
}

async fn gitlab_create(
    host: &str,
    name: &str,
    private: bool,
    description: Option<&str>,
) -> Result<CreatedRepo, String> {
    let cred = https_credential(host).await?;
    let client = http_client()?;
    let base = format!("https://{host}");
    let url = format!("{}/api/v4/projects", base.trim_end_matches('/'));
    let mut body = serde_json::json!({
        "name": name,
        "visibility": if private { "private" } else { "public" },
    });
    if let Some(d) = description.filter(|d| !d.is_empty()) {
        body["description"] = Value::String(d.to_string());
    }
    let res = client
        .post(&url)
        .header("User-Agent", "l8git")
        .header("PRIVATE-TOKEN", cred.password)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("GitLab: {e}"))?;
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
        return Err(format!("GitLab ({status}): {msg}"));
    }
    let v: Value = res.json().await.map_err(|e| format!("GitLab: {e}"))?;
    let clone_url = v["http_url_to_repo"].as_str().unwrap_or("").to_string();
    if clone_url.is_empty() {
        return Err(coded!(ProviderNoCloneUrl, provider = "GitLab"));
    }
    Ok(CreatedRepo {
        clone_url,
        ssh_url: v["ssh_url_to_repo"].as_str().map(|s| s.to_string()),
        full_name: v["path_with_namespace"].as_str().unwrap_or(name).to_string(),
        web_url: v["web_url"].as_str().map(|s| s.to_string()),
    })
}

async fn bitbucket_first_workspace(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
) -> Result<String, String> {
    let workspaces_url = "https://api.bitbucket.org/2.0/user/workspaces?pagelen=100";
    let rows = bitbucket_collect_paginated_values(client, cred, workspaces_url, host).await?;
    for row in rows {
        if let Some(s) = row
            .get("workspace")
            .and_then(|w| w.get("slug"))
            .and_then(|s| s.as_str())
        {
            if !s.is_empty() {
                return Ok(s.to_string());
            }
        }
    }
    Err(coded!(BitbucketNoWorkspace))
}

async fn bitbucket_create(
    host: &str,
    name: &str,
    private: bool,
    description: Option<&str>,
) -> Result<CreatedRepo, String> {
    let cred = https_credential(host).await?;
    let client = http_client()?;
    let workspace = bitbucket_first_workspace(&client, &cred, host).await?;
    // Bitbucket uses a slug in the URL; lowercase is the safest normalisation.
    let slug = name.to_ascii_lowercase();
    let url = format!("https://api.bitbucket.org/2.0/repositories/{workspace}/{slug}");
    let mut body = serde_json::json!({
        "scm": "git",
        "is_private": private,
        "name": name,
    });
    if let Some(d) = description.filter(|d| !d.is_empty()) {
        body["description"] = Value::String(d.to_string());
    }

    let basic_b64 = cred
        .username
        .as_ref()
        .filter(|u| !u.is_empty())
        .map(|user| {
            base64::engine::general_purpose::STANDARD
                .encode(format!("{user}:{}", cred.password))
        });
    let req = client
        .post(&url)
        .header("User-Agent", "l8git")
        .header("Accept", "application/json")
        .json(&body);
    let req = if let Some(ref b64) = basic_b64 {
        req.header("Authorization", format!("Basic {b64}"))
    } else if bitbucket_secret_likely_jwt(&cred.password) {
        req.header("Authorization", format!("Bearer {}", cred.password))
    } else {
        return Err(coded!(BitbucketUsernameMissing, host = host));
    };
    let res = req.send().await.map_err(|e| format!("Bitbucket: {e}"))?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(coded!(ProviderSignInRequired, provider = "Bitbucket", host = host));
    }
    if !res.status().is_success() {
        if let Some(error) = crate::provider_rate_limit::response_error(&res) { return Err(error); }
        let status = res.status();
        let response_status = res.status();
        let body = res.text().await.unwrap_or_default();
        if let Some(error) = crate::provider_rate_limit::body_error(response_status, &body) { return Err(error); }
        let msg = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v["error"]["message"].as_str().map(|s| s.to_string()))
            .unwrap_or_else(|| body.trim().to_string());
        return Err(format!("Bitbucket ({status}): {msg}"));
    }
    let v: Value = res.json().await.map_err(|e| format!("Bitbucket: {e}"))?;
    let repo = bitbucket_remote_repo_from_value(&v)
        .ok_or_else(|| coded!(ProviderNoCloneUrl, provider = "Bitbucket"))?;
    let ssh_url = v["links"]["clone"].as_array().and_then(|clones| {
        clones.iter().find_map(|c| {
            if c["name"].as_str() == Some("ssh") {
                c["href"].as_str().map(|s| s.to_string())
            } else {
                None
            }
        })
    });
    let web_url = v["links"]["html"]["href"].as_str().map(|s| s.to_string());
    Ok(CreatedRepo {
        clone_url: repo.clone_url,
        ssh_url,
        full_name: repo.full_name,
        web_url,
    })
}

/// Create a new repository on the provider hosted at `host` and return its
/// clone URL so the caller can wire it up as a git remote.
#[tauri::command]
pub async fn create_remote_repo(
    host: String,
    name: String,
    private: bool,
    description: Option<String>,
) -> Result<CreatedRepo, String> {
    let h = host.trim();
    if h.is_empty() {
        return Err(required(Label::Host));
    }
    let name = name.trim().to_string();
    validate_repo_name(&name)?;
    let description = description.map(|d| d.trim().to_string());
    let desc = description.as_deref();
    if h.eq_ignore_ascii_case("dev.azure.com") {
        return Err(coded!(AzureCreateUnsupported));
    }
    match crate::pr::detect_provider(h) {
        crate::pr::Provider::GitLab => gitlab_create(h, &name, private, desc).await,
        crate::pr::Provider::Bitbucket => bitbucket_create(h, &name, private, desc).await,
        crate::pr::Provider::GitHub | crate::pr::Provider::Gitea => {
            github_create(h, &name, private, desc).await
        }
        crate::pr::Provider::Unsupported => match github_create(h, &name, private, desc).await {
            Ok(repo) => Ok(repo),
            Err(_) => gitlab_create(h, &name, private, desc).await,
        },
    }
}

#[tauri::command]
pub async fn list_remote_repos(host: String) -> Result<Vec<RemoteRepo>, String> {
    let h = host.trim();
    if h.is_empty() {
        return Err(required(Label::Host));
    }
    if h.eq_ignore_ascii_case("dev.azure.com") {
        return Err(coded!(AzureListUnsupported));
    }
    match crate::pr::detect_provider(h) {
        crate::pr::Provider::GitLab => gitlab_list(h).await,
        crate::pr::Provider::Bitbucket => bitbucket_list(h).await,
        crate::pr::Provider::GitHub | crate::pr::Provider::Gitea => github_list(h).await,
        crate::pr::Provider::Unsupported => match github_list(h).await {
            Ok(repos) => Ok(repos),
            Err(_) => gitlab_list(h).await,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::last_page;

    #[test]
    fn last_page_comes_from_the_link_header() {
        let next = "<https://api.github.com/user/repos?per_page=100&page=2>; rel=\"next\"";
        let last = "<https://api.github.com/user/repos?per_page=100&page=7>; rel=\"last\"";
        assert_eq!(last_page(&format!("{next}, {last}")), Some(7));
        assert_eq!(last_page(next), None);
        assert_eq!(last_page(""), None);
    }
}
