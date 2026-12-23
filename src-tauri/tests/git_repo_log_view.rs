mod common;

use common::{clone_of, json, repo_with_remote, TestRepo};
use l8git_lib::git;
use serde_json::{json, Value};

fn list(value: &Value) -> &Vec<Value> {
    value.as_array().unwrap()
}

fn view(name: &str) -> Option<String> {
    Some(name.into())
}

async fn assert_refs(repo: &TestRepo, state: &str) -> Value {
    let full = json(&git::open_repo(repo.s(), None).await.unwrap());
    for other in [None, view("unknown")] {
        let same = json(&git::open_repo_view(repo.s(), None, other).await.unwrap());
        assert_eq!(same, full, "{state}: other views stay complete");
    }

    let refs = json(
        &git::open_repo_view(repo.s(), None, view("refs"))
            .await
            .unwrap(),
    );
    for field in [
        "path",
        "is_bare",
        "is_shallow",
        "is_unborn",
        "branch",
        "tags",
    ] {
        assert_eq!(refs[field], full[field], "{state}: {field}");
    }
    assert_eq!(refs["commits"], json!([]), "{state}");
    assert_eq!(refs["branches"], json!([]), "{state}");
    assert_eq!(
        refs["upstream_sync"],
        json(&git::repo_upstream_sync_counts(repo.s()).await.unwrap()),
        "{state}"
    );

    let dates = json(&git::repo_branch_activity(repo.s()).await.unwrap());
    let rows = list(&refs["branch_rows"]);
    assert_eq!(rows.len(), list(&full["branches"]).len(), "{state}");
    for ((row, branch), date) in rows.iter().zip(list(&full["branches"])).zip(list(&dates)) {
        let flags = row[1].as_u64().unwrap();
        assert_eq!(row[0], branch["name"], "{state}");
        assert_eq!(flags & 1 != 0, branch["is_current"], "{state}: {row}");
        assert_eq!(flags & 2 != 0, branch["is_remote"], "{state}: {row}");
        assert_eq!(row[2], branch["tip"], "{state}: {row}");
        assert_eq!(row[3], branch["behind"], "{state}: {row}");
        assert_eq!(row[0], date["name"], "{state}");
        let day = repo.git(&[
            "show",
            "-s",
            "--format=%ct %cI",
            branch["tip"].as_str().unwrap(),
        ]);
        assert_eq!(
            day,
            format!("{} {}", row[4], date["last_commit_at"].as_str().unwrap())
        );
    }
    refs
}

async fn assert_head(repo: &TestRepo, state: &str) {
    let full = json(&git::repos_overview(vec![repo.s()]).await.unwrap());
    let head = json(
        &git::repos_overview_view(vec![repo.s()], view("head"))
            .await
            .unwrap(),
    );
    for field in ["path", "name", "branch", "ahead", "behind"] {
        assert_eq!(head[0][field], full[0][field], "{state}: {field}");
    }
    assert_eq!(head[0].get("commits_last_30d"), None, "{state}");
}

