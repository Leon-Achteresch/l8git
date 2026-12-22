mod common;

use common::{find_entry, json, TestRepo};
use l8git_lib::git;

#[tokio::test]
async fn open_repo_reports_the_local_shallow_history_boundary() {
    use std::io::Write;

    for shallow in [false, true] {
        let repo = TestRepo::new("open-shallow");
        repo.commit("base.txt", "older\n", "older");
        let head = repo.commit("base.txt", "newer\n", "newer");
        let boundary = repo.path.join(".git/shallow");
        if shallow {
            // Seed an actual shallow marker in this disposable fixture.
            let mut marker = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&boundary)
                .unwrap();
            writeln!(marker, "{head}").unwrap();
        }
        let before = std::fs::read(&boundary).ok();
        let refs = repo.git(&["show-ref"]);
        let info = json(&git::open_repo(repo.s(), None).await.unwrap());
        assert_eq!(info["is_shallow"], shallow);
        assert_eq!(info["commits"][0]["hash"], head);
        assert_eq!(
            info["commits"].as_array().unwrap().len(),
            if shallow { 1 } else { 2 }
        );
        assert_eq!(std::fs::read(&boundary).ok(), before);
        assert_eq!(repo.git(&["show-ref"]), refs);
        assert!(!repo.exists(".git/FETCH_HEAD"));
    }
}

#[tokio::test]
async fn branch_ipc_distinguishes_local_upstream_states_without_changing_refs_or_config() {
    let repo = TestRepo::new("branch-upstream");
    let first = repo.commit("base.txt", "one\n", "first");
    let second = repo.commit("base.txt", "two\n", "second");
    let source = TestRepo::new("branch-upstream-source");
    repo.git(&["remote", "add", "origin", &source.file_url()]);
    for name in ["Behind", "gone", "unmapped"] {
        repo.git(&["branch", name, &first]);
        repo.git(&[
            "config",
            &format!("branch.{name}.remote"),
            if name == "unmapped" {
                "not-configured"
            } else {
                "origin"
            },
        ]);
        repo.git(&[
            "config",
            &format!("branch.{name}.merge"),
            &format!("refs/heads/{name}"),
        ]);
    }
    repo.git(&["update-ref", "refs/remotes/origin/Behind", &second]);
    let refs = repo.git(&["show-ref"]);
    let config = repo.read(".git/config");
    let snapshot = json(&git::open_repo(repo.s(), None).await.unwrap());
    let branches = snapshot["branches"].as_array().unwrap();
    for (name, status) in [
        ("main", "unconfigured"),
        ("Behind", "resolved"),
        ("gone", "gone"),
        ("unmapped", "unknown"),
    ] {
        let branch = branches
            .iter()
            .find(|branch| branch["name"] == name)
            .unwrap();
        assert_eq!(branch["upstream_status"], status, "{name}");
        assert_eq!(
            branch["behind"],
            if name == "Behind" {
                serde_json::json!(1)
            } else {
                serde_json::Value::Null
            }
        );
    }
    let remote = branches
        .iter()
        .find(|branch| branch["name"] == "origin/Behind")
        .unwrap();
    assert!(remote.get("upstream_status").is_none());
    assert_eq!(repo.git(&["show-ref"]), refs);
    assert_eq!(repo.read(".git/config"), config);
    assert!(!repo.exists(".git/FETCH_HEAD"));
}

fn lines() -> String {
    (1..=20).map(|n| format!("l{n}\n")).collect()
}

/// Two edits far enough apart that `git diff` emits two separate hunks.
fn lines_edited() -> String {
    (1..=20)
        .map(|n| match n {
            2 => "L2X\n".to_string(),
            18 => "L18X\n".to_string(),
            _ => format!("l{n}\n"),
        })
        .collect()
}

fn first_hunk(diff: &str) -> String {
    let mut out = String::new();
    let mut seen_hunk = false;
    for line in diff.split_inclusive('\n') {
        if line.starts_with("@@") {
            if seen_hunk {
                break;
            }
            seen_hunk = true;
        }
        out.push_str(line);
    }
    assert!(seen_hunk, "diff has no hunk:\n{diff}");
    out
}

#[cfg(unix)]
#[tokio::test]
async fn repository_commands_preserve_trailing_whitespace_without_touching_a_neighbor() {
    for suffix in [" ", "\n"] {
        let neighbor = TestRepo::new("exact-root-neighbor");
        neighbor.commit("a.txt", "neighbor\n", "neighbor commit");
        let neighbor_head = neighbor.head();
        let exact_path = std::path::PathBuf::from(format!("{}{suffix}", neighbor.s()));
        std::fs::create_dir_all(&exact_path).unwrap();
        let (ok, output) = common::git_raw(
            &exact_path,
            &["-c", "init.defaultBranch=main", "init", "-q", "."],
        );
        assert!(ok, "{output}");
        let exact = TestRepo::adopt(exact_path);
        let head = exact.commit("a.txt", "actual\n", "actual commit");
        assert_eq!(
            git::git_resolve_commit(exact.s(), "HEAD".into())
                .await
                .unwrap(),
            head
        );
        exact.write("a.txt", "reviewed actual\n");
        let diff = json(
            &git::repo_file_diff(exact.s(), "a.txt".into(), false, Some(true))
                .await
                .unwrap(),
        );
        assert!(diff["unstaged"]
            .as_str()
            .unwrap()
            .contains("+reviewed actual"));
        assert!(diff["fingerprint"].as_str().is_some());
        git::stage_files(exact.s(), vec!["a.txt".into()])
            .await
            .unwrap();
        git::commit_changes(exact.s(), "reviewed actual commit".into(), None)
            .await
            .unwrap();
        assert_eq!(exact.subjects()[0], "reviewed actual commit");
        git::git_create_branch(exact.s(), "exact-feature".into(), None, true)
            .await
            .unwrap();
        let feature = exact.commit("feature.txt", "actual feature\n", "feature work");
        git::git_checkout(exact.s(), "main".into(), false, None, None)
            .await
            .unwrap();
        git::git_merge(
            exact.s(),
            "exact-feature".into(),
            Some("ff-only".into()),
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(exact.head(), feature);
        assert_eq!(neighbor.head(), neighbor_head);
        assert_eq!(neighbor.branch(), "main");
        assert_eq!(
            std::fs::read_to_string(neighbor.path.join("a.txt")).unwrap(),
            "neighbor\n"
        );
        assert!(!neighbor.exists("feature.txt"));
        assert!(neighbor.git(&["status", "--porcelain=v1"]).is_empty());
    }
}

#[tokio::test]
async fn full_status_classifies_index_and_worktree_states() {
    let repo = TestRepo::new("status-mix");
    repo.write("staged.txt", "one\n");
    repo.write("dirty.txt", "one\n");
    repo.write("gone.txt", "one\n");
    repo.commit_all("initial");

    repo.write("staged.txt", "two\nthree\n");
    repo.git(&["add", "--", "staged.txt"]);
    repo.write("dirty.txt", "two\n");
    repo.write("fresh.txt", "new\n");
    repo.write("added.txt", "added\n");
    repo.git(&["add", "--", "added.txt"]);
    repo.git(&["rm", "-q", "--", "gone.txt"]);

    let status = git::repo_full_status(repo.s()).await.unwrap();
    let entries = json(&status.entries);

    let staged = find_entry(&entries, "staged.txt");
    assert_eq!(staged["index_status"], "M");
    assert_eq!(staged["worktree_status"], " ");
    assert_eq!(staged["staged"], true);
    assert_eq!(staged["unstaged"], false);
    assert_eq!(staged["additions_staged"], 2);
    assert_eq!(staged["deletions_staged"], 1);

    let dirty = find_entry(&entries, "dirty.txt");
    assert_eq!(dirty["index_status"], " ");
    assert_eq!(dirty["worktree_status"], "M");
    assert_eq!(dirty["staged"], false);
    assert_eq!(dirty["unstaged"], true);
    assert_eq!(dirty["additions_unstaged"], 1);
    assert_eq!(dirty["deletions_unstaged"], 1);

    let fresh = find_entry(&entries, "fresh.txt");
    assert_eq!(fresh["untracked"], true);
    assert_eq!(fresh["staged"], false);
    assert_eq!(fresh["unstaged"], false);
    assert_eq!(fresh["additions_unstaged"], 1);

    let added = find_entry(&entries, "added.txt");
    assert_eq!(added["index_status"], "A");
    assert_eq!(added["staged"], true);

    let gone = find_entry(&entries, "gone.txt");
    assert_eq!(gone["index_status"], "D");
    assert_eq!(gone["deletions_staged"], 1);

    assert_eq!(status.has_upstream, false);
    assert_eq!(status.upstream_sync.ahead, 0);
    assert_eq!(status.upstream_sync.behind, 0);
}

#[tokio::test]
async fn full_status_tracking_handles_unborn_gone_and_detached_heads_without_losing_filenames() {
    let repo = TestRepo::new("status-tracking");
    let path = "## main...other [gone]";
    repo.write(path, "status-shaped name");
    let unborn = git::repo_full_status(repo.s()).await.unwrap();
    assert!(!unborn.has_upstream);
    assert_eq!(json(&unborn.entries)[0]["path"], path);
    assert_eq!(
        json(&git::repo_status(repo.s()).await.unwrap()),
        json(&unborn.entries)
    );

    repo.commit("other.txt", "base", "initial");
    repo.git(&["branch", "tracking,ref"]);
    repo.git(&["branch", "--set-upstream-to=tracking,ref"]);
    repo.git(&["config", "status.branch", "false"]);
    repo.git(&["config", "status.aheadBehind", "false"]);
    let equal = git::repo_full_status(repo.s()).await.unwrap();
    assert!(equal.has_upstream);
    assert_eq!(
        (equal.upstream_sync.ahead, equal.upstream_sync.behind),
        (0, 0)
    );
    repo.commit("other.txt", "next", "ahead");
    let ahead = git::repo_full_status(repo.s()).await.unwrap();
    assert!(ahead.has_upstream);
    assert_eq!(
        (ahead.upstream_sync.ahead, ahead.upstream_sync.behind),
        (1, 0)
    );

    repo.git(&["update-ref", "-d", "refs/heads/tracking,ref"]);
    let gone = git::repo_full_status(repo.s()).await.unwrap();
    assert!(!gone.has_upstream);
    assert_eq!(
        (gone.upstream_sync.ahead, gone.upstream_sync.behind),
        (0, 0)
    );
    repo.git(&["checkout", "--detach", "-q"]);
    let detached = git::repo_full_status(repo.s()).await.unwrap();
    assert!(!detached.has_upstream);
    assert_eq!(json(&detached.entries)[0]["path"], path);

    repo.git(&["symbolic-ref", "HEAD", "refs/heads/brand-new"]);
    repo.git(&["config", "branch.brand-new.remote", "."]);
    repo.git(&["config", "branch.brand-new.merge", "refs/heads/main"]);
    let unborn_with_upstream = git::repo_full_status(repo.s()).await.unwrap();
    assert!(unborn_with_upstream.has_upstream);
    assert_eq!(unborn_with_upstream.upstream_sync.ahead, 0);
    assert_eq!(unborn_with_upstream.upstream_sync.behind, 0);
}

#[tokio::test]
async fn full_status_collapses_rename_into_single_entry() {
    let repo = TestRepo::new("status-rename");
    repo.write("old.txt", "a\nb\nc\nd\ne\nf\ng\nh\n");
    repo.commit_all("initial");
    repo.git(&["mv", "old.txt", "new.txt"]);

    let status = git::repo_full_status(repo.s()).await.unwrap();
    let entries = json(&status.entries);
    let arr = entries.as_array().unwrap();

    assert_eq!(arr.len(), 1, "rename must not leak the old path: {entries}");
    let renamed = find_entry(&entries, "new.txt");
    assert_eq!(renamed["index_status"], "R");
    assert_eq!(renamed["previous_path"], "old.txt");
    assert_eq!(renamed["staged"], true);
    assert_eq!(renamed["additions_staged"], 0);
    assert_eq!(renamed["deletions_staged"], 0);
}

#[tokio::test]
async fn full_status_collapses_unstaged_renames_with_intent_to_add() {
    let repo = TestRepo::new("status-worktree-rename");
    repo.commit("old.txt", "one\ntwo\n", "initial");
    std::fs::rename(repo.path.join("old.txt"), repo.path.join("new.txt")).unwrap();
    repo.git(&["add", "--intent-to-add", "--", "new.txt"]);
    repo.write("unrelated.txt", "extra\n");

    let entries = json(&git::repo_status(repo.s()).await.unwrap());
    assert_eq!(entries.as_array().unwrap().len(), 2, "{entries}");
    let rename = find_entry(&entries, "new.txt");
    assert_eq!(rename["previous_path"], "old.txt");
    assert_eq!(rename["index_status"], " ");
    assert_eq!(rename["worktree_status"], "R");
    assert_eq!(rename["staged"], false);
    assert_eq!(find_entry(&entries, "unrelated.txt")["untracked"], true);
    assert!(find_entry(&entries, "unrelated.txt").get("previous_path").is_none());
}

#[tokio::test]
async fn untracked_line_counts_follow_edits_between_status_reads() {
    let repo = TestRepo::new("status-untracked-edits");
    repo.commit("readme", "initial\n", "initial");
    repo.write("draft.txt", "one\ntwo\n");
    let count = |entries: serde_json::Value| find_entry(&entries, "draft.txt")["additions_unstaged"].clone();
    assert_eq!(count(json(&git::repo_status(repo.s()).await.unwrap())), 2);
    assert_eq!(count(json(&git::repo_status(repo.s()).await.unwrap())), 2);
    repo.write("draft.txt", "one\ntwo\nthree\n");
    assert_eq!(count(json(&git::repo_status(repo.s()).await.unwrap())), 3);
    repo.write("draft.txt", "\0binary\n");
    let entries = json(&git::repo_status(repo.s()).await.unwrap());
    assert_eq!(find_entry(&entries, "draft.txt")["binary"], true);
}

#[cfg(unix)]
#[tokio::test]
async fn untracked_line_count_recovers_once_an_unreadable_file_becomes_readable() {
    use std::os::unix::fs::PermissionsExt;
    let repo = TestRepo::new("status-untracked-unreadable");
    repo.commit("readme", "initial\n", "initial");
    repo.write("draft.txt", "one\ntwo\n");
    let path = std::path::Path::new(&repo.s()).join("draft.txt");
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600))
        .unwrap();
    let count = |entries: serde_json::Value| {
        find_entry(&entries, "draft.txt")["additions_unstaged"].clone()
    };
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
    assert_eq!(count(json(&git::repo_status(repo.s()).await.unwrap())), 0);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(count(json(&git::repo_status(repo.s()).await.unwrap())), 2);
    assert_eq!(count(json(&git::repo_status(repo.s()).await.unwrap())), 2);
}

