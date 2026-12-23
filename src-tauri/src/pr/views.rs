use super::*;
use std::hash::{DefaultHasher, Hash, Hasher};

#[derive(Serialize)]
#[serde(untagged)]
pub enum View<T> {
    Full(T),
    Slim(Value),
}

const UNUSED_LIST_FIELDS: &[&str] = &["author_avatar", "avatar", "created_at", "html_url", "node_id", "provider"];
const UNUSED_INBOX_FIELDS: &[&str] = &[
    "actor_avatar", "actor_login", "author_avatar", "avatar", "created_at", "display_title", "head_sha",
    "labels", "node_id", "provider", "run_attempt", "run_started_at", "workflow_path",
];
const UNUSED_RUN_FIELDS: &[&str] = &["actor_avatar", "workflow_id"];
const UNUSED_JOB_FIELDS: &[&str] = &["run_id"];
const UNUSED_CHECK_FIELDS: &[&str] = &[
    "annotations_count", "app_slug", "created_at", "external_id", "head_sha", "key", "output_text",
];
const UNUSED_CONVERSATION_FIELDS: &[&str] = &["author_avatar", "in_reply_to", "kind", "thread_id"];
const PREFERRED_FIELDS: &[(&str, &str)] = &[("conclusion", "status"), ("html_url", "details_url")];

fn slim<T: Serialize>(value: &T, unused: &[&str]) -> Result<Value, String> {
    let mut value = serde_json::to_value(value).map_err(|e| e.to_string())?;
    trim(&mut value, unused);
    Ok(value)
}

fn trim(value: &mut Value, unused: &[&str]) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(|item| trim(item, unused)),
        Value::Object(fields) => {
            fields.retain(|name, field| !field.is_null() && !unused.contains(&name.as_str()));
            for (preferred, fallback) in PREFERRED_FIELDS {
                if fields.contains_key(*preferred) {
                    fields.remove(*fallback);
                }
            }
            fields.values_mut().for_each(|field| trim(field, unused));
        }
        _ => {}
    }
}

const INLINE_SUMMARY_BYTES: usize = 512;

fn hash_of(content: impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    content.hash(&mut hasher);
    hasher.finish()
}

fn tag_of(content: impl Hash) -> String {
    format!("{:016x}", hash_of(content))
}

type SentRows = HashMap<String, (Instant, Vec<u64>)>;

static SENT_ROWS: LazyLock<Mutex<SentRows>> = LazyLock::new(Default::default);
const MAX_SENT_LISTS: usize = 64;

pub(super) fn sweep_sent_rows() -> bool {
    let mut sent = SENT_ROWS.lock().unwrap_or_else(|error| error.into_inner());
    sent.retain(|_, (used, _)| used.elapsed() < crate::cache_sweep::UNUSED_FOR);
    if sent.is_empty() {
        sent.shrink_to_fit();
    }
    !sent.is_empty()
}

fn tagged(tag: String, data: Value) -> Value {
    let mut reply = json!({ "tag": tag });
    reply["data"] = data;
    reply
}

fn unless_known(data: Value, known: Option<String>) -> Value {
    let Some(known) = known else { return data };
    let Value::Array(rows) = data else {
        let tag = tag_of(data.to_string());
        return if known == tag { json!({ "tag": tag }) } else { tagged(tag, data) };
    };
    let hashes: Vec<u64> = rows.iter().map(|row| hash_of(row.to_string())).collect();
    let tag = tag_of(&hashes);
    let mut sent = SENT_ROWS.lock().unwrap_or_else(|error| error.into_inner());
    let previous = sent.get(&known).map(|(_, hashes)| hashes.iter().enumerate().map(|(at, hash)| (*hash, at)).collect::<HashMap<_, _>>());
    if sent.len() >= MAX_SENT_LISTS && !sent.contains_key(&tag) {
        sent.clear();
    }
    sent.insert(tag.clone(), (Instant::now(), hashes.clone()));
    drop(sent);
    crate::cache_sweep::schedule();
    if known == tag {
        return json!({ "tag": tag });
    }
    let known_row = |hash| previous.as_ref().and_then(|rows| rows.get(hash)).copied();
    tagged(tag, rows.into_iter().zip(&hashes).map(|(row, hash)| known_row(hash).map_or(row, Value::from)).collect())
}