#[tokio::test]
async fn refs_match_the_full_repository_without_reading_history() {
    let empty = TestRepo::new("refs-empty");
    assert_refs(&empty, "unborn").await;
    assert_head(&empty, "unborn").await;

    let (repo, bare) = repo_with_remote("refs");
    repo.git(&["branch", "side"]);
    repo.git(&["tag", "light"]);
    repo.git(&["tag", "-a", "noted", "-m", "first line\n\nsecond"]);
    repo.git(&["push", "-q", "origin", "side"]);
    repo.git(&["remote", "set-head", "origin", "main"]);
    let refs = assert_refs(&repo, "remote branches").await;
    assert!(list(&refs["branch_rows"])
        .iter()
        .all(|row| row[0] != "origin/HEAD"));
    assert_head(&repo, "in sync").await;

    let other = clone_of(&bare, "refs-other");
    for n in 0..3 {
        other.commit("theirs.txt", &n.to_string(), "theirs");
    }
    other.git(&["push", "-q", "origin", "HEAD:main"]);
    repo.git(&["fetch", "-q", "origin"]);
    repo.git(&["branch", "--set-upstream-to=origin/main", "main"]);
    repo.git(&["branch", "--set-upstream-to=origin/main", "side"]);
    repo.commit("mine.txt", "1", "mine");
    repo.commit("mine.txt", "2", "mine");
    let refs = assert_refs(&repo, "diverged").await;
    assert_eq!(refs["upstream_sync"], json!({ "ahead": 2, "behind": 3 }));
    repo.write("mine.txt", "dirty");
    repo.write("loose file.txt", "x");
    assert_head(&repo, "diverged and dirty").await;

    repo.git(&["update-ref", "-d", "refs/remotes/origin/main"]);
    assert_refs(&repo, "upstream is gone").await;
    assert_head(&repo, "upstream is gone").await;
    repo.git(&["checkout", "-q", "--detach"]);
    let refs = assert_refs(&repo, "detached").await;
    assert_eq!(refs["branch"], "HEAD");
    assert_head(&repo, "detached").await;

    let parent = repo.rev("HEAD~1");
    std::fs::remove_file(
        repo.path
            .join(".git/objects")
            .join(&parent[..2])
            .join(&parent[2..]),
    )
    .unwrap();
    assert!(git::open_repo(repo.s(), None).await.is_err());
    assert!(git::open_repo_view(repo.s(), None, view("refs"))
        .await
        .is_ok());
}

#[tokio::test]
async fn bare_and_missing_repositories_answer_like_before() {
    let (repo, bare) = repo_with_remote("refs-bare");
    let full = json(&git::open_repo(bare.s(), None).await.unwrap());
    let refs = json(
        &git::open_repo_view(bare.s(), None, view("refs"))
            .await
            .unwrap(),
    );
    assert_eq!(
        (&refs["branch"], &refs["is_bare"]),
        (&full["branch"], &json!(true))
    );
    assert_eq!(
        list(&refs["branch_rows"]).len(),
        list(&full["branches"]).len()
    );

    let missing = repo.path.join("missing").to_string_lossy().to_string();
    let plain = common::expect_err(git::open_repo(missing.clone(), None).await);
    let refs = common::expect_err(git::open_repo_view(missing.clone(), None, view("refs")).await);
    assert_eq!(refs, plain);

    for path in [bare.s(), missing] {
        let full = json(&git::repos_overview(vec![path.clone()]).await.unwrap());
        let head = json(
            &git::repos_overview_view(vec![path.clone()], view("head"))
                .await
                .unwrap(),
        );
        assert_eq!(head, full, "{path}");
    }
}

#[tokio::test]
async fn compact_commits_keep_what_the_history_shows() {
    let repo = TestRepo::new("compact-log");
    repo.commit("a.txt", "1", "first subject\n\na long body\nwith lines");
    repo.git(&["checkout", "-q", "-b", "side"]);
    repo.commit("b.txt", "1", "side ü \"quoted\"");
    repo.git(&["checkout", "-q", "main"]);
    repo.commit("c.txt", "1", "second");
    repo.git(&["merge", "-q", "--no-ff", "-m", "join side", "side"]);
    repo.git(&["tag", "v1"]);

    let row = |commit: &Value| {
        json!([
            commit["hash"],
            commit["short_hash"].as_str().unwrap().len(),
            commit["author"],
            commit["date"],
            commit["subject"],
            list(&commit["parents"]).len() > 1,
            commit["tags"],
        ])
    };
    let full = json(&git::repo_log_page(repo.s(), 0, 40, None).await.unwrap());
    assert_eq!(list(&full).len(), 4);
    let compact = json(
        &git::repo_log_view(repo.s(), 0, 40, None, view("compact"))
            .await
            .unwrap(),
    );
    assert_eq!(compact, list(&full).iter().map(row).collect::<Value>());
    assert_eq!(
        (&compact[0][5], &compact[0][6]),
        (&json!(true), &json!(["v1"]))
    );
    for other in [None, view("unknown")] {
        assert_eq!(
            json(
                &git::repo_log_view(repo.s(), 0, 40, None, other)
                    .await
                    .unwrap()
            ),
            full
        );
    }

    let hits = || git::repo_search_commits(repo.s(), "b.txt".into(), 0, 40, None, None, None);
    let full = json(&hits().await.unwrap());
    assert_eq!(full[0]["matched_paths"], json!(["b.txt"]));
    let compact = json(&git::search_view(hits().await.unwrap(), view("compact")));
    assert_eq!(
        compact,
        json!([{ "commit": row(&full[0]["commit"]), "matched_paths": ["b.txt"] }])
    );
    assert_eq!(json(&git::search_view(hits().await.unwrap(), None)), full);
}