#[cfg(unix)]
#[tokio::test]
async fn full_status_distinguishes_paths_ending_in_a_carriage_return() {
    let repo = TestRepo::new("status-path-ending");
    repo.commit("readme", "initial\n", "initial");
    repo.write("notes", "one\n");
    repo.write("notes\r", "one\ntwo\n");
    let entries = json(&git::repo_status(repo.s()).await.unwrap());
    assert_eq!(find_entry(&entries, "notes")["additions_unstaged"], 1);
    assert_eq!(find_entry(&entries, "notes\r")["additions_unstaged"], 2);
    repo.git(&["add", "--", "notes\r"]);
    let entries = json(&git::repo_status(repo.s()).await.unwrap());
    assert_eq!(find_entry(&entries, "notes")["untracked"], true);
    let staged = find_entry(&entries, "notes\r");
    assert_eq!(staged["staged"], true);
    assert_eq!(staged["additions_staged"], 2);
}

#[tokio::test]
async fn full_status_marks_conflicted_file_as_staged_and_unstaged() {
    let repo = common::conflicting_repo("status-conflict");
    let (ok, _) = repo.try_git(&["merge", "--no-edit", "feature"]);
    assert!(!ok, "merge was expected to conflict");

    let status = git::repo_full_status(repo.s()).await.unwrap();
    let entries = json(&status.entries);
    let conflicted = find_entry(&entries, "shared.txt");
    assert_eq!(conflicted["index_status"], "U");
    assert_eq!(conflicted["worktree_status"], "U");
    assert_eq!(conflicted["staged"], true);
    assert_eq!(conflicted["unstaged"], true);
    assert_eq!(conflicted["untracked"], false);
}

#[tokio::test]
async fn full_status_flags_binary_and_embedded_repositories() {
    let repo = TestRepo::new("status-binary");
    repo.commit("a.txt", "hi\n", "initial");

    repo.write_bytes("staged.bin", &[0x41, 0x00, 0x42, 0x00]);
    repo.git(&["add", "--", "staged.bin"]);
    repo.write_bytes("loose.bin", &[0x00, 0x01, 0x02]);
    let nested = repo.path.join("nested");
    std::fs::create_dir_all(&nested).unwrap();
    let (ok, out) = common::git_raw(
        &nested,
        &["-c", "init.defaultBranch=main", "init", "-q", "."],
    );
    assert!(ok, "{out}");
    std::fs::write(nested.join("inner.txt"), "x\n").unwrap();

    let status = git::repo_full_status(repo.s()).await.unwrap();
    let entries = json(&status.entries);

    assert_eq!(find_entry(&entries, "staged.bin")["binary"], true);
    let loose = find_entry(&entries, "loose.bin");
    assert_eq!(loose["binary"], true);
    assert_eq!(loose["additions_unstaged"], 0);

    let nested_entry = find_entry(&entries, "nested/");
    assert_eq!(nested_entry["embedded_repo"], true);
    assert_eq!(nested_entry["untracked"], true);
    assert_eq!(nested_entry["binary"], false);
}

#[tokio::test]
async fn stage_and_unstage_files_move_changes_between_index_and_worktree() {
    let repo = TestRepo::new("stage-files");
    repo.commit("a.txt", "one\n", "initial");
    repo.write("a.txt", "two\n");
    repo.write("b.txt", "brand new\n");

    git::stage_files(repo.s(), vec!["a.txt".into(), "b.txt".into()])
        .await
        .unwrap();
    let staged = json(&git::repo_full_status(repo.s()).await.unwrap().entries);
    assert_eq!(find_entry(&staged, "a.txt")["index_status"], "M");
    assert_eq!(find_entry(&staged, "b.txt")["index_status"], "A");

    git::unstage_files(repo.s(), vec!["a.txt".into(), "b.txt".into()])
        .await
        .unwrap();
    let unstaged = json(&git::repo_full_status(repo.s()).await.unwrap().entries);
    assert_eq!(find_entry(&unstaged, "a.txt")["worktree_status"], "M");
    assert_eq!(find_entry(&unstaged, "a.txt")["staged"], false);
    assert_eq!(find_entry(&unstaged, "b.txt")["untracked"], true);
}

#[tokio::test]
async fn large_stage_and_unstage_batches_preserve_exact_paths_in_one_index_update() {
    let repo = TestRepo::new("large-stage");
    let mut paths: Vec<_> = (0..160)
        .map(|i| format!("{i:03}-{}.txt", "document".repeat(12)))
        .collect();
    paths.push("-[a].txt".into());
    #[cfg(unix)]
    paths.push("tab\tand\nnewline".into());
    paths.sort();
    for path in &paths {
        repo.write(path, "content\n");
    }
    repo.write("-a.txt", "outside selection\n");

    for invalid in ["missing.txt", "first\0second", ""] {
        let mut batch = paths.clone();
        batch.push(invalid.into());
        assert!(git::stage_files(repo.s(), batch).await.is_err());
        assert!(repo.git_out(&["ls-files", "-z"]).is_empty());
    }
    git::stage_files(repo.s(), paths.clone()).await.unwrap();
    let index = repo.git_out(&["ls-files", "-z"]);
    assert_eq!(index.split_terminator('\0').collect::<Vec<_>>(), paths);
    git::unstage_files(repo.s(), paths.clone()).await.unwrap();
    assert!(repo.git_out(&["ls-files", "-z"]).is_empty());
    assert!(paths.iter().all(|path| repo.read(path) == "content\n"));

    repo.commit("base.txt", "base", "first commit");
    git::stage_files(repo.s(), paths.clone()).await.unwrap();
    git::unstage_files(repo.s(), paths).await.unwrap();
    assert_eq!(repo.git_out(&["ls-files", "-z"]), "base.txt\0");
}

#[tokio::test]
async fn unstage_files_works_before_the_first_commit() {
    let repo = TestRepo::new("stage-no-head");
    repo.write("a.txt", "one\n");
    git::stage_files(repo.s(), vec!["a.txt".into()])
        .await
        .unwrap();
    assert!(repo.porcelain().starts_with("A "));

    git::unstage_files(repo.s(), vec!["a.txt".into()])
        .await
        .unwrap();
    assert_eq!(repo.porcelain(), "?? a.txt");
    assert!(repo.exists("a.txt"));

    repo.git(&["add", "a.txt"]);
    repo.write("a.txt", "two\n");
    git::unstage_files(repo.s(), vec!["a.txt".into()])
        .await
        .unwrap();
    assert_eq!(repo.porcelain(), "?? a.txt");
    assert_eq!(repo.read("a.txt"), "two\n");
}

#[tokio::test]
async fn stage_hunk_stages_only_the_selected_hunk() {
    let repo = TestRepo::new("stage-hunk");
    repo.commit("f.txt", &lines(), "initial");
    repo.write("f.txt", &lines_edited());

    let diff = repo.git_out(&["diff", "--no-color", "--", "f.txt"]);
    let patch = first_hunk(&diff);
    assert!(patch.contains("+L2X"), "{patch}");
    assert!(!patch.contains("+L18X"), "{patch}");

    git::stage_hunk(repo.s(), patch).await.unwrap();

    let staged_diff = git::repo_staged_diff(repo.s()).await.unwrap();
    assert!(staged_diff.contains("+L2X"), "{staged_diff}");
    assert!(!staged_diff.contains("+L18X"), "{staged_diff}");

    let unstaged_diff = repo.git_out(&["diff", "--no-color", "--", "f.txt"]);
    assert!(unstaged_diff.contains("+L18X"), "{unstaged_diff}");
    assert!(!unstaged_diff.contains("+L2X"), "{unstaged_diff}");
}

#[tokio::test]
async fn unstage_hunk_reverses_only_the_selected_hunk() {
    let repo = TestRepo::new("unstage-hunk");
    repo.commit("f.txt", &lines(), "initial");
    repo.write("f.txt", &lines_edited());
    repo.git(&["add", "--", "f.txt"]);

    let cached = repo.git_out(&["diff", "--cached", "--no-color", "--", "f.txt"]);
    let patch = first_hunk(&cached);
    git::unstage_hunk(repo.s(), patch).await.unwrap();

    let staged_diff = git::repo_staged_diff(repo.s()).await.unwrap();
    assert!(!staged_diff.contains("+L2X"), "{staged_diff}");
    assert!(staged_diff.contains("+L18X"), "{staged_diff}");
    assert_eq!(repo.read("f.txt"), lines_edited());
}

#[tokio::test]
async fn stage_hunk_rejects_a_patch_that_does_not_apply() {
    let repo = TestRepo::new("stage-hunk-bad");
    repo.commit("f.txt", &lines(), "initial");

    let bogus = "diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1,2 +1,2 @@\n does-not-exist\n-nope\n+yep\n";
    let err = git::stage_hunk(repo.s(), bogus.to_string())
        .await
        .unwrap_err();
    assert!(!err.is_empty());
    assert_eq!(repo.porcelain(), "");
}

#[tokio::test]
async fn discard_hunk_reverts_one_hunk_in_the_worktree() {
    let repo = TestRepo::new("discard-hunk");
    repo.commit("f.txt", &lines(), "initial");
    repo.write("f.txt", &lines_edited());

    let patch = "diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1,5 +1,5 @@\n l1\n-L2X\n+l2\n l3\n l4\n l5\n";
    git::discard_hunk(repo.s(), patch.to_string())
        .await
        .unwrap();

    let content = repo.read("f.txt");
    assert!(content.contains("l2\n"), "{content}");
    assert!(!content.contains("L2X"), "{content}");
    assert!(content.contains("L18X"), "{content}");
}

#[tokio::test]
async fn commit_changes_requires_a_message_and_creates_a_commit() {
    let repo = TestRepo::new("commit");
    repo.commit("a.txt", "one\n", "initial");
    repo.write("a.txt", "two\n");
    repo.git(&["add", "--", "a.txt"]);

    let err = git::commit_changes(repo.s(), "   ".into(), None)
        .await
        .unwrap_err();
    assert!(err.contains("must not be empty"), "{err}");
    assert_eq!(repo.subjects(), vec!["initial"]);

    git::commit_changes(repo.s(), "  second change  ".into(), None)
        .await
        .unwrap();
    assert_eq!(repo.subjects(), vec!["second change", "initial"]);
    assert_eq!(repo.porcelain(), "");
}