fn defer_long_summaries(checks: &mut Value) {
    for check in checks.as_array_mut().into_iter().flatten().filter_map(Value::as_object_mut) {
        let Some(Value::String(summary)) = check.get("output_summary") else { continue };
        if summary.trim().len() > INLINE_SUMMARY_BYTES && check.contains_key("check_run_id") {
            let tag = tag_of(summary.as_str());
            check.remove("output_summary");
            check.insert("output_summary_tag".into(), tag.into());
        }
    }
}

fn compact_checks(checks: &[PrCheck], known: &Option<String>) -> Result<Value, String> {
    let mut checks = slim(&checks, UNUSED_CHECK_FIELDS)?;
    if known.is_some() {
        defer_long_summaries(&mut checks);
    }
    Ok(checks)
}

fn is_compact(view: &Option<String>) -> bool {
    view.as_deref() == Some("compact")
}

fn compact<T: Serialize>(full: T, view: Option<String>, unused: &[&str]) -> Result<View<T>, String> {
    Ok(if is_compact(&view) { View::Slim(slim(&full, unused)?) } else { View::Full(full) })
}

pub async fn pr_provider_capabilities_view(path: String, view: Option<String>) -> Result<View<ProviderCapabilities>, String> {
    let capabilities = pr_provider_capabilities(path).await?;
    Ok(match view.as_deref() {
        Some("inbox") => View::Slim(json!({ "host": capabilities.host, "inbox": true })),
        _ => View::Full(capabilities),
    })
}

pub async fn pr_list_view(path: String, view: Option<String>, known: Option<String>) -> Result<View<Vec<PullRequest>>, String> {
    match view.as_deref() {
        Some("inbox") => inbox(path, known).await.map(View::Slim),
        Some("count") => {
            let h = parse_origin_url(&repo_path(&path))?;
            let cred = credential(&h).await?;
            let active = active_pull_requests(&http_client()?, &cred, &h).await?;
            Ok(View::Slim(json!(active.iter().filter(|pr| matches!(pr.state.as_str(), "" | "open")).count())))
        }
        _ => compact(pr_list(path).await?, view, UNUSED_LIST_FIELDS),
    }
}

async fn active_pull_requests(client: &reqwest::Client, cred: &HttpsCredential, h: &RemoteHandle) -> Result<Vec<PullRequest>, String> {
    if h.provider != Provider::GitLab {
        return open_pull_requests(client, cred, h).await;
    }
    let mut prs = open_and_recent_pull_requests(client, cred, h).await?;
    prs.retain(|pr| matches!(pr.state.as_str(), "open" | "draft"));
    Ok(prs)
}

async fn inbox(path: String, known: Option<String>) -> Result<Value, String> {
    let h = parse_origin_url(&repo_path(&path))?;
    let cred = credential(&h).await?;
    let client = http_client()?;
    let runs = async {
        match h.provider {
            Provider::GitHub => workflow_runs(&client, &cred, &h).await.unwrap_or_default(),
            _ => Vec::new(),
        }
    };
    let (prs, runs, default_branch) =
        tokio::join!(active_pull_requests(&client, &cred, &h), runs, pr_default_branch(path));
    inbox_reply(prs, runs, default_branch.unwrap_or_default(), known)
}