#[tokio::test]
async fn local_activity_leaves_out_remote_branches() {
    let (repo, _bare) = repo_with_remote("local-activity");
    let all = json(&git::repo_branch_activity(repo.s()).await.unwrap());
    assert!(list(&all).iter().any(|branch| branch["is_remote"] == true));
    let local = json(
        &git::branch_activity_view(repo.s(), view("local"))
            .await
            .unwrap(),
    );
    let expected: Value = list(&all)
        .iter()
        .filter(|branch| branch["is_remote"] == false)
        .cloned()
        .collect();
    assert_eq!(local, expected);
    assert_eq!(
        json(&git::branch_activity_view(repo.s(), None).await.unwrap()),
        all
    );
}

#[cfg(feature = "headless")]
#[tokio::test]
async fn remote_clients_choose_the_view_by_name() {
    use l8git_lib::server::dispatch::dispatch;
    use l8git_lib::server::state::{ConnectionHandle, DispatchCtx, ServerState, OUTBOX_CAPACITY};

    let repo = TestRepo::new("view-dispatch");
    repo.commit("a.txt", "1", "subject\n\nbody");
    let (tx, _rx) = tokio::sync::mpsc::channel(OUTBOX_CAPACITY);
    let conn = std::sync::Arc::new(ConnectionHandle::new(1, tx));
    let state = ServerState::new("host".into(), [7u8; 32], vec![]);
    let call = |cmd: &'static str, mut args: Value, view: Option<&str>| {
        let ctx = DispatchCtx::new(state.clone(), conn.clone(), 42, cmd);
        if let Some(view) = view {
            args["view"] = json!(view);
        }
        async move {
            serde_json::from_slice::<Value>(&dispatch(cmd, args, &ctx).await.unwrap()).unwrap()
        }
    };

    let path = json!({ "path": repo.s() });
    let page = json!({ "path": repo.s(), "query": "subject", "skip": 0, "limit": 40 });
    assert_eq!(
        list(&call("open_repo", path.clone(), None).await["commits"]).len(),
        1
    );
    assert_eq!(
        call("open_repo", path.clone(), Some("refs")).await["commits"],
        json!([])
    );
    assert_eq!(
        call("repo_log_page", page.clone(), None).await[0]["body"],
        "body\n"
    );
    assert_eq!(
        call("repo_log_page", page.clone(), Some("compact")).await[0][4],
        "subject"
    );
    assert_eq!(
        call("repo_search_commits", page.clone(), None).await[0]["commit"]["body"],
        "body\n"
    );
    assert_eq!(
        call("repo_search_commits", page, Some("compact")).await[0]["commit"][4],
        "subject"
    );
    let head = call(
        "repos_overview",
        json!({ "paths": [repo.s()] }),
        Some("head"),
    )
    .await;
    assert_eq!(head[0]["branch"], "main");
    assert_eq!(head[0].get("dirty_count"), None);
    assert_eq!(
        call("repo_branch_activity", path, Some("local")).await[0]["name"],
        "main"
    );
}