#[tokio::test]
async fn commit_identity_binds_linked_worktree_and_rechecks_git_include() {
    let repo = TestRepo::new("identity-main");
    repo.commit("base.txt", "base\n", "base");
    let path = common::scratch_path("identity-linked");
    repo.git(&["worktree", "add", "-b", "linked", path.to_str().unwrap()]);
    let linked = TestRepo::adopt(path);
    let git_dir = linked.git(&["rev-parse", "--absolute-git-dir"]);
    let include = repo.path.join("identity.conf");
    repo.write(
        "identity.conf",
        "[author]\n name = Included Author\n email = included@example.invalid\n",
    );
    repo.git(&[
        "config",
        &format!("includeIf.gitdir:{git_dir}.path"),
        include.to_str().unwrap(),
    ]);
    let reviewed = json(&git::commit_identity_preview(linked.s()).await.unwrap());
    let other = json(&git::commit_identity_preview(repo.s()).await.unwrap());
    assert_ne!(reviewed["gitDir"], other["gitDir"]);
    assert_eq!(reviewed["author"]["name"], "Included Author");
    assert_eq!(reviewed["committer"]["name"], "Test User");
    assert_eq!(other["author"]["name"], "Test User");

    linked.write("base.txt", "changed\n");
    linked.git(&["add", "base.txt"]);
    let head = linked.head();
    let mut wrong_worktree = reviewed.clone();
    wrong_worktree["gitDir"] = other["gitDir"].clone();
    assert!(git::commit_changes_with_identity(
        linked.s(),
        "wrong worktree".into(),
        serde_json::from_value(wrong_worktree).unwrap()
    )
    .await
    .unwrap_err()
    .contains("__COMMIT_IDENTITY_CHANGED__"));

    repo.write(
        "identity.conf",
        "[author]\n name = Changed Author\n email = changed@example.invalid\n",
    );
    assert!(git::commit_changes_with_identity(
        linked.s(),
        "stale review".into(),
        serde_json::from_value(reviewed).unwrap()
    )
    .await
    .unwrap_err()
    .contains("__COMMIT_IDENTITY_CHANGED__"));
    assert_eq!(linked.head(), head);
    assert_eq!(linked.git(&["diff", "--cached", "--name-only"]), "base.txt");
    let fresh = git::commit_identity_preview(linked.s()).await.unwrap();
    git::commit_changes_with_identity(linked.s(), "fresh review".into(), fresh)
        .await
        .unwrap();
    assert_eq!(
        linked.git(&["show", "-s", "--format=%an|%ae|%cn|%ce", "HEAD"]),
        "Changed Author|changed@example.invalid|Test User|test@example.com"
    );
}

#[tokio::test]
async fn commit_identity_environment_uses_the_same_git_process_defaults() {
    if std::env::var_os("L8GIT_TEST_IDENTITY_CHILD").is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "commit_identity_environment_uses_the_same_git_process_defaults",
                "--nocapture",
            ])
            .env("L8GIT_TEST_IDENTITY_CHILD", "1")
            .env("GIT_COMMITTER_NAME", "Environment Committer")
            .env("GIT_COMMITTER_EMAIL", "override@example.invalid")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        return;
    }
    let repo = TestRepo::new("identity-env");
    repo.write("base.txt", "base\n");
    repo.git(&["add", "base.txt"]);
    let fresh = git::commit_identity_preview(repo.s()).await.unwrap();
    assert_eq!(
        json(&fresh)["committer"]["email"],
        "override@example.invalid"
    );
    git::commit_changes_with_identity(repo.s(), "environment review".into(), fresh)
        .await
        .unwrap();
    assert_eq!(
        repo.git(&["show", "-s", "--format=%cn <%ce>"]),
        "Environment Committer <override@example.invalid>"
    );
}

#[tokio::test]
async fn commit_identity_rejects_an_operation_started_after_preview() {
    let repo = TestRepo::new("identity-in-progress");
    let head = repo.commit("base.txt", "base\n", "base");
    repo.write("base.txt", "staged\n");
    repo.git(&["add", "base.txt"]);
    let reviewed = git::commit_identity_preview(repo.s()).await.unwrap();
    repo.write(".git/CHERRY_PICK_HEAD", &format!("{head}\n"));
    assert!(git::commit_identity_preview(repo.s())
        .await
        .err()
        .unwrap()
        .contains("__COMMIT_IDENTITY_OPERATION__"));
    assert!(
        git::commit_changes_with_identity(repo.s(), "operation started".into(), reviewed)
            .await
            .unwrap_err()
            .contains("__COMMIT_IDENTITY_OPERATION__")
    );
    assert_eq!(repo.head(), head);
}

#[tokio::test]
async fn commit_and_amend_follow_git_message_cleanup_configuration() {
    let repo = TestRepo::new("message-cleanup");
    repo.write_bytes(
        ".git/fixture-template",
        b"Fixture template subject\n\n# template comment\n",
    );
    repo.git(&["config", "commit.template", ".git/fixture-template"]);

    let draft = "Fixture subject\n\n# comment\n#123\nRefs: #123  \n\n\n# ------------------------ >8 ------------------------\nText below the marker";
    let whitespace = "Fixture subject\n\n# comment\n#123\nRefs: #123\n\n# ------------------------ >8 ------------------------\nText below the marker";
    let strip = "Fixture subject\n\nRefs: #123\n\nText below the marker";
    let read_message = || repo.git_out(&["show", "-s", "--format=%B", "HEAD"]);
    for (mode, expected) in [
        (None, whitespace),
        (Some("default"), whitespace),
        (Some("whitespace"), whitespace),
        (Some("strip"), strip),
        (Some("verbatim"), draft),
        (Some("scissors"), whitespace),
    ] {
        if let Some(mode) = mode {
            repo.git(&["config", "commit.cleanup", mode]);
        }
        repo.write("fixture.txt", &format!("{mode:?}\n"));
        repo.git(&["add", "--", "fixture.txt"]);
        git::commit_changes(repo.s(), draft.into(), None)
            .await
            .unwrap();
        assert_eq!(
            read_message().trim_end_matches('\n'),
            expected,
            "commit {mode:?}"
        );
        git::commit_amend(repo.s(), format!("{draft}\nAmended"), Some(repo.head()))
            .await
            .unwrap();
        assert_eq!(
            read_message().trim_end_matches('\n'),
            format!("{expected}\nAmended"),
            "amend {mode:?}"
        );
    }

    #[cfg(unix)]
    {
        let scissors = "Fixture subject\n\n# comment\n#123\nRefs: #123";
        let edit = |editor: &str, args: &[&str]| {
            let output = std::process::Command::new("git")
                .current_dir(&repo.path)
                .env("GIT_EDITOR", editor)
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success(), "{:?}", output.stderr);
        };
        for (mode, expected) in [("default", strip), ("scissors", scissors)] {
            repo.git(&["config", "commit.cleanup", mode]);
            edit("true", &["commit", "--amend", "-e", "-m", draft]);
            assert_eq!(
                read_message().trim_end_matches('\n'),
                expected,
                "editor {mode}"
            );
        }
        repo.git(&["config", "commit.cleanup", "default"]);
        edit(
            "sh -c 'echo Edited >> \"$1\"' --",
            &["commit", "--allow-empty"],
        );
        let templated = read_message();
        assert!(templated.starts_with("Fixture template subject\n"));
        assert!(templated.contains("Edited"));
        assert!(!templated.contains("# template comment"));
    }

    repo.git(&["config", "commit.cleanup", "strip"]);
    repo.git(&["config", "core.commentChar", "!"]);
    repo.write("fixture.txt", "custom comment character\n");
    repo.git(&["add", "--", "fixture.txt"]);
    git::commit_amend(
        repo.s(),
        "Fixture subject\n\n! custom comment\n#123\nRefs: #123".into(),
        Some(repo.head()),
    )
    .await
    .unwrap();
    assert_eq!(
        read_message().trim_end_matches('\n'),
        "Fixture subject\n\n#123\nRefs: #123"
    );
}

#[tokio::test]
async fn commit_amend_rewrites_head_without_adding_a_commit() {
    let repo = TestRepo::new("amend");
    repo.commit("a.txt", "one\n", "initial");
    let first = repo.commit("b.txt", "two\n", "second");
    repo.git(&["config", "user.name", "New Committer"]);

    repo.write("b.txt", "two-fixed\n");
    repo.git(&["add", "--", "b.txt"]);
    git::commit_amend(repo.s(), "second, fixed".into(), None)
        .await
        .unwrap();

    assert_eq!(repo.subjects(), vec!["second, fixed", "initial"]);
    assert_ne!(repo.head(), first);
    assert_eq!(repo.git(&["show", "HEAD:b.txt"]), "two-fixed");
    assert_eq!(repo.git(&["show", "-s", "--format=%an|%cn"]), "Test User|New Committer");
    assert!(git::commit_amend(repo.s(), "".into(), None).await.is_err());
}

#[tokio::test]
async fn repo_file_content_at_reads_history_index_and_missing_files() {
    let repo = TestRepo::new("content-at");
    repo.commit("a.txt", "v1\n", "c1");
    repo.commit("a.txt", "v2\n", "c2");
    repo.write("a.txt", "v3-index\n");
    repo.git(&["add", "--", "a.txt"]);

    assert_eq!(
        git::repo_file_content_at(repo.s(), "a.txt".into(), "HEAD".into())
            .await
            .unwrap(),
        "v2\n"
    );
    assert_eq!(
        git::repo_file_content_at(repo.s(), "a.txt".into(), "HEAD~1".into())
            .await
            .unwrap(),
        "v1\n"
    );
    assert_eq!(
        git::repo_file_content_at(repo.s(), "a.txt".into(), "".into())
            .await
            .unwrap(),
        "v3-index\n"
    );
    assert_eq!(
        git::repo_file_content_at(repo.s(), "nope.txt".into(), "HEAD".into())
            .await
            .unwrap(),
        ""
    );
}

#[tokio::test]
async fn repo_file_diff_separates_staged_unstaged_untracked_and_binary() {
    let repo = TestRepo::new("file-diff");
    repo.commit("f.txt", &lines(), "initial");
    repo.write("f.txt", &lines_edited());
    repo.git(&["add", "--", "f.txt"]);
    repo.write("f.txt", &format!("{}extra\n", lines_edited()));

    let both = json(
        &git::repo_file_diff(repo.s(), "f.txt".into(), false, None)
            .await
            .unwrap(),
    );
    assert!(both["staged"].as_str().unwrap().contains("+L2X"));
    assert!(both["unstaged"].as_str().unwrap().contains("+extra"));
    assert_eq!(both["is_binary"], false);
    assert!(both["untracked_plain"].is_null());

    repo.write("plain.txt", "raw content\n");
    let untracked = json(
        &git::repo_file_diff(repo.s(), "plain.txt".into(), true, None)
            .await
            .unwrap(),
    );
    assert_eq!(untracked["untracked_plain"], "raw content\n");
    assert_eq!(untracked["is_binary"], false);

    repo.write_bytes("blob.bin", &[0x00, 0x01, 0x02, 0x00]);
    let binary = json(
        &git::repo_file_diff(repo.s(), "blob.bin".into(), true, None)
            .await
            .unwrap(),
    );
    assert_eq!(binary["is_binary"], true);
    assert!(binary["untracked_plain"].is_null());
}

#[tokio::test]
async fn untracked_display_preview_bounds_lines_and_bytes_without_shortening_the_review() {
    let repo = TestRepo::new("untracked-preview-limits");
    let lines = "entry\r\n".repeat(2000);
    repo.write("lines.txt", &lines);
    let preview = |path: &str| git::repo_untracked_file_preview(repo.s(), path.to_owned());
    let exact = json(&preview("lines.txt").await.unwrap());
    assert_eq!(exact["truncated"], false);
    assert_eq!(exact["text"], lines.as_str());
    repo.write("lines.txt", &format!("{lines}last entry"));
    let limited = json(&preview("lines.txt").await.unwrap());
    assert_eq!(limited["truncated"], true);
    assert_eq!(limited["text"], lines.as_str());

    let cap = 256 * 1024;
    let exact_bytes = "x".repeat(cap);
    repo.write("large.txt", &exact_bytes);
    assert_eq!(json(&preview("large.txt").await.unwrap())["truncated"], false);
    let prefix = "x".repeat(cap - 1);
    let full = format!("{prefix}🦀{}end", "y".repeat(3 * 1024 * 1024));
    repo.write("large.txt", &full);
    let limited = json(&preview("large.txt").await.unwrap());
    assert_eq!(limited["truncated"], true);
    assert_eq!(limited["text"], prefix.as_str());
    let review = json(&git::repo_file_diff(repo.s(), "large.txt".into(), true, Some(true)).await.unwrap());
    assert_eq!(review["untracked_plain"], full.as_str());
    assert!(review["fingerprint"].as_str().is_some());
}