fn inbox_reply(
    prs: Result<Vec<PullRequest>, String>,
    runs: Vec<WorkflowRun>,
    default_branch: Option<String>,
    known: Option<String>,
) -> Result<Value, String> {
    let (mut prs, error) = match prs {
        Ok(prs) => (prs, None),
        Err(error) => (Vec::new(), Some(error)),
    };
    let mut runs = inbox_runs(runs, &prs, default_branch.as_deref());
    for pr in &mut prs {
        pr.updated_at = first_non_empty(std::mem::take(&mut pr.updated_at), pr.created_at.clone());
    }
    for run in &mut runs {
        run.updated_at = first_non_empty(std::mem::take(&mut run.updated_at), run.created_at.clone());
    }
    let mut reply = json!({
        "prs": slim(&prs, UNUSED_INBOX_FIELDS)?,
        "runs": slim(&runs, UNUSED_INBOX_FIELDS)?,
        "default_branch": default_branch,
        "error": error,
    });
    let tag = tag_of(reply.to_string());
    if known.as_deref() == Some(tag.as_str()) {
        return Ok(json!({ "tag": tag }));
    }
    reply["tag"] = tag.into();
    Ok(reply)
}

fn inbox_runs(runs: Vec<WorkflowRun>, prs: &[PullRequest], default_branch: Option<&str>) -> Vec<WorkflowRun> {
    let age = |run: &WorkflowRun| (first_non_empty(run.updated_at.clone(), run.created_at.clone()), run.run_number);
    let mut newest: HashMap<(u64, &str), usize> = HashMap::new();
    for (at, run) in runs.iter().enumerate() {
        let Some(branch) = run.head_branch.as_deref() else { continue };
        let shown = default_branch.is_none_or(|default| default.ends_with(branch))
            || prs.iter().any(|pr| pr.source_branch == branch);
        if !shown {
            continue;
        }
        let kept = newest.entry((run.workflow_id, branch)).or_insert(at);
        if age(run) > age(&runs[*kept]) {
            *kept = at;
        }
    }
    let kept: HashSet<usize> = newest.into_values().collect();
    runs.into_iter().enumerate().filter(|(at, _)| kept.contains(at)).map(|(_, run)| run).collect()
}

pub async fn list_workflow_runs_view(path: String, view: Option<String>, known: Option<String>) -> Result<View<Vec<WorkflowRun>>, String> {
    let mut runs = list_workflow_runs(path).await?;
    if !is_compact(&view) {
        return Ok(View::Full(runs));
    }
    for run in &mut runs {
        run.run_started_at = run.run_started_at.take().filter(|started| *started != run.created_at);
        run.run_attempt = run.run_attempt.filter(|attempt| *attempt > 1);
    }
    Ok(View::Slim(unless_known(slim(&runs, UNUSED_RUN_FIELDS)?, known)))
}

pub async fn get_workflow_jobs_view(path: String, run_id: u64, view: Option<String>, known: Option<String>) -> Result<View<Vec<WorkflowJob>>, String> {
    let jobs = get_workflow_jobs(path, run_id).await?;
    if !is_compact(&view) {
        return Ok(View::Full(jobs));
    }
    Ok(View::Slim(unless_known(slim(&jobs, UNUSED_JOB_FIELDS)?, known)))
}

pub async fn pr_checks_view(path: String, number: u64, view: Option<String>, known: Option<String>) -> Result<View<Vec<PrCheck>>, String> {
    let checks = pr_checks(path, number).await?;
    if !is_compact(&view) {
        return Ok(View::Full(checks));
    }
    Ok(View::Slim(unless_known(compact_checks(&checks, &known)?, known)))
}

pub async fn repo_commit_checks_view(path: String, view: Option<String>, known: Option<String>) -> Result<View<RepoCommitChecks>, String> {
    let head = repo_commit_checks(path).await?;
    if !is_compact(&view) {
        return Ok(View::Full(head));
    }
    let checks = compact_checks(&head.checks, &known)?;
    Ok(View::Slim(unless_known(json!({ "head_sha": head.head_sha, "checks": checks }), known)))
}

