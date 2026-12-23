mod common;
use common::TestRepo;
use l8git_lib::diff_preview::{repo_diff_preview, DiffPreviewRequest};

fn request(kind: &str, file: &str) -> DiffPreviewRequest {
    DiffPreviewRequest {
        kind: kind.into(), file: file.into(), previous_file: None,
        base: None, head: None, ignore_whitespace: false, color_moved: false, context: 3,
    }
}

#[tokio::test]
async fn whitespace_filter_is_read_only_and_empty_means_no_visible_change() {
    let repo = TestRepo::new("diff-preview-whitespace");
    repo.commit("file.txt", "const value = 1;\n", "base");
    repo.write("file.txt", "const  value = 1;\n");
    let before = repo.git(&["status", "--porcelain"]);
    let plain = repo_diff_preview(repo.s(), request("unstaged", "file.txt")).await.unwrap();
    assert!(plain.patch.contains("+const  value"));
    let mut filtered = request("unstaged", "file.txt");
    filtered.ignore_whitespace = true;
    assert!(repo_diff_preview(repo.s(), filtered).await.unwrap().patch.is_empty());
    assert_eq!(repo.git(&["status", "--porcelain"]), before);
    assert!(repo.git(&["diff", "--cached"]).is_empty());
}

#[tokio::test]
async fn staged_rename_preview_uses_the_selected_pair_and_keeps_unstaged_content_separate() {
    let repo = TestRepo::new("diff-preview-renamed");
    repo.commit("old name.md", "unchanged text\n", "base");
    repo.git(&["mv", "old name.md", "new[name].txt"]);
    repo.write("new[name].txt", "later edit\n");
    let mut staged = request("staged", "new[name].txt");
    staged.previous_file = Some("old name.md".into());
    let staged = repo_diff_preview(repo.s(), staged).await.unwrap();
    assert!(staged.patch.contains("rename from old name.md"));
    assert!(staged.patch.contains("rename to new[name].txt"));
    assert!(!staged.patch.contains("later edit"));
    let unstaged = repo_diff_preview(repo.s(), request("unstaged", "new[name].txt")).await.unwrap();
    assert!(unstaged.patch.contains("+later edit"));
    assert!(!unstaged.patch.contains("rename from"));
}

#[tokio::test]
async fn expanded_context_keeps_literal_paths_and_pinned_refs() {
    let repo = TestRepo::new("diff-preview-context");
    let lines: Vec<String> = (0..30).map(|index| format!("line {index}")).collect();
    let base = repo.commit("[literal].txt", &lines.join("\n"), "base");
    let mut changed = lines.clone();
    changed[15] = "changed line".into();
    let head = repo.commit("[literal].txt", &changed.join("\n"), "change");
    repo.write("l.txt", "should not appear in literal diff\n");
    let mut small = request("compare", "[literal].txt");
    small.base = Some(base.clone()); small.head = Some(head.clone()); small.context = 0;
    let small = repo_diff_preview(repo.s(), small).await.unwrap();
    let mut large = request("compare", "[literal].txt");
    large.base = Some(base.clone()); large.head = Some(head.clone()); large.context = 20;
    let large = repo_diff_preview(repo.s(), large).await.unwrap();
    assert!(large.patch.lines().count() > small.patch.lines().count());
    assert!(large.patch.contains(" line 0"));
    assert!(!large.patch.contains("should not appear"));
    assert_eq!(large.base_sha.as_deref(), Some(base.as_str()));
    repo.git(&["tag", "-a", "-m", "release", "v1", &base]);
    let mut tagged = request("merge-base", "[literal].txt");
    tagged.base = Some(repo.git(&["rev-parse", "v1"])); tagged.head = Some(head.clone()); tagged.context = 20;
    let tagged = repo_diff_preview(repo.s(), tagged).await.unwrap();
    assert_eq!((tagged.patch, tagged.base_sha, tagged.head_sha), (large.patch.clone(), Some(base.clone()), Some(head.clone())));
    let mut missing = request("compare", "[literal].txt");
    missing.base = Some("1".repeat(40)); missing.head = Some(head.clone());
    assert!(repo_diff_preview(repo.s(), missing).await.is_err());
    assert_eq!(large.head_sha.as_deref(), Some(head.as_str()));
}

#[tokio::test]
async fn moved_blocks_have_metadata_without_ansi_in_the_patch() {
    let repo = TestRepo::new("diff-preview-moved");
    let block = "function moved_function_with_enough_characters() {\n  return first_value + second_value + third_value;\n}\n";
    let separator = "alpha stable context\nbeta stable context\ngamma stable context\ndelta stable context\nepsilon stable context\n";
    let base = repo.commit("code.ts", &format!("{block}{separator}"), "base");
    let head = repo.commit("code.ts", &format!("{separator}{block}"), "move");
    let mut options = request("compare", "code.ts");
    options.base = Some(base); options.head = Some(head); options.color_moved = true;
    let result = repo_diff_preview(repo.s(), options).await.unwrap();
    assert!(!result.patch.contains('\u{1b}'));
    assert!(!result.moved_lines.is_empty());
    assert!(result.moved_lines.iter().all(|index| result.patch.lines().nth(*index).is_some_and(|line| line.starts_with('+') || line.starts_with('-'))));
}

#[tokio::test]
async fn invalid_display_requests_are_rejected() {
    let repo = TestRepo::new("diff-preview-invalid");
    repo.commit("a.txt", "content\n", "base");
    let mut invalid = request("unstaged", "../a.txt");
    assert!(repo_diff_preview(repo.s(), invalid).await.is_err());
    invalid = request("unstaged", "a.txt"); invalid.context = 501;
    assert!(repo_diff_preview(repo.s(), invalid).await.is_err());
    invalid = request("compare", "a.txt"); invalid.base = Some("--help".into()); invalid.head = Some("HEAD".into());
    assert!(repo_diff_preview(repo.s(), invalid).await.is_err());
}