#[tokio::test]
async fn untracked_display_preview_handles_empty_binary_and_lossy_text() {
    let repo = TestRepo::new("untracked-preview-types");
    for (name, data, text, binary) in [
        ("empty", &b""[..], Some(""), false),
        ("binary", &b"hello\0world"[..], None, true),
        ("text", &b"x\xffabc"[..], Some("x�abc"), false),
    ] {
        repo.write_bytes(name, data);
        let result = json(&git::repo_untracked_file_preview(repo.s(), name.into()).await.unwrap());
        assert_eq!(result["text"].as_str(), text);
        assert_eq!(result["is_binary"], binary);
        assert_eq!(result["truncated"], false);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn repo_file_diff_preserves_mode_only_headers_on_both_sides() {
    use std::os::unix::fs::PermissionsExt;

    let repo = TestRepo::new("file-diff-mode-only");
    repo.git(&["config", "core.fileMode", "true"]);
    for file in ["mode.txt", "text.txt", "mixed.txt"] {
        repo.write(file, "base content\n");
        std::fs::set_permissions(repo.path.join(file), std::fs::Permissions::from_mode(0o644))
            .unwrap();
    }
    repo.write_bytes("blob.bin", &[0, 1, 2]);
    std::fs::set_permissions(
        repo.path.join("blob.bin"),
        std::fs::Permissions::from_mode(0o644),
    )
    .unwrap();
    repo.commit_all("initial");
    repo.write("text.txt", "text edit\n");
    repo.write("mixed.txt", "mixed edit\n");
    for file in ["mode.txt", "mixed.txt", "blob.bin"] {
        std::fs::set_permissions(repo.path.join(file), std::fs::Permissions::from_mode(0o755))
            .unwrap();
    }

    let status = json(&git::repo_status(repo.s()).await.unwrap());
    assert_eq!(find_entry(&status, "blob.bin")["binary"], true);
    assert_eq!(find_entry(&status, "mode.txt")["binary"], false);

    let mode_patch = "diff --git a/mode.txt b/mode.txt\nold mode 100644\nnew mode 100755\n";
    for sector in ["unstaged", "staged"] {
        let mode = json(
            &git::repo_file_diff(repo.s(), "mode.txt".into(), false, Some(true))
                .await
                .unwrap(),
        );
        assert_eq!(mode[sector], mode_patch);
        let other = if sector == "unstaged" {
            "staged"
        } else {
            "unstaged"
        };
        assert!(mode[other].is_null());
        assert_eq!(mode["is_binary"], false);
        assert!(mode["fingerprint"].is_string());
        if sector == "unstaged" {
            git::stage_files(repo.s(), vec!["mode.txt".into()])
                .await
                .unwrap();
        }
    }

    for (file, content, mixed) in [
        ("text.txt", "text edit", false),
        ("mixed.txt", "mixed edit", true),
    ] {
        let diff = json(
            &git::repo_file_diff(repo.s(), file.into(), false, Some(true))
                .await
                .unwrap(),
        );
        let patch = diff["unstaged"].as_str().unwrap();
        assert!(patch.contains("\n@@ ") && patch.contains(&format!("\n+{content}\n")));
        assert_eq!(
            patch.contains("\nold mode 100644\nnew mode 100755\n"),
            mixed
        );
    }
}

#[tokio::test]
async fn repo_file_diff_reports_binary_for_tracked_blobs() {
    let repo = TestRepo::new("file-diff-binary");
    repo.write_bytes("blob.bin", &[0x00, 0x01, 0x02, 0x00]);
    repo.commit_all("initial");
    repo.write_bytes("blob.bin", &[0x00, 0x09, 0x09, 0x00, 0x07]);

    let res = json(
        &git::repo_file_diff(repo.s(), "blob.bin".into(), false, None)
            .await
            .unwrap(),
    );
    assert_eq!(res["is_binary"], true);
    assert!(res["staged"].is_null());
    assert!(res["unstaged"].is_null());
}

#[tokio::test]
async fn overview_counts_a_rename_once_and_reports_the_checked_out_branch() {
    let repo = TestRepo::new("dashboard-overview");
    let read = || git::repos_overview(vec![repo.s()]);
    let unborn = read().await.unwrap().pop().unwrap();
    assert_eq!(unborn.branch, "main");
    assert_eq!(unborn.last_commit_at, None);

    repo.commit("# branch.head decoy", "tracked", "first");
    repo.git(&["branch", "tracking"]);
    repo.git(&["branch", "--set-upstream-to=tracking"]);
    repo.commit("other.txt", "second", "second");
    repo.git(&["mv", "# branch.head decoy", "renamed.txt"]);
    repo.write("untracked.txt", "new");
    let overview = read().await.unwrap().pop().unwrap();
    assert_eq!(overview.branch, "main");
    assert_eq!((overview.ahead, overview.behind), (1, 0));
    assert_eq!(overview.dirty_count, 2);
    repo.git(&["checkout", "--detach", "-q"]);
    let detached = read().await.unwrap().pop().unwrap();
    assert_eq!(detached.branch, "HEAD");
    assert_eq!((detached.ahead, detached.behind), (0, 0));
}

#[tokio::test]
async fn overview_retains_bare_history_and_reports_invalid_paths() {
    let repo = TestRepo::new("overview-source");
    repo.commit("root", "content", "first");
    let bare = TestRepo::bare("overview-bare");
    repo.git(&["push", &bare.s(), "main"]);
    let missing = common::scratch_path("overview-missing");
    let empty = TestRepo::bare("overview-bare-empty");
    empty.git(&["symbolic-ref", "HEAD", "refs/heads/trunk"]);
    let rows = git::repos_overview(vec![
        bare.s(),
        missing.to_string_lossy().into_owned(),
        empty.s(),
    ])
    .await
    .unwrap();
    assert_eq!(rows[0].branch, "main");
    assert!(rows[0].last_commit_at.is_some() && rows[0].error.is_none());
    assert_eq!(rows[0].dirty_count, 0);
    let missing_error = rows[1].error.as_deref().unwrap();
    assert!(
        missing_error.contains(missing.file_name().unwrap().to_str().unwrap()),
        "{missing_error}"
    );
    assert_eq!(rows[2].branch, "trunk");
    assert!(rows[2].last_commit_at.is_none() && rows[2].error.is_none());
}

#[tokio::test]
async fn repo_search_commits_matches_subject_author_email_and_hash() {
    let repo = TestRepo::new("search-fields");
    let first = repo.commit("a.txt", "1\n", "add login form");
    repo.git(&["config", "user.name", "Alice Cooper"]);
    repo.git(&["config", "user.email", "alice@corp.example"]);
    repo.commit("b.txt", "2\n", "fix parser crash");

    let by_subject = git::repo_search_commits(repo.s(), "LOGIN".into(), 0, 20, None, None, None)
        .await
        .unwrap();
    assert_eq!(by_subject.len(), 1);
    assert_eq!(json(&by_subject[0].commit)["subject"], "add login form");

    let by_author = git::repo_search_commits(repo.s(), "alice c".into(), 0, 20, None, None, None)
        .await
        .unwrap();
    assert_eq!(by_author.len(), 1);
    assert_eq!(json(&by_author[0].commit)["subject"], "fix parser crash");

    let by_email = git::repo_search_commits(
        repo.s(),
        "corp.example".into(),
        0,
        20,
        Some(true),
        Some(false),
        None,
    )
    .await
    .unwrap();
    assert_eq!(by_email.len(), 1);

    let by_hash = git::repo_search_commits(
        repo.s(),
        first[..8].to_string(),
        0,
        20,
        None,
        Some(false),
        None,
    )
    .await
    .unwrap();
    assert_eq!(by_hash.len(), 1);
    assert_eq!(json(&by_hash[0].commit)["hash"], first);
}

#[tokio::test]
async fn repo_search_commits_preserves_object_identity_and_output_boundaries() {
    let path = common::scratch_path("search-sha256");
    std::fs::create_dir_all(&path).unwrap();
    let (ok, output) = common::git_raw(&path, &["init", "-q", "--object-format=sha256"]);
    assert!(ok, "{output}");
    let repo = TestRepo::adopt(path);
    let root = repo.commit("root.txt", "root\n", "Original SHA-256 commit");
    assert_eq!(root.len(), 64);
    let blob = repo.git(&["rev-parse", "HEAD:root.txt"]);
    let missing = "e".repeat(64);
    repo.write("a.txt", "ordinary path\n");
    #[cfg(unix)]
    let meta_like = format!("{missing}\x1ffake\x1fFixture\x1fmail\x1fdate\x1f\x1fdecoy path\x1f");
    #[cfg(not(unix))]
    let meta_like = format!("{missing}-decoy path");
    repo.write(&meta_like, "metadata-shaped path\n");
    let tip = repo.commit_all(&format!("Mention {root}, {missing}, and {blob} as text"));
    repo.git(&["commit", "--allow-empty", "-qm", "Empty searchable commit"]);
    let before = repo.git(&["show-ref", "--head"]);
    let opened = git::open_repo(repo.s(), None).await.unwrap();
    assert_eq!(json(&opened)["commits"][2]["hash"], root);
    let read = |query: String, skip, limit, paths| {
        git::repo_search_commits(repo.s(), query, skip, limit, None, Some(paths), None)
    };
    let exact = read(root.to_ascii_uppercase(), 0, 1, true).await.unwrap();
    assert_eq!(exact.len(), 1);
    assert_eq!(json(&exact[0].commit)["hash"], root);
    assert!(exact[0].matched_paths.is_empty());
    let inspect = git::repo_commit_inspect(repo.s(), root.clone()).await.unwrap();
    let inspect = json(&inspect);
    assert!(inspect["header"]
        .as_str()
        .unwrap()
        .starts_with(&format!("commit {root}\n")));
    assert_eq!(inspect["files"][0]["path"], "root.txt");
    let without_paths = read(root.clone(), 0, 1, false).await.unwrap();
    assert_eq!(json(&without_paths[0].commit)["hash"], root);
    assert!(read(root.clone(), 1, 1, true).await.unwrap().is_empty());
    assert!(read(missing, 0, 10, true).await.unwrap().is_empty());
    assert!(read(blob, 0, 10, true).await.unwrap().is_empty());
    assert!(read("g".repeat(64), 0, 10, true).await.unwrap().is_empty());
    assert!(
        git::repo_search_commits(repo.s(), root.clone(), 0, 1, None, None, Some(1))
            .await
            .unwrap()
            .is_empty()
    );
    let paths = read("decoy path".into(), 0, 10, true).await.unwrap();
    assert_eq!(paths.len(), 1);
    assert_eq!(json(&paths[0].commit)["hash"], tip);
    assert_eq!(paths[0].matched_paths, [meta_like]);
    let abbreviated = read(root[..40].to_string(), 0, 10, false).await.unwrap();
    assert_eq!(
        abbreviated.len(),
        2,
        "40 characters are a partial search in SHA-256"
    );
    let text = read("Empty searchable".into(), 0, 10, true).await.unwrap();
    assert_eq!(text.len(), 1);
    assert_eq!(json(&text[0].commit)["hash"], repo.head());
    assert_eq!(repo.git(&["show-ref", "--head"]), before);
    assert!(repo.git(&["status", "--porcelain"]).is_empty());

    let sha1 = TestRepo::new("search-sha1-full");
    let sha1_root = sha1.commit("root.txt", "root\n", "Original SHA-1 commit");
    assert_eq!(sha1_root.len(), 40);
    sha1.commit("mention.txt", "mention\n", &format!("Mention {sha1_root}"));
    let exact = git::repo_search_commits(sha1.s(), sha1_root.clone(), 0, 10, None, None, None)
        .await
        .unwrap();
    assert_eq!(exact.len(), 1);
    assert_eq!(json(&exact[0].commit)["hash"], sha1_root);
    assert!(
        git::repo_search_commits(sha1.s(), root, 0, 10, None, None, None)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn repo_search_commits_keeps_control_characters_inside_metadata() {
    let repo = TestRepo::new("search-metadata-fields");
    repo.git(&["config", "user.name", "Alice\x1fReviewer"]);
    let subject = "Review\x1fnotes";
    let body = "First\x1fsecond";
    repo.commit("review.txt", "details\n", &format!("{subject}\n\n{body}"));

    let opened = git::open_repo(repo.s(), None).await.unwrap();
    assert_eq!(json(&opened)["commits"][0]["subject"], subject);
    for file in ["", "review.txt"] {
        let filter = git::HistoryFilter { file: file.into(), ..Default::default() };
        let rows = git::repo_history_page(repo.s(), filter, 0, 10).await.unwrap();
        assert_eq!(json(&rows)[0]["subject"], subject);
        assert_eq!(json(&rows)[0]["author"], "Alice\x1fReviewer");
    }
    for with_paths in [false, true] {
        let hits = git::repo_search_commits(
            repo.s(), "review".into(), 0, 10, None, Some(with_paths), None,
        ).await.unwrap();
        assert_eq!(hits.len(), 1);
        let entry = json(&hits[0].commit);
        assert_eq!(entry["author"], "Alice\x1fReviewer");
        assert_eq!(entry["subject"], subject);
        assert_eq!(entry["body"].as_str().unwrap().trim_end(), body);
        assert_eq!(hits[0].matched_paths.len(), usize::from(with_paths));
    }
}

#[tokio::test]
async fn repo_search_commits_ignores_queries_below_the_minimum_length() {
    let repo = TestRepo::new("search-min");
    repo.commit("a.txt", "1\n", "aaa bbb");

    assert!(
        git::repo_search_commits(repo.s(), "a".into(), 0, 20, None, None, None)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(
        git::repo_search_commits(repo.s(), " ".into(), 0, 20, None, None, None)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        git::repo_search_commits(repo.s(), "aa".into(), 0, 20, None, None, None)
            .await
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn repo_search_commits_errors_outside_a_repository() {
    let dir = common::scratch_path("search-not-a-repo");
    std::fs::create_dir_all(&dir).unwrap();
    let err = common::expect_err(
        git::repo_search_commits(
            dir.to_string_lossy().to_string(),
            "anything".into(),
            0,
            20,
            None,
            None,
            None,
        )
        .await,
    );
    assert!(err.contains("not a git repository"), "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn repo_search_commits_finds_commits_by_touched_path() {
    let repo = TestRepo::new("search-paths");
    repo.commit("src/deep/module.ts", "export {}\n", "unrelated subject");
    repo.commit("docs/readme.md", "docs\n", "another subject");

    let hits = git::repo_search_commits(repo.s(), "module.ts".into(), 0, 20, None, None, None)
        .await
        .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(json(&hits[0].commit)["subject"], "unrelated subject");

    let no_paths =
        git::repo_search_commits(repo.s(), "module.ts".into(), 0, 20, None, Some(false), None)
            .await
            .unwrap();
    assert!(no_paths.is_empty(), "path search must be opt-out-able");
}

#[tokio::test]
async fn repo_search_commits_should_report_matched_paths() {
    let repo = TestRepo::new("search-paths-bug");
    repo.commit("src/deep/module.ts", "export {}\n", "unrelated subject");
    repo.commit(
        "src/other.ts",
        "export {}\n",
        "body carries paths\n\nsrc/deep/module.ts\n\nnot a real path list\n",
    );

    let hits = git::repo_search_commits(repo.s(), "module.ts".into(), 0, 20, None, None, None)
        .await
        .unwrap();
    assert_eq!(hits.len(), 2);

    let by_path = hits
        .iter()
        .find(|h| json(&h.commit)["subject"] == "unrelated subject")
        .expect("commit touching the file must be found");
    assert_eq!(
        json(&by_path.commit)["body"],
        "",
        "the commit body must not contain the changed file list"
    );
    assert_eq!(
        by_path.matched_paths,
        vec!["src/deep/module.ts".to_string()]
    );

    let by_body = hits
        .iter()
        .find(|h| json(&h.commit)["subject"] == "body carries paths")
        .expect("commit mentioning the path in its body must be found");
    let body = json(&by_body.commit)["body"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    assert!(
        body.contains("src/deep/module.ts") && body.contains("not a real path list"),
        "a multi-line body must survive intact, got {body:?}"
    );
    assert!(
        !body.contains("src/other.ts"),
        "the changed file list must not leak into the body, got {body:?}"
    );
    assert!(
        by_body.matched_paths.is_empty(),
        "path-looking body lines must not become matched paths, got {:?}",
        by_body.matched_paths
    );
}

#[tokio::test]
async fn repo_search_commits_applies_skip_and_limit_to_matches() {
    let repo = TestRepo::new("search-page");
    for n in 1..=5 {
        repo.commit(&format!("f{n}.txt"), "x\n", &format!("feat number {n}"));
    }

    let all = git::repo_search_commits(repo.s(), "feat".into(), 0, 20, None, Some(false), None)
        .await
        .unwrap();
    assert_eq!(all.len(), 5);
    assert_eq!(json(&all[0].commit)["subject"], "feat number 5");

    let page = git::repo_search_commits(repo.s(), "feat".into(), 2, 2, None, Some(false), None)
        .await
        .unwrap();
    assert_eq!(page.len(), 2);
    assert_eq!(json(&page[0].commit)["subject"], "feat number 3");
    assert_eq!(json(&page[1].commit)["subject"], "feat number 2");
}

#[tokio::test]
async fn repo_search_commits_honours_the_scan_limit() {
    let repo = TestRepo::new("search-scan");
    repo.commit("old.txt", "x\n", "needle in the haystack");
    for n in 1..=10 {
        repo.commit(&format!("f{n}.txt"), "x\n", &format!("filler {n}"));
    }

    let shallow =
        git::repo_search_commits(repo.s(), "needle".into(), 0, 20, None, Some(false), Some(3))
            .await
            .unwrap();
    assert!(
        shallow.is_empty(),
        "scan_limit must bound how much history is read"
    );

    let deep = git::repo_search_commits(
        repo.s(),
        "needle".into(),
        0,
        20,
        None,
        Some(false),
        Some(500),
    )
    .await
    .unwrap();
    assert_eq!(deep.len(), 1);
}

#[tokio::test]
async fn repo_blame_maps_every_line_to_its_introducing_commit() {
    let repo = TestRepo::new("blame");
    let first = repo.commit("f.txt", "alpha\nbeta\n", "first commit");
    repo.git(&["config", "user.name", "Second Author"]);
    let second = repo.commit("f.txt", "alpha\nbeta\ngamma\n", "second commit");

    let entries = git::repo_blame(repo.s(), "f.txt".into(), None)
        .await
        .unwrap();
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[0].line_no, 1);
    assert_eq!(entries[0].content, "alpha");
    assert_eq!(*entries[0].commit_hash, first);
    assert_eq!(&*entries[0].author, "Test User");
    assert_eq!(&*entries[0].summary, "first commit");
    assert_eq!(*entries[0].short_hash, first[..8]);
    assert!(entries[0].timestamp > 0);
    assert!(entries[0].previous.is_none());

    assert_eq!(entries[2].line_no, 3);
    assert_eq!(entries[2].content, "gamma");
    assert_eq!(*entries[2].commit_hash, second);
    assert_eq!(&*entries[2].author, "Second Author");
    let previous = entries[2].previous.as_ref().unwrap();
    assert_eq!(previous.commit, first);
    assert_eq!(previous.file, "f.txt");

    let historic = git::repo_blame(repo.s(), "f.txt".into(), Some(first.clone()))
        .await
        .unwrap();
    assert_eq!(historic.len(), 2);
}

#[tokio::test]
async fn blame_predecessor_opens_the_git_reported_renamed_path_from_local_objects() {
    let repo = TestRepo::new("blame-previous");
    let old_path = "old résumé [notes].txt";
    let new_path = "new [notes].txt";
    let tail: String = (0..40).map(|i| format!("unchanged fixture line {i}\n")).collect();
    let root = repo.commit(old_path, &format!("old_value\n{tail}"), "root");
    repo.git(&["mv", "--", old_path, new_path]);
    repo.write(new_path, &format!("new_value\n{tail}"));
    let changed = repo.commit_all("rename and edit");
    let head = repo.head();
    let status = repo.porcelain();
    let entries = git::repo_blame(repo.s(), new_path.into(), None).await.unwrap();
    assert_eq!(*entries[0].commit_hash, changed);
    assert_eq!(entries[0].content, "new_value");
    let previous = entries[0].previous.as_ref().unwrap();
    assert_eq!(previous.file, old_path);
    assert_eq!(previous.commit, root);
    assert!(entries[1].previous.is_none());
    let historical = git::repo_blame(repo.s(), previous.file.clone(), Some(previous.commit.clone()))
        .await.unwrap();
    assert_eq!(historical[0].content, "old_value");
    assert_eq!(repo.head(), head);
    assert_eq!(repo.porcelain(), status);

    let object = repo.git(&["rev-parse", &format!("{root}:{old_path}")]);
    std::fs::remove_file(repo.path.join(".git/objects").join(&object[..2]).join(&object[2..])).unwrap();
    assert!(git::repo_blame(repo.s(), previous.file.clone(), Some(previous.commit.clone())).await.is_err());
}

#[tokio::test]
async fn shallow_blame_boundary_does_not_invent_a_predecessor() {
    let source = TestRepo::new("blame-shallow-source");
    source.commit("text.txt", "old\n", "root");
    source.commit("text.txt", "new\n", "edit");
    let path = common::scratch_path("blame-shallow");
    source.git(&["clone", "--depth", "1", &source.file_url(), path.to_str().unwrap()]);
    let shallow = TestRepo::adopt(path);
    let entries = git::repo_blame(shallow.s(), "text.txt".into(), None).await.unwrap();
    assert_eq!(entries[0].content, "new");
    assert!(entries[0].previous.is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn repo_commit_inspect_matches_separate_git_reads_for_odd_names_merges_and_config() {
    let repo = TestRepo::new("inspect-combined");
    let body: String = (0..40).map(|i| format!("line {i}\n")).collect();
    repo.write("old name.txt", &body);
    repo.commit_all("root\n\n1\t2\tnot-a-file\n-\t-\tnot-a-file");
    let main = repo.git(&["branch", "--show-current"]);
    repo.git(&["checkout", "-q", "-b", "topic"]);
    repo.write("1\t2\tcount.txt", "a\n");
    repo.write("new\nline 3\t4\tq.txt", "a\n");
    repo.write("quo\"te é.txt", "a\n");
    repo.write("data.bin", "a\0b");
    repo.commit_all("odd names");
    repo.git(&["checkout", "-q", &main]);
    repo.git(&["mv", "old name.txt", "neu ü.txt"]);
    repo.write("neu ü.txt", &format!("{body}more\n"));
    repo.commit_all("rename");
    repo.git(&["merge", "-q", "--no-ff", "-m", "merge", "topic"]);
    repo.git(&["commit", "-q", "--allow-empty", "-m", "empty"]);
    repo.git(&["tag", "-a", "v1", "-m", "tag"]);

    let expected_files = [("HEAD", 0), ("HEAD^", 4), ("HEAD^^", 1), ("topic", 4), ("topic^", 1)];
    for config in [None, Some(["diff.renames", "false"]), Some(["log.showRoot", "false"]), Some(["diff.algorithm", "patience"])] {
        for (revision, count) in expected_files {
            let hash = repo.git(&["rev-parse", revision]);
            let header = repo.git(&[
                "show", "--no-patch", "--no-notes", "--format=fuller", "--stat=200", &hash,
            ]);
            if let Some([key, value]) = config {
                repo.git(&["config", key, value]);
            }
            let inspect = git::repo_commit_inspect(repo.s(), hash.clone()).await.unwrap();
            let named = git::repo_commit_inspect(repo.s(), revision.into()).await.unwrap();
            if let Some([key, _]) = config {
                repo.git(&["config", "--unset", key]);
            }
            assert_eq!(inspect.header, header.trim(), "{revision} {config:?}");
            assert_eq!(inspect.files.len(), count, "{revision} {config:?}");
            assert_eq!(common::json(&inspect), common::json(&named));
        }
    }
    let rename = git::repo_commit_inspect(repo.s(), repo.git(&["rev-parse", "HEAD^^"])).await.unwrap();
    assert_eq!(rename.files[0].path, "neu ü.txt");
    assert_eq!(rename.files[0].previous_path.as_deref(), Some("old name.txt"));
    assert_eq!((rename.files[0].additions, rename.files[0].deletions), (1, 0));
    let odd = git::repo_commit_inspect(repo.s(), "topic".into()).await.unwrap();
    let paths: Vec<_> = odd.files.iter().map(|file| (file.path.as_str(), file.binary)).collect();
    assert_eq!(
        paths,
        [("1\t2\tcount.txt", false), ("data.bin", true), ("new\nline 3\t4\tq.txt", false), ("quo\"te é.txt", false)]
    );
    let tag = git::repo_commit_inspect(repo.s(), repo.git(&["rev-parse", "v1"])).await.unwrap();
    assert!(tag.header.starts_with(&format!("commit {}", repo.head())));
    for invalid in ["no-such-revision", "topic..HEAD", "0000000000000000000000000000000000000000"] {
        assert!(git::repo_commit_inspect(repo.s(), invalid.into()).await.is_err());
    }
}

#[tokio::test]
async fn repo_commit_inspect_lists_changed_files_with_line_counts() {
    let repo = TestRepo::new("inspect");
    repo.commit("keep.txt", "a\n", "initial");
    repo.write("keep.txt", "a\nb\n");
    repo.write("added.txt", "x\ny\n");
    repo.commit_all("touch two files");

    let inspect = git::repo_commit_inspect(repo.s(), "HEAD".into())
        .await
        .unwrap();
    assert!(
        inspect.header.contains("touch two files"),
        "{}",
        inspect.header
    );
    let mut paths: Vec<&str> = inspect.files.iter().map(|f| f.path.as_str()).collect();
    paths.sort();
    assert_eq!(paths, vec!["added.txt", "keep.txt"]);
    let added = inspect
        .files
        .iter()
        .find(|f| f.path == "added.txt")
        .unwrap();
    assert_eq!(added.additions, 2);
    assert_eq!(added.deletions, 0);
    assert_eq!(added.binary, false);
}

#[tokio::test]
async fn git_discard_files_restores_tracked_files_and_deletes_untracked_ones() {
    let repo = TestRepo::new("discard-files");
    repo.commit("tracked.txt", "original\n", "initial");
    repo.write("tracked.txt", "modified\n");
    repo.git(&["add", "--", "tracked.txt"]);
    repo.write("junk.txt", "junk\n");
    std::fs::create_dir_all(repo.path.join("junkdir")).unwrap();
    repo.write("junkdir/inner.txt", "junk\n");

    git::git_discard_files(
        repo.s(),
        vec!["tracked.txt".into(), "junk.txt".into(), "junkdir".into()],
        vec![false, true, true],
        None,
    )
    .await
    .unwrap();

    assert_eq!(repo.read("tracked.txt"), "original\n");
    assert!(!repo.exists("junk.txt"));
    assert!(!repo.exists("junkdir"));
    assert_eq!(repo.porcelain(), "");

    let err = git::git_discard_files(repo.s(), vec!["a".into()], vec![], None)
        .await
        .unwrap_err();
    assert!(err.contains("untracked"), "{err}");
}

#[tokio::test]
async fn git_discard_worktree_changes_keeps_the_staged_version() {
    let repo = TestRepo::new("discard-worktree");
    repo.commit("f.txt", "v1\n", "initial");
    repo.write("f.txt", "v2\n");
    repo.git(&["add", "--", "f.txt"]);
    repo.write("f.txt", "v3\n");

    git::git_discard_worktree_changes(repo.s(), vec!["f.txt".into()], vec![false], None)
        .await
        .unwrap();

    assert_eq!(repo.read("f.txt"), "v2\n");
    assert_eq!(repo.porcelain(), "M  f.txt");
}

#[tokio::test]
async fn open_repo_reports_branch_commits_branches_and_tags() {
    let repo = TestRepo::new("open-repo");
    repo.commit("a.txt", "1\n", "first");
    repo.commit("b.txt", "2\n", "second");
    repo.git(&["tag", "v1.0.0"]);
    repo.git(&["branch", "side"]);

    let info = json(&git::open_repo(repo.s(), None).await.unwrap());
    assert_eq!(info["branch"], "main");
    let commits = info["commits"].as_array().unwrap();
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0]["subject"], "second");
    assert_eq!(commits[0]["author"], "Test User");
    assert_eq!(commits[1]["tags"].as_array().unwrap().len(), 0);
    assert_eq!(commits[0]["tags"][0], "v1.0.0");
    assert!(commits[0]["date"].as_str().unwrap().contains('T'));
    assert_eq!(commits[0]["parents"][0], commits[1]["hash"]);

    let names: Vec<&str> = info["branches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"main"), "{names:?}");
    assert!(names.contains(&"side"), "{names:?}");

    assert_eq!(info["tags"][0]["name"], "v1.0.0");
    assert_eq!(info["tags"][0]["commit"], commits[0]["hash"]);
}

#[tokio::test]
async fn open_repo_shows_the_intended_branch_until_the_first_commit() {
    let repo = TestRepo::new("open-repo-empty");
    repo.git(&["symbolic-ref", "HEAD", "refs/heads/fixture/first"]);
    // A file named HEAD must not turn an invalid revision into a path argument.
    repo.write("HEAD", "fixture\n");

    let info = json(&git::open_repo(repo.s(), None).await.unwrap());
    assert_eq!(info["is_unborn"], true);
    assert_eq!(info["branch"], "fixture/first");
    for field in ["commits", "branches", "tags"] {
        assert_eq!(info[field], serde_json::json!([]));
    }
    assert_eq!(
        repo.git(&["symbolic-ref", "HEAD"]),
        "refs/heads/fixture/first"
    );
    assert!(!repo.exists(".git/refs/heads/fixture/first"));

    repo.git(&["add", "--", "HEAD"]);
    git::commit_changes(repo.s(), "first commit".into(), None)
        .await
        .unwrap();
    let opened = json(&git::open_repo(repo.s(), None).await.unwrap());
    assert_eq!(opened["branch"], "fixture/first");
    assert_eq!(opened["is_unborn"], false);
    assert_eq!(opened["branches"][0]["name"], "fixture/first");
    assert_eq!(opened["commits"][0]["hash"], repo.head());

    repo.git(&["checkout", "--detach"]);
    let detached = json(&git::open_repo(repo.s(), None).await.unwrap());
    assert_eq!(detached["branch"], "HEAD");
    assert_eq!(detached["is_unborn"], false);
    assert_eq!(detached["commits"][0]["hash"], repo.head());
}

#[tokio::test]
async fn open_repo_rejects_broken_head_targets() {
    for contents in [
        "broken\n".to_string(),
        "1".repeat(40) + "\n",
        "ref: refs/heads/missing\n".to_string(),
    ] {
        let repo = TestRepo::new("open-repo-broken");
        repo.write(".git/refs/heads/main", &contents);
        assert!(git::open_repo(repo.s(), None).await.is_err(), "{contents}");
    }

    let repo = TestRepo::new("open-repo-blob");
    repo.write("blob", "fixture contents\n");
    let hash = repo.git(&["hash-object", "-w", "blob"]);
    repo.write(".git/refs/heads/main", &format!("{hash}\n"));
    assert!(git::open_repo(repo.s(), None).await.is_err());
}

#[tokio::test]
async fn open_repo_tags_every_commit_a_tag_points_at() {
    // Tags and the log are read concurrently and stitched together afterwards,
    // so decoration must survive tags that are not on the tip.
    let repo = TestRepo::new("open-repo-tag-decoration");
    repo.commit("a.txt", "1\n", "first");
    repo.git(&["tag", "-a", "annotated", "-m", "note"]);
    repo.commit("b.txt", "2\n", "second");
    repo.git(&["tag", "light"]);
    repo.commit("c.txt", "3\n", "third");

    let info = json(&git::open_repo(repo.s(), None).await.unwrap());
    let commits = info["commits"].as_array().unwrap();
    assert_eq!(commits.len(), 3);
    assert_eq!(commits[0]["tags"].as_array().unwrap().len(), 0);
    assert_eq!(commits[1]["tags"][0], "light");
    // The annotated tag must be peeled to the commit it wraps.
    assert_eq!(commits[2]["tags"][0], "annotated");
}

#[tokio::test]
async fn open_repo_rejects_directories_that_are_not_repositories() {
    let dir = common::scratch_path("open-repo-invalid");
    std::fs::create_dir_all(&dir).unwrap();
    let err = common::expect_err(git::open_repo(dir.to_string_lossy().to_string(), None).await);
    assert!(err.contains("not a git repository"), "{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn history_and_inspector_read_their_respective_git_dates() {
    let repo = TestRepo::new("commit-dates");
    let author_date = "2026-10-07T11:15:00+02:00";
    let committer_date = "2026-10-08T14:00:00+02:00";
    repo.write("story.txt", "fixture\n");
    repo.git(&["add", "--", "story.txt"]);
    let output = std::process::Command::new("git")
        .current_dir(&repo.path)
        .env("GIT_AUTHOR_DATE", author_date)
        .env("GIT_COMMITTER_DATE", committer_date)
        .args(["commit", "-qm", "Different dates"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{:?}", output.stderr);
    let hash = repo.head();
    assert_eq!(
        repo.git(&["show", "-s", "--format=%aI%n%cI", &hash]),
        format!("{author_date}\n{committer_date}")
    );

    let opened = json(&git::open_repo(repo.s(), None).await.unwrap());
    assert_eq!(opened["commits"][0]["hash"], hash);
    assert_eq!(opened["commits"][0]["date"], committer_date);
    let details = git::repo_commit_inspect(repo.s(), hash.clone())
        .await
        .unwrap();
    assert!(details.header.starts_with(&format!("commit {hash}\n")));
    assert!(details
        .header
        .contains("\nAuthorDate: Wed Oct 7 11:15:00 2026 +0200\n"));
    assert!(details
        .header
        .contains("\nCommitDate: Thu Oct 8 14:00:00 2026 +0200\n"));
}

#[tokio::test]
async fn commit_text_reads_use_utf8_with_non_utf8_git_config() {
    for (format, width) in [("sha1", 40), ("sha256", 64)] {
        let path = common::scratch_path("commit-text");
        std::fs::create_dir_all(&path).unwrap();
        let option = format!("--object-format={format}");
        let (ok, out) = common::git_raw(&path, &["init", "-q", &option]);
        assert!(ok, "{out}");
        let repo = TestRepo::adopt(path);
        let file = "story.txt";
        let ascii = repo.commit(file, "first\n", "ASCII history");
        let make_commit = |encoding: &str, message: &[u8]| {
            repo.write(file, encoding);
            repo.git(&["add", "--", file]);
            repo.write_bytes(".git/fixture-message", message);
            repo.git(&[
                "-c",
                &format!("i18n.commitEncoding={encoding}"),
                "commit",
                "-q",
                "-F",
                ".git/fixture-message",
            ]);
            repo.head()
        };
        let utf8 = make_commit("UTF-8", "Café UTF-8\n\nCrème et déjà vu.\n".as_bytes());
        let latin1 = make_commit(
            "ISO-8859-1",
            b"Caf\xe9 Latin-1\n\nD\xe9j\xe0 l'\xe9t\xe9.\n",
        );
        std::fs::remove_file(repo.path.join(".git/fixture-message")).unwrap();
        assert!(repo
            .git(&["cat-file", "commit", &latin1])
            .contains("\nencoding ISO-8859-1\n"));
        repo.git(&["config", "i18n.logOutputEncoding", "ISO-8859-1"]);
        let raw = std::process::Command::new("git")
            .current_dir(&repo.path)
            .args(["log", "-2", "--format=%s"])
            .output()
            .unwrap();
        assert!(raw.status.success());
        assert_eq!(raw.stdout, b"Caf\xe9 Latin-1\nCaf\xe9 UTF-8\n");

        let refs = repo.git(&["show-ref", "--head"]);
        let read_files = || {
            [".git/config", ".git/index", ".git/HEAD", file]
                .map(|path| std::fs::read(repo.path.join(path)).unwrap())
        };
        let before = read_files();
        let expected = [
            (&latin1, "Café Latin-1", "Déjà l'été.\n"),
            (&utf8, "Café UTF-8", "Crème et déjà vu.\n"),
            (&ascii, "ASCII history", ""),
        ];
        let assert_row = |row: &serde_json::Value, (hash, subject, body): (&String, &str, &str)| {
            assert_eq!(hash.len(), width);
            assert_eq!(row["hash"], *hash);
            assert_eq!(row["subject"], subject, "{format} {hash}");
            assert_eq!(row["body"], body, "{format} {hash}");
        };

        let opened = json(&git::open_repo(repo.s(), None).await.unwrap());
        assert_eq!(opened["commits"].as_array().unwrap().len(), expected.len());
        for (index, entry @ (hash, subject, body)) in expected.into_iter().enumerate() {
            assert_row(&opened["commits"][index], entry);
            let page = git::repo_log_page(repo.s(), index, 1, None).await.unwrap();
            assert_eq!(page.len(), 1);
            assert_row(&json(&page[0]), entry);

            let details = json(
                &git::repo_commit_inspect(repo.s(), hash.clone())
                    .await
                    .unwrap(),
            );
            let header = details["header"].as_str().unwrap();
            assert!(header.starts_with(&format!("commit {hash}\n")));
            let message = header
                .lines()
                .filter_map(|line| line.strip_prefix("    "))
                .collect::<Vec<_>>()
                .join("\n");
            let expected_message = format!("{subject}\n\n{body}");
            assert_eq!(message.trim_end(), expected_message.trim_end());

            let hits =
                git::repo_search_commits(repo.s(), hash.to_uppercase(), 0, 10, None, None, None)
                    .await
                    .unwrap();
            assert_eq!(hits.len(), 1);
            assert_row(&json(&hits[0].commit), entry);
        }

        for (index, entry) in expected[..2].iter().copied().enumerate() {
            let filter = git::HistoryFilter {
                query: "Café".into(),
                ..Default::default()
            };
            let page = git::repo_history_page(repo.s(), filter, index, 1)
                .await
                .unwrap();
            assert_eq!(page.len(), 1);
            assert_row(&json(&page[0]), entry);
        }
        for query in ["CAFÉ", "déjà"] {
            let hits = git::repo_search_commits(repo.s(), query.into(), 0, 10, None, None, None)
                .await
                .unwrap();
            assert_eq!(hits.len(), 2);
            for (hit, entry) in hits.iter().zip(expected) {
                assert_row(&json(&hit.commit), entry);
            }
        }
        let ascii_hits =
            git::repo_search_commits(repo.s(), "ascii history".into(), 0, 10, None, None, None)
                .await
                .unwrap();
        assert_eq!(ascii_hits.len(), 1);
        assert_row(&json(&ascii_hits[0].commit), expected[2]);
        assert_eq!(repo.git(&["show-ref", "--head"]), refs);
        assert!(repo.git(&["status", "--porcelain"]).is_empty());
        assert_eq!(read_files(), before);
    }
}

#[tokio::test]
async fn repo_log_page_pages_through_history() {
    let repo = TestRepo::new("log-page");
    for n in 1..=6 {
        repo.commit(&format!("f{n}.txt"), "x\n", &format!("c{n}"));
    }

    let page = json(&git::repo_log_page(repo.s(), 2, 3, None).await.unwrap());
    let subjects: Vec<&str> = page
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["subject"].as_str().unwrap())
        .collect();
    assert_eq!(subjects, vec!["c4", "c3", "c2"]);
}

#[tokio::test]
async fn repo_read_and_write_file_roundtrip_through_the_worktree() {
    let repo = TestRepo::new("read-write");
    repo.commit("a.txt", "one\n", "initial");

    assert_eq!(
        git::repo_read_file(repo.s(), "a.txt".into()).await.unwrap(),
        "one\n"
    );
    git::repo_write_file(repo.s(), "a.txt".into(), "two\n".into(), None)
        .await
        .unwrap();
    assert_eq!(repo.read("a.txt"), "two\n");
    assert!(git::repo_read_file(repo.s(), "missing.txt".into())
        .await
        .is_err());
}

#[tokio::test]
async fn editor_and_review_writes_check_original_content_and_revision_before_saving() {
    let repo = TestRepo::new("checked-file-save");
    let before = format!("\u{feff}{}\r\nlast", "line\n".repeat(10_000));
    let head = repo.commit("file.txt", &before, "initial");
    let index = repo.git(&["write-tree"]);
    let branch = repo.git(&["branch", "--show-current"]);
    let expected = |text: &str| git::WriteFilePrecondition {
        content: text.into(),
        head: Some(head.clone()),
        branch: Some(branch.clone()),
    };
    for stale in [
        before.trim_end_matches("last").to_owned(),
        format!("{before}!"),
        before.replace("last", "LAST"),
    ] {
        let error = git::repo_write_file(
            repo.s(),
            "file.txt".into(),
            "edit".into(),
            Some(expected(&stale)),
        )
        .await
        .unwrap_err();
        assert!(error.contains("fileChangedMeanwhile"), "{error}");
        assert_eq!(repo.read("file.txt"), before);
    }
    repo.git(&["checkout", "-b", "also-at-head"]);
    let error = git::repo_write_file(
        repo.s(),
        "file.txt".into(),
        "edit".into(),
        Some(expected(&before)),
    )
    .await
    .unwrap_err();
    assert_eq!(error, "__BRANCH_CHANGED__");
    repo.git(&["checkout", &branch]);
    let wrong_head = git::WriteFilePrecondition {
        head: Some("0".repeat(40)),
        ..expected(&before)
    };
    assert_eq!(
        git::repo_write_file(repo.s(), "file.txt".into(), "edit".into(), Some(wrong_head))
            .await
            .unwrap_err(),
        "__HEAD_CHANGED__"
    );

    let save = |next: &'static str| {
        git::repo_write_file(
            repo.s(),
            "file.txt".into(),
            next.into(),
            Some(expected(&before)),
        )
    };
    let (first, second) = tokio::join!(save("first"), save("second"));
    assert_ne!(first.is_ok(), second.is_ok());
    assert_eq!(
        repo.read("file.txt"),
        if first.is_ok() { "first" } else { "second" }
    );
    assert_eq!(repo.git(&["write-tree"]), index);
    assert!(
        git::repo_write_file(repo.s(), "missing".into(), "new".into(), Some(expected("")))
            .await
            .is_err()
    );
    assert!(!repo.exists("missing"));
}

#[tokio::test]
async fn repo_file_access_rejects_path_traversal() {
    let repo = TestRepo::new("read-write-escape");
    repo.commit("a.txt", "one\n", "initial");

    assert!(git::repo_read_file(repo.s(), "../../../etc/hosts".into())
        .await
        .is_err());
    assert!(git::repo_read_file(repo.s(), "/etc/hosts".into())
        .await
        .is_err());

    let outside = repo.path.parent().unwrap().join("escaped.txt");
    let _ = std::fs::remove_file(&outside);
    assert!(
        git::repo_write_file(repo.s(), "../escaped.txt".into(), "x".into(), None)
            .await
            .is_err()
    );
    assert!(
        !outside.exists(),
        "traversal write must not escape the repo"
    );
}

#[tokio::test]
async fn repo_list_files_returns_tracked_paths_only() {
    let repo = TestRepo::new("list-files");
    repo.write("src/a.ts", "a\n");
    repo.write("src/b.ts", "b\n");
    repo.commit_all("initial");
    repo.write("untracked.ts", "c\n");

    let files = git::repo_list_files(repo.s()).await.unwrap();
    assert_eq!(files, vec!["src/a.ts".to_string(), "src/b.ts".to_string()]);
}

#[tokio::test]
async fn git_init_repo_creates_a_repository_in_a_new_folder() {
    let dir = common::scratch_path("init-repo");
    let created = git::git_init_repo(dir.to_string_lossy().to_string())
        .await
        .unwrap();
    assert!(std::path::Path::new(&created).join(".git").exists());
    assert!(git::git_init_repo("   ".into()).await.is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[tokio::test]
async fn initializing_a_whitespace_suffixed_path_leaves_its_neighbor_untouched() {
    for suffix in [" ", "\n"] {
        let neighbor = TestRepo::new("init-exact-neighbor");
        neighbor.commit("a.txt", "neighbor\n", "existing repository");
        let head = neighbor.head();
        let target = format!("{}{suffix}", neighbor.s());
        let created = git::git_init_repo(target.clone()).await.unwrap();
        assert_eq!(created, target);
        assert!(std::path::Path::new(&target).join(".git").is_dir());
        assert_eq!(neighbor.head(), head);
        assert_eq!(neighbor.git(&["status", "--porcelain=v1"]), "");
        std::fs::remove_dir_all(target).unwrap();
    }
}

fn gpg_signing_available() -> bool {
    let Ok(out) = std::process::Command::new("gpg")
        .args(["--list-secret-keys", "--with-colons"])
        .stdin(std::process::Stdio::null())
        .output()
    else {
        return false;
    };
    out.status.success()
        && String::from_utf8_lossy(&out.stdout)
            .lines()
            .any(|l| l.starts_with("sec:"))
}

fn gpg_default_key() -> Option<String> {
    let out = std::process::Command::new("gpg")
        .args(["--list-secret-keys", "--with-colons"])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        if line.starts_with("sec:") {
            for next in lines.by_ref() {
                if let Some(rest) = next.strip_prefix("fpr:") {
                    return rest
                        .split(':')
                        .find(|f| !f.is_empty())
                        .map(|f| f.to_string());
                }
                if next.starts_with("sec:") {
                    break;
                }
            }
        }
    }
    None
}

#[tokio::test]
async fn git_tag_commit_creates_lightweight_and_annotated_tags() {
    let repo = TestRepo::new("tag-kinds");
    let first = repo.commit("a.txt", "1\n", "c1");
    repo.commit("b.txt", "2\n", "c2");

    git::git_tag_commit(repo.s(), "light".into(), first.clone(), None, None, None)
        .await
        .unwrap();
    git::git_tag_commit(
        repo.s(),
        "annot".into(),
        "HEAD".into(),
        Some(true),
        Some("  release notes\nline two  ".into()),
        None,
    )
    .await
    .unwrap();

    assert_eq!(repo.git(&["cat-file", "-t", "light"]), "commit");
    assert_eq!(repo.git(&["cat-file", "-t", "annot"]), "tag");
    assert!(repo
        .git(&["tag", "-n99", "-l", "annot"])
        .contains("release notes"));

    let info = json(&git::open_repo(repo.s(), None).await.unwrap());
    let tags = info["tags"].as_array().unwrap();
    let annot = tags.iter().find(|t| t["name"] == "annot").unwrap();
    assert_eq!(annot["kind"], "annotated");
    assert_eq!(annot["message"], "release notes\nline two");
    assert_eq!(annot["tagger"], "Test User");
    assert_eq!(annot["commit"], repo.head());

    let light = tags.iter().find(|t| t["name"] == "light").unwrap();
    assert_eq!(light["kind"], "lightweight");
    assert_eq!(light["message"], serde_json::Value::Null);
    assert_eq!(light["commit"], first);
}

#[tokio::test]
async fn annotated_tags_require_a_message() {
    let repo = TestRepo::new("tag-msg-required");
    repo.commit("a.txt", "1\n", "c1");

    let err = git::git_tag_commit(
        repo.s(),
        "v1".into(),
        "HEAD".into(),
        Some(true),
        Some("   ".into()),
        None,
    )
    .await
    .unwrap_err();
    assert!(err.contains("Tag message"), "{err}");
    assert_eq!(repo.git(&["tag", "--list"]), "");
}

#[tokio::test]
async fn signed_tags_are_listed_as_signed() {
    if !gpg_signing_available() {
        eprintln!("skipping: no gpg secret key configured");
        return;
    }
    let Some(key) = gpg_default_key() else {
        eprintln!("skipping: no gpg fingerprint found");
        return;
    };
    let repo = TestRepo::new("tag-signed");
    repo.commit("a.txt", "1\n", "c1");
    repo.git(&["config", "user.signingkey", &key]);

    let created = git::git_tag_commit(
        repo.s(),
        "v1-signed".into(),
        "HEAD".into(),
        None,
        Some("signed release".into()),
        Some(true),
    )
    .await;
    if created.is_err() {
        eprintln!("skipping: gpg could not sign ({created:?})");
        return;
    }

    let info = json(&git::open_repo(repo.s(), None).await.unwrap());
    let tag = info["tags"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "v1-signed")
        .unwrap();
    assert_eq!(tag["kind"], "signed");
    assert_eq!(tag["message"], "signed release");
}

#[test]
fn parse_tag_refs_splits_kind_message_and_target() {
    let raw = concat!(
        "light\u{001f}commit\u{001f}aaa111\u{001f}\u{001f}\u{001e}\n",
        "annot\u{001f}tag\u{001f}bbb222\u{001f}Ada\u{001f}subject line\n\nbody text\n\u{001e}\n",
        "signed\u{001f}tag\u{001f}ccc333\u{001f}Ada\u{001f}sig subject\n",
        "-----BEGIN PGP SIGNATURE-----\nblob\n-----END PGP SIGNATURE-----\n\u{001e}\n",
    );
    let tags = git::parse_tag_refs(raw);
    assert_eq!(tags.len(), 3);
    assert_eq!(tags[0].name, "annot");
    assert_eq!(tags[0].kind, "annotated");
    assert_eq!(tags[0].commit, "bbb222");
    assert_eq!(
        tags[0].message.as_deref(),
        Some("subject line\n\nbody text")
    );
    assert_eq!(tags[0].tagger.as_deref(), Some("Ada"));
    assert_eq!(tags[1].name, "light");
    assert_eq!(tags[1].kind, "lightweight");
    assert_eq!(tags[1].message, None);
    assert_eq!(tags[2].name, "signed");
    assert_eq!(tags[2].kind, "signed");
    assert_eq!(tags[2].message.as_deref(), Some("sig subject"));
}

#[test]
fn parse_signature_status_maps_every_git_code() {
    let good =
        git::parse_signature_status("G\u{001f}Ada Lovelace <ada@example.com>\u{001f}ABC123\n");
    assert_eq!(good.state, "good");
    assert_eq!(good.code, "G");
    assert_eq!(
        good.signer.as_deref(),
        Some("Ada Lovelace <ada@example.com>")
    );
    assert_eq!(good.key.as_deref(), Some("ABC123"));

    assert_eq!(
        git::parse_signature_status("B\u{001f}\u{001f}").state,
        "invalid"
    );
    assert_eq!(
        git::parse_signature_status("E\u{001f}\u{001f}KEY").state,
        "unknown_key"
    );
    assert_eq!(
        git::parse_signature_status("U\u{001f}x\u{001f}").state,
        "untrusted"
    );
    assert_eq!(
        git::parse_signature_status("X\u{001f}x\u{001f}").state,
        "untrusted"
    );
    assert_eq!(
        git::parse_signature_status("Y\u{001f}x\u{001f}").state,
        "untrusted"
    );
    assert_eq!(
        git::parse_signature_status("R\u{001f}x\u{001f}").state,
        "untrusted"
    );

    let none = git::parse_signature_status("N\u{001f}\u{001f}");
    assert_eq!(none.state, "unsigned");
    assert_eq!(none.signer, None);
    assert_eq!(none.key, None);

    let empty = git::parse_signature_status("");
    assert_eq!(empty.state, "unsigned");
    assert_eq!(empty.code, "N");
}

#[tokio::test]
async fn commit_signature_status_reports_unsigned_commits() {
    let repo = TestRepo::new("sig-status");
    repo.commit("a.txt", "1\n", "c1");

    let sig = git::commit_signature_status(repo.s(), repo.head())
        .await
        .unwrap();
    assert_eq!(sig.state, "unsigned");
    assert_eq!(sig.code, "N");
    assert!(git::commit_signature_status(repo.s(), "  ".into())
        .await
        .is_err());
}

#[tokio::test]
async fn commit_signing_info_reads_repo_configuration() {
    let repo = TestRepo::new("signing-info");
    repo.commit("a.txt", "1\n", "c1");

    let off = git::commit_signing_info(repo.s()).await.unwrap();
    assert_eq!(off.commit_sign, false);
    assert_eq!(off.tag_sign, false);
    assert_eq!(off.local.commit_sign, Some(false));
    if off.global.format.is_none() {
        assert_eq!(off.format, "openpgp");
        assert_eq!(off.program, "gpg");
    }

    repo.git(&["config", "commit.gpgsign", "true"]);
    repo.git(&["config", "tag.gpgsign", "true"]);
    repo.git(&["config", "gpg.format", "ssh"]);
    repo.git(&["config", "user.signingkey", "~/.ssh/id_ed25519.pub"]);

    let on = git::commit_signing_info(repo.s()).await.unwrap();
    assert_eq!(on.commit_sign, true);
    assert_eq!(on.tag_sign, true);
    assert_eq!(on.format, "ssh");
    assert_eq!(on.signing_key.as_deref(), Some("~/.ssh/id_ed25519.pub"));
    assert_eq!(on.program, "ssh-keygen");
    assert_eq!(on.local.commit_sign, Some(true));
    assert_eq!(on.local.format.as_deref(), Some("ssh"));

    repo.git(&["config", "gpg.ssh.program", "/opt/custom/ssh-keygen"]);
    let custom = git::commit_signing_info(repo.s()).await.unwrap();
    assert_eq!(custom.program, "/opt/custom/ssh-keygen");
    assert_eq!(custom.tool_available, false);
}

#[tokio::test]
async fn set_commit_signing_writes_repo_local_config() {
    let repo = TestRepo::new("signing-set");
    repo.commit("a.txt", "1\n", "c1");

    let after = git::set_commit_signing(
        repo.s(),
        Some(true),
        None,
        Some("ssh".into()),
        Some("  key-abc  ".into()),
    )
    .await
    .unwrap();
    assert_eq!(after.commit_sign, true);
    assert_eq!(after.format, "ssh");
    assert_eq!(after.signing_key.as_deref(), Some("key-abc"));
    assert_eq!(repo.git(&["config", "--local", "commit.gpgsign"]), "true");
    assert_eq!(
        repo.git(&["config", "--local", "user.signingkey"]),
        "key-abc"
    );

    let cleared = git::set_commit_signing(repo.s(), Some(false), None, None, Some("  ".into()))
        .await
        .unwrap();
    assert_eq!(cleared.commit_sign, false);
    assert_eq!(cleared.signing_key, None);
    assert_eq!(
        repo.try_git(&["config", "--local", "user.signingkey"]).0,
        false
    );
}

#[tokio::test]
async fn commit_changes_can_force_signing_off_without_changing_the_default() {
    let repo = TestRepo::new("commit-nosign");
    repo.commit("a.txt", "1\n", "c1");
    repo.git(&["config", "commit.gpgsign", "true"]);
    repo.git(&["config", "user.signingkey", "does-not-exist"]);

    repo.write("b.txt", "2\n");
    repo.git(&["add", "-A"]);
    git::commit_changes(repo.s(), "unsigned please".into(), Some(false))
        .await
        .unwrap();
    assert_eq!(repo.subjects()[0], "unsigned please");
    assert_eq!(
        git::commit_signature_status(repo.s(), repo.head())
            .await
            .unwrap()
            .state,
        "unsigned"
    );
}

fn ssh_signing_key(repo: &TestRepo) -> Option<String> {
    let key = repo.path.join("signing-key");
    let status = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-C", "l8git-test", "-f"])
        .arg(&key)
        .stdin(std::process::Stdio::null())
        .status()
        .ok()?;
    if !status.success() {
        return None;
    }
    let pub_key = format!("{}.pub", key.to_string_lossy());
    let allowed = repo.path.join("allowed-signers");
    let material = std::fs::read_to_string(&pub_key).ok()?;
    std::fs::write(&allowed, format!("test@example.com {material}")).ok()?;
    repo.git(&["config", "gpg.format", "ssh"]);
    repo.git(&["config", "user.signingkey", &pub_key]);
    repo.git(&[
        "config",
        "gpg.ssh.allowedSignersFile",
        &allowed.to_string_lossy(),
    ]);
    Some(pub_key)
}

#[tokio::test]
async fn ssh_signed_tags_and_commits_are_reported_as_signed() {
    let repo = TestRepo::new("ssh-signing");
    repo.commit("a.txt", "1\n", "c1");
    let Some(pub_key) = ssh_signing_key(&repo) else {
        eprintln!("skipping: ssh-keygen unavailable");
        return;
    };

    let signing = git::commit_signing_info(repo.s()).await.unwrap();
    assert_eq!(signing.format, "ssh");
    assert_eq!(signing.program, "ssh-keygen");
    assert_eq!(signing.tool_available, true);
    assert_eq!(signing.signing_key.as_deref(), Some(pub_key.as_str()));

    let tagged = git::git_tag_commit(
        repo.s(),
        "v1-ssh".into(),
        "HEAD".into(),
        None,
        Some("ssh signed tag".into()),
        Some(true),
    )
    .await;
    if tagged.is_err() {
        eprintln!("skipping: ssh signing unsupported by this git ({tagged:?})");
        return;
    }

    let info = json(&git::open_repo(repo.s(), None).await.unwrap());
    let tag = info["tags"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "v1-ssh")
        .unwrap();
    assert_eq!(tag["kind"], "signed");
    assert_eq!(tag["message"], "ssh signed tag");

    repo.write("b.txt", "2\n");
    repo.git(&["add", "-A"]);
    git::commit_changes(repo.s(), "ssh signed commit".into(), Some(true))
        .await
        .unwrap();

    let sig = git::commit_signature_status(repo.s(), repo.head())
        .await
        .unwrap();
    assert_eq!(sig.state, "good");
    assert_eq!(sig.code, "G");
    assert_eq!(sig.signer.as_deref(), Some("test@example.com"));
}

#[tokio::test]
async fn range_commits_reports_commits_and_aggregated_diffstat() {
    let repo = TestRepo::new("range-commits");
    repo.commit("base.txt", "base\n", "root");
    repo.git(&["checkout", "-q", "-b", "feature"]);
    repo.commit("a.txt", "a1\na2\n", "add a");
    repo.commit("b.txt", "b1\n", "add b");
    repo.git(&["checkout", "-q", "main"]);
    repo.commit("main-only.txt", "m\n", "main moves on");

    let range = json(
        &git::repo_range_commits(repo.s(), Some("main".into()), "feature".into(), Some(10))
            .await
            .unwrap(),
    );

    let subjects: Vec<String> = range["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["subject"].as_str().unwrap_or("").to_string())
        .collect();
    assert_eq!(subjects, vec!["add b", "add a"]);
    assert_eq!(range["total_commits"], 2);
    assert_eq!(range["truncated"], false);

    let paths: Vec<String> = range["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap_or("").to_string())
        .collect();
    assert!(paths.contains(&"a.txt".to_string()), "{paths:?}");
    assert!(paths.contains(&"b.txt".to_string()), "{paths:?}");
    assert!(!paths.contains(&"main-only.txt".to_string()), "{paths:?}");
    assert_eq!(range["additions"], 3);
    assert_eq!(range["deletions"], 0);
}

#[tokio::test]
async fn range_commits_honours_the_limit_and_works_without_a_base() {
    let repo = TestRepo::new("range-limit");
    repo.commit("a.txt", "1\n", "c1");
    repo.commit("a.txt", "1\n2\n", "c2");
    repo.commit("a.txt", "1\n2\n3\n", "c3");

    let range = json(
        &git::repo_range_commits(repo.s(), None, "HEAD".into(), Some(2))
            .await
            .unwrap(),
    );
    assert_eq!(range["commits"].as_array().unwrap().len(), 2);
    assert_eq!(range["total_commits"], 3);
    assert_eq!(range["truncated"], true);
    assert_eq!(range["files"][0]["path"], "a.txt");

    assert!(git::repo_range_commits(repo.s(), None, "nope".into(), None)
        .await
        .is_err());
}

#[tokio::test]
async fn range_commits_rejects_a_base_that_does_not_exist() {
    let repo = TestRepo::new("range-missing-base");
    repo.commit("a.txt", "1\n", "c1");
    repo.commit("a.txt", "1\n2\n", "c2");

    assert!(
        git::repo_range_commits(repo.s(), Some("ghost".into()), "HEAD".into(), None)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn dashboard_stats_preserve_author_fields_and_sum_text_changes_across_commits() {
    let repo = TestRepo::new("dashboard-author-fields");
    repo.git(&["config", "user.name", "Alice\x1fReviewer"]);
    repo.write("one", "a\nb\n");
    repo.write("two", "c\nd\n");
    repo.write_bytes("binary", b"x\0y");
    repo.commit_all("first");
    repo.git(&["config", "user.name", "Other"]);
    repo.commit("one", "a\n", "second");
    let summary = json(&git::repo_contributor_summary(repo.s(), 30).await.unwrap());
    assert_eq!(summary["total"], 2);
    let leaders = summary["leaders"].as_array().unwrap();
    assert_eq!(leaders[0]["name"], "Alice\x1fReviewer");
    assert_eq!(leaders[0]["email"], "test@example.com");
    assert_eq!(leaders[0]["insertions"], 4);
    assert_eq!(leaders[1]["deletions"], 1);
    let days = git::repo_activity_buckets(repo.s(), 30, "day".into(), None).await.unwrap();
    assert_eq!(days.iter().map(|d| d.commits).sum::<u32>(), 2);
    assert_eq!(days.iter().map(|d| d.insertions).sum::<u32>(), 4);
    assert_eq!(days.iter().map(|d| d.deletions).sum::<u32>(), 1);
}

#[tokio::test]
async fn language_stats_handle_quoted_names_and_nested_build_files() {
    let repo = TestRepo::new("languages-file-names");
    repo.write("généré/例子.TS", "12345");
    repo.write("infra/Makefile", "make");
    repo.write("infra/Dockerfile", "FROM");
    repo.write("project/CMakeLists.txt", "cmake");
    repo.write("ts", "extensionless placeholder");
    #[cfg(unix)]
    repo.write("dir/a\tb\nc.py", "py");
    repo.commit_all("languages");
    // Git ordinarily quotes the non-ASCII and control characters in these paths.
    repo.git(&["config", "core.quotePath", "true"]);
    let stats = git::repo_language_stats(repo.s()).await.unwrap();
    let bytes = |name: &str| stats.iter().find(|s| s.language == name).unwrap().bytes;
    assert_eq!(bytes("TypeScript"), 5);
    assert_eq!(bytes("Dockerfile"), 4);
    assert_eq!(bytes("Makefile"), 4);
    assert_eq!(bytes("CMake"), 5);
    #[cfg(unix)]
    assert_eq!(bytes("Python"), 2);
    assert_eq!(stats[0].language, "CMake");
    assert!((stats.iter().map(|s| s.percent).sum::<f64>() - 100.0).abs() < 1e-8);

    let again = git::repo_language_stats(repo.s()).await.unwrap();
    assert_eq!(json(&again), json(&stats));
    repo.write("more.RS", "fn main() {}");
    repo.commit_all("rust");
    let moved = git::repo_language_stats(repo.s()).await.unwrap();
    assert_eq!((moved[0].language, moved[0].bytes), ("Rust", 12));
}

#[tokio::test]
async fn language_stats_report_a_repository_without_commits() {
    let repo = TestRepo::new("languages-unborn");
    assert!(git::repo_language_stats(repo.s()).await.is_err());
}

#[tokio::test]
async fn activity_buckets_are_cached_until_head_moves() {
    let repo = TestRepo::new("agg-cache");
    repo.commit("a.txt", "1\n", "c1");

    let first = json(
        &git::repo_activity_buckets(repo.s(), 30, "day".into(), None)
            .await
            .unwrap(),
    );
    assert_eq!(first.as_array().unwrap().len(), 1);
    assert_eq!(first[0]["commits"], 1);

    let cached = json(
        &git::repo_activity_buckets(repo.s(), 30, "day".into(), None)
            .await
            .unwrap(),
    );
    assert_eq!(cached, first);

    repo.commit("a.txt", "1\n2\n", "c2");
    let fresh = json(
        &git::repo_activity_buckets(repo.s(), 30, "day".into(), None)
            .await
            .unwrap(),
    );
    assert_eq!(fresh[0]["commits"], 2);

    let contributors = json(
        &git::repo_contributor_stats(repo.s(), 30, None, None)
            .await
            .unwrap(),
    );
    assert_eq!(contributors[0]["commits"], 2);
    let contributors_cached = json(
        &git::repo_contributor_stats(repo.s(), 30, Some(1), None)
            .await
            .unwrap(),
    );
    assert_eq!(contributors_cached.as_array().unwrap().len(), 1);
    assert_eq!(contributors_cached[0]["commits"], 2);
    let summary = json(&git::repo_contributor_summary(repo.s(), 30).await.unwrap());
    assert_eq!(summary["total"], 1);
    assert_eq!(summary["leaders"], contributors);
    assert_eq!(summary["other_commits"], 0);
}

#[tokio::test]
async fn status_leaves_a_stat_dirty_index_alone_and_counts_only_real_changes() {
    let repo = TestRepo::new("status-index");
    repo.write("same.txt", "same\n");
    repo.write("dir/odd [1] !.txt", "one\n");
    repo.write("dir/odd 1 x.txt", "one\n");
    repo.commit_all("base");
    repo.write("dir/odd [1] !.txt", "one\ntwo\nthree\n");
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
    std::fs::File::options()
        .write(true)
        .open(repo.path.join("same.txt"))
        .unwrap()
        .set_modified(later)
        .unwrap();
    let index = repo.path.join(".git/index");
    let before = (std::fs::read(&index).unwrap(), std::fs::metadata(&index).unwrap().modified().unwrap());
    for path in [repo.s(), repo.path.join("dir").to_string_lossy().into_owned()] {
        let status = json(&git::repo_full_status(path).await.unwrap());
        let entries = status["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["path"], "dir/odd [1] !.txt");
        assert_eq!(entries[0]["additions_unstaged"], 2);
    }
    let after = (std::fs::read(&index).unwrap(), std::fs::metadata(&index).unwrap().modified().unwrap());
    assert!(before == after, "status must not rewrite the index");
}
