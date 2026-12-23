mod common;

use common::{conflicting_repo, expect_err, json, TestRepo};
use l8git_lib::git;
use serde_json::{json, Value};

async fn view(repo: &TestRepo, name: &str) -> Value {
    json(
        &git::repo_status_view(repo.s(), Some(name.into()))
            .await
            .unwrap(),
    )
}

fn expand(row: &Value) -> Value {
    let flags = row[6].as_u64().unwrap();
    let codes: Vec<char> = row[1].as_str().unwrap().chars().collect();
    json!({
        "path": row[0], "index_status": codes[0], "worktree_status": codes[1],
        "additions_staged": row[2], "deletions_staged": row[3],
        "additions_unstaged": row[4], "deletions_unstaged": row[5],
        "staged": flags & 1 != 0, "unstaged": flags & 2 != 0, "untracked": flags & 4 != 0,
        "binary": flags & 8 != 0, "embedded_repo": flags & 16 != 0,
    })
}

async fn assert_count(repo: &TestRepo, expected: usize, state: &str) {
    let mut full = json(&git::repo_full_status(repo.s()).await.unwrap());
    assert_eq!(
        view(repo, "unknown").await,
        full,
        "{state}: an unknown view stays complete"
    );
    assert_eq!(
        full["entries"].as_array().unwrap().len(),
        expected,
        "{state}: {full}"
    );
    assert_eq!(view(repo, "count").await, expected, "{state}");

    let mut compact = view(repo, "compact").await;
    let rows = compact["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(expand)
        .collect();
    compact.as_object_mut().unwrap().remove("rows");
    compact["entries"] = Value::Array(rows);
    for entry in full["entries"].as_array_mut().unwrap() {
        entry.as_object_mut().unwrap().remove("previous_path");
    }
    assert_eq!(compact, full, "{state}: compact rows");
}

#[tokio::test]
async fn count_matches_the_full_status_in_every_file_state() {
    let repo = TestRepo::new("status-count");
    assert_count(&repo, 0, "unborn and empty").await;
    repo.write("first.txt", "one\n");
    assert_count(&repo, 1, "unborn with an untracked file").await;

    for file in ["both.txt", "deleted.txt", "old name.txt", "loose.txt"] {
        repo.write(
            file,
            &format!("content of {file}\nsecond line\nthird line\n"),
        );
    }
    repo.write(".gitignore", "ignored/\n");
    repo.commit_all("base");
    assert_count(&repo, 0, "clean").await;

    repo.write("nested/a/one.txt", "1\n");
    repo.write("nested/a/two.txt", "2\n");
    repo.write("nested/b/drei ü.txt", "3\n");
    repo.write("ignored/build.txt", "x\n");
    assert_count(&repo, 3, "each file of an untracked folder").await;

    repo.write("both.txt", "staged\n");
    repo.git(&["add", "--", "both.txt"]);
    repo.write("both.txt", "staged and edited\n");
    assert_count(&repo, 4, "one file staged and unstaged").await;

    repo.git(&["mv", "--", "old name.txt", "new name.txt"]);
    assert_count(&repo, 5, "staged rename").await;
    std::fs::remove_file(repo.path.join("deleted.txt")).unwrap();
    assert_count(&repo, 6, "unstaged deletion").await;

    std::fs::rename(repo.path.join("loose.txt"), repo.path.join("moved.txt")).unwrap();
    assert_count(&repo, 8, "unstaged move").await;
    repo.git(&["add", "--intent-to-add", "--", "moved.txt"]);
    assert_count(&repo, 7, "worktree rename").await;

    repo.git(&["config", "status.showUntrackedFiles", "no"]);
    repo.git(&["config", "status.branch", "true"]);
    assert_count(&repo, 7, "status config does not change the count").await;

    let inner = TestRepo::adopt({
        let path = repo.path.join("embedded");
        std::fs::create_dir_all(&path).unwrap();
        assert!(common::git_raw(&path, &["init", "-q", "."]).0);
        path
    });
    inner.commit("inner.txt", "x\n", "inner");
    assert_count(&repo, 8, "embedded repository").await;

    repo.git(&["add", "-A", "--", ".", ":!embedded"]);
    repo.git(&["commit", "-q", "-m", "everything"]);
    assert_count(&repo, 1, "only the embedded repository is left").await;
}

#[cfg(unix)]
#[tokio::test]
async fn count_ignores_paths_that_look_like_status_records() {
    let repo = TestRepo::new("status-count-names");
    repo.commit("base.txt", "base\n", "base");
    repo.write("## main", "x\n");
    repo.write("R  fake", "x\n");
    repo.write("line\n?? break", "x\n");
    repo.write("ends with cr\r", "x\n");
    assert_count(&repo, 4, "record-like names").await;
    repo.git(&["mv", "--", "base.txt", "?? moved"]);
    assert_count(&repo, 5, "rename to a record-like name").await;
}

#[tokio::test]
async fn count_matches_during_a_merge_conflict() {
    let repo = conflicting_repo("status-count-conflict");
    repo.write("note.txt", "untracked\n");
    assert!(!repo.try_git(&["merge", "--no-edit", "feature"]).0);
    assert_count(&repo, 2, "conflict and untracked file").await;
    repo.write("shared.txt", "resolved\n");
    repo.git(&["add", "--", "shared.txt"]);
    assert_count(&repo, 2, "resolved but not committed").await;
}

#[tokio::test]
async fn count_matches_for_submodule_changes() {
    let source = TestRepo::new("status-count-source");
    source.commit("lib.txt", "library\n", "library");
    let host = TestRepo::new("status-count-host");
    host.commit("app.txt", "app\n", "app");
    host.git(&[
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "--",
        &source.file_url(),
        "vendor/lib",
    ]);
    assert_count(&host, 2, "added submodule and .gitmodules").await;
    host.commit_all("register");
    assert_count(&host, 0, "clean submodule").await;

    let sub = TestRepo::adopt(host.path.join("vendor/lib"));
    sub.write("draft.txt", "x\n");
    assert_count(&host, 1, "untracked file inside the submodule").await;
    sub.write("lib.txt", "edited\n");
    assert_count(&host, 1, "edited and untracked files inside the submodule").await;
    sub.commit_all("local commit");
    assert_count(&host, 1, "moved submodule commit").await;
}

#[tokio::test]
async fn count_reports_a_missing_repository_instead_of_zero() {
    let repo = TestRepo::new("status-count-missing");
    let missing = repo.path.join("missing").to_string_lossy().to_string();
    for view in ["count", "compact"] {
        assert_eq!(
            expect_err(git::repo_status_view(missing.clone(), Some(view.into())).await),
            expect_err(git::repo_full_status(missing.clone()).await),
        );
    }
}

#[tokio::test]
async fn compact_rows_carry_binary_and_line_counts() {
    let repo = TestRepo::new("status-compact");
    repo.commit("kept.txt", "one\ntwo\nthree\n", "base");
    repo.write("kept.txt", "one\nchanged\nthree\nfour\n");
    repo.git(&["add", "--", "kept.txt"]);
    repo.write("kept.txt", "one\nchanged\n");
    repo.write_bytes("staged.bin", &[0x41, 0x00]);
    repo.git(&["add", "--", "staged.bin"]);
    repo.write_bytes("loose.bin", &[0x00, 0x01]);
    assert_count(&repo, 3, "binary files and mixed line counts").await;
    assert_eq!(
        view(&repo, "compact").await["rows"][0],
        json!(["kept.txt", "MM", 2, 1, 0, 2, 3])
    );
}

#[cfg(feature = "headless")]
#[tokio::test]
async fn paired_clients_choose_the_view_and_older_ones_keep_the_full_reply() {
    use l8git_lib::server::{dispatch, state};

    let repo = TestRepo::new("status-view-dispatch");
    repo.write("a.txt", "a\n");
    repo.write("b/c.txt", "c\n");
    let state = state::ServerState::new("host".into(), [7; 32], vec![repo.path.clone()]);
    let (tx, _rx) = tokio::sync::mpsc::channel(1);
    let conn = std::sync::Arc::new(state::ConnectionHandle::new(1, tx));
    let ctx = state::DispatchCtx::new(state.clone(), conn, 1, "repo_full_status");
    let call = |args: Value| {
        state
            .ensure_command_allowed("repo_full_status", &args)
            .unwrap();
        dispatch::dispatch("repo_full_status", args, &ctx)
    };
    assert_eq!(
        call(json!({ "path": repo.s(), "view": "count" }))
            .await
            .unwrap(),
        b"2"
    );
    let full = serde_json::to_vec(&git::repo_full_status(repo.s()).await.unwrap()).unwrap();
    assert_eq!(call(json!({ "path": repo.s() })).await.unwrap(), full);
    let compact = call(json!({ "path": repo.s(), "view": "compact" }))
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&compact).unwrap(),
        view(&repo, "compact").await
    );
    let outside = json!({ "path": "/", "view": "count" });
    assert!(state
        .ensure_command_allowed("repo_full_status", &outside)
        .is_err());
}
