use super::*;

const REVIEW_READS: usize = 8;

pub(super) fn gitea_file_status(file: &mut PrFile) {
    match file.status.as_str() {
        "deleted" => file.status = "removed".into(),
        "changed" => file.status = "modified".into(),
        _ => {}
    }
}

fn gitea_map_review(r: &Value) -> Option<PrReview> {
    let review = gh_map_review(r);
    let state = match review.state.as_str() {
        "REQUEST_REVIEW" => return None,
        _ if r["dismissed"].as_bool() == Some(true) => "DISMISSED",
        "REQUEST_CHANGES" => "CHANGES_REQUESTED",
        "COMMENT" => "COMMENTED",
        state => state,
    };
    Some(PrReview { state: state.to_string(), ..review })
}

fn gitea_map_review_comment(c: &Value) -> PrComment {
    let line = [&c["position"], &c["original_position"]]
        .into_iter()
        .filter_map(Value::as_u64)
        .find(|line| *line > 0);
    PrComment { line, thread_id: None, ..gh_map_review_comment(c) }
}

pub(super) async fn gitea_conversation(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    repo_url: &str,
    number: u64,
) -> Result<PrConversation, String> {
    let repo_url = repo_url.trim_end_matches('/');
    let issue_url = format!("{repo_url}/issues/{number}/comments");
    let reviews_url = format!("{repo_url}/pulls/{number}/reviews");
    let issue = async {
        let response = github_request(client, cred, reqwest::Method::GET, &issue_url, None).await?;
        github_read_json(response, host).await
    };
    let (issue, reviews) = tokio::try_join!(
        issue,
        gh_list(client, cred, host, &reviews_url, None, MAX_CONVERSATION_PAGES, |review| review),
    )?;

    let slots = Arc::new(Semaphore::new(REVIEW_READS));
    let mut reads = JoinSet::new();
    let commented = reviews
        .iter()
        .filter(|review| review["comments_count"].as_u64() != Some(0))
        .filter_map(|review| review["id"].as_u64());
    for (at, id) in commented.enumerate() {
        let (client, slots, host) = (client.clone(), slots.clone(), host.to_owned());
        let cred = HttpsCredential { username: cred.username.clone(), password: cred.password.clone() };
        let url = format!("{reviews_url}/{id}/comments");
        reads.spawn(async move {
            let _slot = slots.acquire().await.map_err(|error| error.to_string())?;
            let response = github_request(&client, &cred, reqwest::Method::GET, &url, None).await?;
            let comments = into_array(github_read_json(response, &host).await?);
            Ok::<_, String>((at, comments.iter().map(gitea_map_review_comment).collect::<Vec<_>>()))
        });
    }
    let mut inline = Vec::new();
    while let Some(read) = reads.join_next().await {
        inline.push(read.map_err(|error| error.to_string())??);
    }
    inline.sort_unstable_by_key(|(at, _)| *at);

    let mut comments = into_array(issue).iter().map(gh_map_issue_comment).collect::<Vec<_>>();
    comments.extend(inline.into_iter().flat_map(|(_, comments)| comments));
    Ok(PrConversation { comments, reviews: reviews.iter().filter_map(gitea_map_review).collect() })
}

async fn gitea_diff(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    pull_url: &str,
    expected: Option<&guards::PatchPins>,
) -> Result<Arc<String>, String> {
    let revisions = || guards::read_github_patch_pins(client, cred, host, pull_url);
    let current = match (expected, revisions().await) {
        (Some(expected), current) => {
            guards::require_current(expected, current?)?;
            Some(expected.clone())
        }
        (None, current) => current.ok(),
    };
    let key = current.as_ref().map(|pins| pins.cache_key(pull_url));
    if let Some(diff) = key.as_deref().and_then(|key| diff_cache().get(key)) {
        return Ok(diff);
    }
    let url = format!("{pull_url}.diff");
    let response = github_request(client, cred, reqwest::Method::GET, &url, None).await?;
    let response = github_checked(response, host).await?;
    let diff = response.text().await.map(Arc::new).map_err(|error| format!("Gitea: {error}"))?;
    if let (Some(pins), Some(key)) = (current, key) {
        match revisions().await {
            Ok(after) if after == pins => diff_cache().store(&key, &diff),
            after if expected.is_some() => guards::require_current(&pins, after?)?,
            _ => {}
        }
    }
    Ok(diff)
}

pub(super) async fn gitea_file_patch(
    client: &reqwest::Client,
    cred: &HttpsCredential,
    host: &str,
    pull_url: &str,
    target_path: &str,
    expected: Option<&guards::PatchPins>,
) -> Result<Option<String>, String> {
    let diff = gitea_diff(client, cred, host, pull_url, expected).await?;
    Ok(file_diff(&diff, target_path).map(|section| {
        section.find("\n@@ ").map_or_else(String::new, |at| section[at + 1..].to_owned())
    }))
}