pub async fn pr_check_annotations_view(path: String, check_run_id: String, view: Option<String>) -> Result<View<Vec<CheckAnnotation>>, String> {
    if view.as_deref() != Some("summary") {
        return pr_check_annotations(path, check_run_id).await.map(View::Full);
    }
    let id: u64 = check_run_id.parse().map_err(|_| "Invalid check run")?;
    let h = parse_origin_url(&repo_path(&path))?;
    if h.provider != Provider::GitHub {
        return Err(github_only(Label::Annotations));
    }
    let cred = credential(&h).await?;
    let url = github_repo_api_url(&h, &format!("check-runs/{id}"));
    let res = github_request(&http_client()?, &cred, reqwest::Method::GET, &url, None).await?;
    let check = gh_map_check_run(&github_read_json(res, &h.host).await?);
    Ok(View::Slim(json!(check.output_summary)))
}

pub async fn pr_conversation_view(path: String, number: u64, view: Option<String>) -> Result<View<PrConversation>, String> {
    compact(pr_conversation(path, number).await?, view, UNUSED_CONVERSATION_FIELDS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pull_request(number: u64, branch: &str) -> PullRequest {
        gh_map_pr(&json!({
            "number": number, "title": format!("PR {number}"), "state": "open", "draft": false,
            "user": { "login": "mara", "avatar_url": "avatar" }, "head": { "ref": branch }, "base": { "ref": "main" },
            "html_url": "https://github.com/o/r/pull/1", "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-02T00:00:00Z",
            "labels": [{ "name": "perf" }], "requested_reviewers": [{ "login": "me", "avatar_url": "avatar" }], "node_id": "PR_1",
        }))
    }

    fn workflow_run(id: u64, workflow: u64, branch: Option<&str>, minute: u64) -> Value {
        json!({
            "id": id, "name": "CI", "status": "completed", "conclusion": if id.is_multiple_of(3) { "failure" } else { "success" },
            "workflow_id": workflow, "head_branch": branch, "head_sha": "abc", "run_number": id, "event": "push",
            "created_at": "2026-01-01T00:00:00Z", "updated_at": format!("2026-01-01T00:{minute:02}:00Z"), "html_url": "https://github.com/o/r/runs/1",
            "run_started_at": "2026-01-01T00:00:00Z", "actor": { "login": "mara", "avatar_url": "avatar" }, "display_title": "Fix it",
            "run_attempt": 1, "path": ".github/workflows/ci.yml",
        })
    }

    fn workflow_runs_of(rows: Vec<Value>) -> Vec<WorkflowRun> {
        gh_map_workflow_runs(&json!({ "workflow_runs": rows }))
    }

    fn text(value: &impl Serialize) -> String {
        serde_json::to_string(value).unwrap()
    }

    fn check() -> PrCheck {
        gh_map_check_run(&json!({
            "id": 5, "name": "build", "status": "completed", "conclusion": "success", "head_sha": "abc", "external_id": "x",
            "html_url": "https://ci/1", "details_url": "https://ci/1", "check_suite": { "id": 7 }, "app": { "name": "Actions", "slug": "actions" },
            "output": { "title": "ok", "summary": "fine", "text": "very long", "annotations_count": 2 },
        }))
    }

    #[test]
    fn other_views_stay_byte_for_byte_complete() {
        for view in [None, Some("unknown".to_string()), Some("full".to_string())] {
            let prs = vec![pull_request(1, "a")];
            assert_eq!(text(&prs), text(&compact(prs.clone(), view.clone(), UNUSED_LIST_FIELDS).unwrap()));
            let runs = workflow_runs_of(vec![workflow_run(1, 1, None, 1)]);
            assert_eq!(text(&runs), text(&compact(runs.clone(), view.clone(), UNUSED_RUN_FIELDS).unwrap()));
            assert_eq!(text(&[check()]), text(&compact(vec![check()], view, UNUSED_CHECK_FIELDS).unwrap()));
        }
    }

    #[test]
    fn compact_rows_keep_every_field_the_mobile_screens_read() {
        let view = || Some("compact".to_string());
        let prs = compact(vec![pull_request(1, "a")], view(), UNUSED_LIST_FIELDS).unwrap();
        assert_eq!(
            serde_json::to_value(&prs).unwrap(),
            json!([{ "number": 1, "title": "PR 1", "state": "open", "is_draft": false, "author": "mara", "source_branch": "a",
                "target_branch": "main", "updated_at": "2026-01-02T00:00:00Z", "labels": ["perf"], "reviewers": [{ "login": "me" }] }])
        );
        let checks = compact(vec![check()], view(), UNUSED_CHECK_FIELDS).unwrap();
        assert_eq!(
            serde_json::to_value(&checks).unwrap(),
            json!([{ "name": "build", "conclusion": "success", "html_url": "https://ci/1", "ci_kind": "github_check_run",
                "output_title": "ok", "output_summary": "fine", "app_name": "Actions", "check_suite_id": "7", "check_run_id": "5" }])
        );
        let mut running = json!([{ "status": "queued", "conclusion": null, "html_url": null, "details_url": "https://ci/2" }]);
        trim(&mut running, UNUSED_CHECK_FIELDS);
        assert_eq!(running, json!([{ "status": "queued", "details_url": "https://ci/2" }]));
    }

    #[test]
    fn a_known_tag_replaces_the_unchanged_reply() {
        let rows = |title: &str| slim(&[PrCheck { output_title: Some(title.into()), ..check() }], UNUSED_CHECK_FIELDS).unwrap();
        assert_eq!(unless_known(rows("ok"), None), rows("ok"));
        let first = unless_known(rows("ok"), Some(String::new()));
        assert_eq!(first["data"], rows("ok"));
        let tag = first["tag"].as_str().map(String::from);
        assert_eq!(unless_known(rows("ok"), tag.clone()), json!({ "tag": tag }));
        let changed = unless_known(rows("bad"), tag);
        assert!(changed["tag"] != first["tag"] && changed["data"] == rows("bad"));
    }

    #[test]
    fn rows_the_reader_already_has_are_sent_as_their_position() {
        let tag = |reply: &Value| reply["tag"].as_str().map(String::from);
        let first = unless_known(json!([{ "id": 1 }, { "id": 2 }, { "id": 3 }]), Some(String::new()));
        let next = json!([{ "id": 4 }, { "id": 1 }, { "id": 3 }, { "id": 2, "done": true }]);
        let changed = unless_known(next.clone(), tag(&first));
        assert_eq!(changed["data"], json!([{ "id": 4 }, 0, 2, { "id": 2, "done": true }]));
        assert_eq!(unless_known(next.clone(), Some("unknown".into())), json!({ "tag": changed["tag"], "data": next }));
        assert_eq!(unless_known(json!([]), tag(&changed))["data"], json!([]));
        for n in 0..MAX_SENT_LISTS * 2 {
            unless_known(json!([{ "fill": n }]), Some(String::new()));
        }
        assert!(SENT_ROWS.lock().unwrap().len() <= MAX_SENT_LISTS);
    }

    #[test]
    fn only_tagged_replies_defer_long_check_summaries() {
        let with = |summary: String| PrCheck { output_summary: Some(summary), ..check() };
        let long = "x".repeat(INLINE_SUMMARY_BYTES + 1);
        let checks = [with(long.clone()), with("short".into()), with(" ".repeat(5000)), PrCheck { check_run_id: None, ..with(long.clone()) }];
        assert_eq!(compact_checks(&checks, &None).unwrap(), slim(&checks, UNUSED_CHECK_FIELDS).unwrap());
        let deferred = compact_checks(&checks, &Some(String::new())).unwrap();
        assert_eq!((&deferred[0]["output_summary"], &deferred[0]["output_summary_tag"]), (&Value::Null, &json!(tag_of(long.as_str()))));
        for (row, check) in deferred.as_array().unwrap().iter().zip(&checks).skip(1) {
            assert_eq!((row["output_summary"].as_str(), row.get("output_summary_tag")), (check.output_summary.as_deref(), None));
        }
    }

    fn newest<'a>(runs: &'a [WorkflowRun], branch: &str, workflow: Option<u64>) -> Option<&'a WorkflowRun> {
        let mut best: Option<&WorkflowRun> = None;
        for run in runs.iter().filter(|run| run.head_branch.as_deref() == Some(branch)) {
            if workflow.is_some_and(|wanted| wanted != run.workflow_id) {
                continue;
            }
            if best.is_none_or(|best| (&run.updated_at, run.run_number) > (&best.updated_at, best.run_number)) {
                best = Some(run);
            }
        }
        best
    }

    #[test]
    fn inbox_runs_keep_the_newest_run_of_every_shown_branch() {
        let branches = [Some("main"), Some("a"), Some("b"), None, Some("gone")];
        for seed in 0..200u64 {
            let step = |n: u64| seed.wrapping_mul(6364136223846793005).wrapping_add(n.wrapping_mul(1442695040888963407)) >> 33;
            let rows = (0..30).map(|n| {
                let mut row = workflow_run(step(n) % 9, step(n + 100) % 3, branches[(step(n + 200) % 5) as usize], step(n + 300) % 4);
                row["html_url"] = json!(n);
                row["display_title"] = json!(n.to_string());
                row
            });
            let all = workflow_runs_of(rows.collect());
            let prs = [pull_request(1, "a"), pull_request(2, "b")];
            for default in [Some("main"), Some("origin/main"), None] {
                let kept = inbox_runs(all.clone(), &prs, default);
                let title = |run: Option<&WorkflowRun>| run.map(|run| run.display_title.clone());
                for branch in ["main", "a", "b"] {
                    assert_eq!(title(newest(&kept, branch, None)), title(newest(&all, branch, None)), "{seed} {branch}");
                    for workflow in 0..3 {
                        assert_eq!(title(newest(&kept, branch, Some(workflow))), title(newest(&all, branch, Some(workflow))));
                    }
                }
                assert!(kept.iter().all(|run| run.head_branch.is_some()));
                assert_eq!(kept.iter().any(|run| run.head_branch.as_deref() == Some("gone")), default.is_none() && newest(&all, "gone", None).is_some());
            }
        }
    }

    #[test]
    fn an_unchanged_inbox_is_only_a_tag() {
        let reply = |title: &str, known: Option<String>| {
            let pr = PullRequest { title: title.into(), ..pull_request(1, "a") };
            let runs = workflow_runs_of(vec![workflow_run(3, 1, Some("main"), 1)]);
            inbox_reply(Ok(vec![pr]), runs, Some("main".into()), known).unwrap()
        };
        let first = reply("one", None);
        let tag = first["tag"].as_str().unwrap().to_string();
        assert_eq!(
            first["prs"],
            json!([{ "number": 1, "title": "one", "state": "open", "is_draft": false, "author": "mara", "source_branch": "a", "target_branch": "main",
                "html_url": "https://github.com/o/r/pull/1", "updated_at": "2026-01-02T00:00:00Z", "reviewers": [{ "login": "me" }] }])
        );
        assert_eq!(
            first["runs"],
            json!([{ "id": 3, "name": "CI", "conclusion": "failure", "workflow_id": 1, "head_branch": "main", "run_number": 3, "event": "push",
                "updated_at": "2026-01-01T00:01:00Z", "html_url": "https://github.com/o/r/runs/1" }])
        );
        assert_eq!(reply("one", Some(tag.clone())), json!({ "tag": tag }));
        assert_eq!(reply("one", Some("other".into())), first);
        let changed = reply("two", Some(tag.clone()));
        assert!(changed["tag"] != first["tag"] && changed["prs"][0]["title"] == "two");
    }

    #[test]
    fn a_failed_list_still_carries_the_workflow_runs() {
        let runs = workflow_runs_of(vec![workflow_run(3, 1, Some("main"), 1)]);
        let reply = inbox_reply(Err("GitHub 500: down".into()), runs, None, None).unwrap();
        assert_eq!((&reply["error"], &reply["prs"], reply["runs"].as_array().unwrap().len()), (&json!("GitHub 500: down"), &json!([]), 1));
    }
}