#[cfg(test)]
mod tests {
    use super::super::http_fixture::{reply, Fixture};
    use super::*;
    use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};

    const BASE: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const DIFF: &str = concat!(
        "diff --git a/Plan b/notes.txt b/Plan b/notes.txt\n--- a/Plan b/notes.txt\n+++ b/Plan b/notes.txt\n@@ -1 +1 @@\n-x\n+y\n",
        "diff --git a/notes.txt b/notes.txt\nindex 1..2 100644\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@ fn a\n-a\n+b\n@@ -9 +9 @@\n-c\n+d\n",
        "diff --git a/old.txt b/new name.txt\nsimilarity index 90%\nrename from old.txt\nrename to new name.txt\n--- a/old.txt\n+++ b/new name.txt\n@@ -2 +2 @@\n-e\n+f\n",
        "diff --git a/logo.png b/logo.png\nindex 1..2 100644\nBinary files a/logo.png and b/logo.png differ\n",
        "diff --git \"a/we\\\"ird\\\\name.txt\" \"b/we\\\"ird\\\\name.txt\"\nindex 1..2 100644\n--- \"a/we\\\"ird\\\\name.txt\"\n+++ \"b/we\\\"ird\\\\name.txt\"\n@@ -3 +3 @@\n-g\n+h\n",
    );

    fn setup() -> (reqwest::Client, HttpsCredential) {
        (
            reqwest::Client::builder().no_proxy().build().unwrap(),
            HttpsCredential { username: None, password: "fixture".into() },
        )
    }

    fn query(line: &str, name: &str) -> Option<usize> {
        line.split(['?', '&', ' ']).find_map(|part| part.strip_prefix(name)?.parse().ok())
    }

    #[tokio::test]
    async fn conversation_reads_every_review_page_and_its_inline_comments() {
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let (running, highest) = (active.clone(), peak.clone());
        let server = Fixture::start(move |line, _| {
            let path = line.split(' ').nth(1).unwrap();
            if path.starts_with("/repos/o/r/issues/7/comments") {
                let rows = (0..120).map(|n| json!({ "id": n + 1, "user": { "login": "ann" }, "body": format!("issue {n}"), "created_at": "2026-01-01T00:00:00Z" })).collect::<Vec<_>>();
                return reply(200, "X-Total-Count: 120\r\n", &json!(rows).to_string());
            }
            if path.starts_with("/repos/o/r/pulls/7/reviews?") {
                let (limit, page) = (query(line, "limit=").unwrap_or(30).min(50), query(line, "page=").unwrap_or(1));
                let rows = ((page - 1) * limit..123.min(page * limit))
                    .map(|n| json!({
                        "id": 1000 + n, "user": { "login": "bob" }, "body": "", "submitted_at": "2026-01-02T00:00:00Z",
                        "state": (["APPROVED", "REQUEST_CHANGES", "COMMENT", "REQUEST_REVIEW"][n % 4]),
                        "dismissed": n == 4, "comments_count": if n % 4 == 2 { 2 } else { 0 },
                    }))
                    .collect::<Vec<_>>();
                return reply(200, "X-Total-Count: 123\r\n", &json!(rows).to_string());
            }
            if let Some(id) = path.strip_prefix("/repos/o/r/pulls/7/reviews/").and_then(|rest| rest.strip_suffix("/comments")) {
                highest.fetch_max(running.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(5));
                running.fetch_sub(1, Ordering::SeqCst);
                let row = |n: u64, position: u64, original: u64| json!({
                    "id": id.parse::<u64>().unwrap() * 10 + n, "user": { "login": "bob" }, "body": id, "path": "src/a.rs",
                    "position": position, "original_position": original, "created_at": "2026-01-02T00:00:00Z",
                });
                return reply(200, "", &json!([row(1, 15, 0), row(2, 0, 9)]).to_string());
            }
            reply(404, "", "{\"message\":\"not found\"}")
        });
        let (client, cred) = setup();
        let conversation = gitea_conversation(&client, &cred, "fixture", &format!("{}/repos/o/r/", server.url), 7).await.unwrap();

        let reviewed = (0..123).filter(|n| n % 4 == 2).count();
        assert_eq!(conversation.comments.len(), 120 + reviewed * 2);
        assert_eq!(conversation.comments.iter().filter(|c| c.kind == "issue").count(), 120);
        let inline = conversation.comments.iter().filter(|c| c.kind == "inline").collect::<Vec<_>>();
        assert_eq!((inline[0].id.as_str(), inline[0].line, inline[0].file_path.as_deref()), ("10021", Some(15), Some("src/a.rs")));
        assert_eq!((inline[1].line, inline[1].thread_id.as_deref(), inline[1].in_reply_to.as_deref()), (Some(9), None, None));
        assert!(inline.windows(2).all(|pair| pair[0].id < pair[1].id));

        assert_eq!(conversation.reviews.len(), (0..123).filter(|n| n % 4 != 3).count());
        let state = |id: &str| conversation.reviews.iter().find(|r| r.id == id).unwrap().state.clone();
        assert_eq!([state("1000"), state("1001"), state("1002"), state("1004")], ["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"]);

        assert!(!server.requests().iter().any(|line| line.contains("/pulls/7/comments")));
        assert_eq!(server.requests().iter().filter(|line| line.contains("/issues/7/comments")).count(), 1);
        assert!(peak.load(Ordering::SeqCst) <= REVIEW_READS);
    }

    fn pull_server(revision: Arc<AtomicU32>, pushed_while_reading: Arc<AtomicU32>) -> Fixture {
        Fixture::start(move |line, _| {
            if line.contains("/pulls/3.diff ") {
                revision.fetch_add(pushed_while_reading.swap(0, Ordering::SeqCst), Ordering::SeqCst);
                return reply(200, "Content-Type: text/plain\r\n", DIFF);
            }
            if line.contains("/pulls/3 ") {
                let head = format!("{:040x}", revision.load(Ordering::SeqCst));
                return reply(200, "", &json!({ "head": { "sha": head }, "base": { "sha": BASE } }).to_string());
            }
            if line.contains("/pulls/4.diff ") {
                return reply(200, "", DIFF);
            }
            if line.contains("/pulls/4 ") {
                return reply(200, "", &json!({ "head": { "sha": "" }, "base": { "sha": "" } }).to_string());
            }
            reply(404, "", "{\"message\":\"not found\"}")
        })
    }

    #[tokio::test]
    async fn file_patches_come_from_the_pull_diff_and_are_reused_per_revision() {
        let revision = Arc::new(AtomicU32::new(1));
        let server = pull_server(revision.clone(), Arc::default());
        let (client, cred) = setup();
        let pull_url = format!("{}/pulls/3", server.url);
        for (file, patch) in [
            ("notes.txt", Some("@@ -1 +1 @@ fn a\n-a\n+b\n@@ -9 +9 @@\n-c\n+d\n")),
            ("Plan b/notes.txt", Some("@@ -1 +1 @@\n-x\n+y\n")),
            ("new name.txt", Some("@@ -2 +2 @@\n-e\n+f\n")),
            ("logo.png", Some("")),
            ("we\"ird\\name.txt", Some("@@ -3 +3 @@\n-g\n+h\n")),
            ("missing.txt", None),
        ] {
            assert_eq!(gitea_file_patch(&client, &cred, "fixture", &pull_url, file, None).await.unwrap().as_deref(), patch, "{file}");
        }
        let diffs = || server.requests().iter().filter(|line| line.contains(".diff ")).count();
        assert_eq!(diffs(), 1);
        revision.store(2, Ordering::SeqCst);
        gitea_file_patch(&client, &cred, "fixture", &pull_url, "notes.txt", None).await.unwrap();
        assert_eq!(diffs(), 2);
        let without_revisions = format!("{}/pulls/4", server.url);
        for _ in 0..2 {
            let patch = gitea_file_patch(&client, &cred, "fixture", &without_revisions, "notes.txt", None).await.unwrap();
            assert!(patch.unwrap().starts_with("@@ -1 +1 @@ fn a"));
        }
        assert_eq!(diffs(), 4);
    }

    #[tokio::test]
    async fn pinned_patches_never_return_another_revision() {
        let revision = Arc::new(AtomicU32::new(1));
        let pushed = Arc::new(AtomicU32::new(0));
        let server = pull_server(revision.clone(), pushed.clone());
        let (client, cred) = setup();
        let pull_url = format!("{}/pulls/3", server.url);
        let pins = |head: u32| guards::patch_precondition(Some(&format!("{head:040x}")), Some(BASE)).unwrap().unwrap();
        let read = |head: u32| {
            let (client, cred, pull_url, expected) = (&client, &cred, &pull_url, pins(head));
            async move { gitea_file_patch(client, cred, "fixture", pull_url, "notes.txt", Some(&expected)).await }
        };
        assert!(read(2).await.unwrap_err().contains("revisions changed"));
        pushed.store(1, Ordering::SeqCst);
        assert!(read(1).await.unwrap_err().contains("revisions changed"));
        assert!(read(1).await.unwrap_err().contains("revisions changed"));
        assert!(read(2).await.unwrap().unwrap().starts_with("@@ -1 +1 @@ fn a"));
        let before = server.requests().len();
        assert!(read(2).await.unwrap().is_some());
        assert_eq!(server.requests().len() - before, 1);
    }

    #[tokio::test]
    async fn missing_rights_are_reported_instead_of_an_empty_patch() {
        let server = Fixture::start(|_, _| reply(401, "", "{}"));
        let (client, cred) = setup();
        let error = gitea_file_patch(&client, &cred, "fixture", &format!("{}/pulls/1", server.url), "a", None).await;
        assert!(error.is_err());
        assert!(gitea_conversation(&client, &cred, "fixture", &server.url, 1).await.is_err());
    }

    #[test]
    fn file_status_uses_the_names_the_app_knows() {
        let status = |raw: &str| {
            let mut file = PrFile { raw_url: None, path: String::new(), previous_path: None, status: raw.into(), additions: 0, deletions: 0, patch: None };
            gitea_file_status(&mut file);
            file.status
        };
        assert_eq!(["added", "deleted", "changed", "renamed"].map(status), ["added", "removed", "modified", "renamed"]);
    }
}
