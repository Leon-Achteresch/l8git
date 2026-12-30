# Commits and staging

[← Documentation index](README.md)

The **Commit** panel is the daily loop: see what changed, pick exactly what belongs in the next commit, write a message, commit.

## The change list

Changes are split into **Staged** and **Unstaged** sections, with untracked files listed as new. Conflicted files get their own **Conflicts** section with a **Resolve conflicts** button. The filter icon or `Mod+Alt+F` opens the file filter: enter part of a path or a suffix such as `*.ts` or `*.tar.gz`. A rename matches both its old and new paths in the section where it happened. Embedded Git repositories have their own marker.

Per file you can:

- stage or unstage it with its checkbox, `Space` or `Enter`
- discard its changes (with a confirmation — this cannot be undone)
- discard several selected files at once, or all staged changes
- show Git blame
- view the diff
- edit the file directly

To ignore a new file, open its context menu and choose **Add to .gitignore**. The rule applies to that path, including literal characters such as `[` in its name. The same action on a folder covers its contents. Git continues tracking files already in the index.

Shift-click selects a range in the visible file order, including tree view. Filtered files and collapsed folders stay outside the range. Filtering or collapsing also removes hidden files from the active selection. Stage and unstage act on the clicked section, so the staged row of a partially staged file unstages it. **Stage all** and **Unstage all** follow the current filename filter. The **⋯** menu above the list reloads the changes, switches to the tree view and discards everything staged. The [keyboard shortcuts](shortcuts.md#context-keys-that-are-not-rebindable) cover the whole list.

Before discarding, the preview lists every affected file, its line totals and the content to discard. You can exclude individual files. Discarding an **Unstaged** row keeps its staged changes; discarding a **Staged** row removes both staged and working tree changes for that file. Mixed selections retain each file's own scope. Untracked files are deleted, with a specific warning and a **Create a stash instead** action. Enable **Include untracked files** when backing those files up.

The preview captures file snapshots and checks them again before mutation, including binary files and index changes. If files changed, refresh the preview and review them again. Failed operations stay open with recovery guidance; if part of a mixed selection succeeded, refreshing shows only the remaining changes. Selected-line actions carry the displayed file snapshot through to the action, including when a discard confirmation stays open during a background refresh.

## Hunk and line staging

The **⋯** menu next to the file name switches between two view modes:

- **Staging** — stage hunks and single lines.
- **Edit** opens the working file alongside its version in HEAD. A rename uses the original path for the comparison. Save with **Ctrl+S** on Windows and Linux or **⌘S** on macOS. If a read fails, **Retry** opens the file again. If another program edits the file before you save, **Compare with disk** displays its version alongside your current input. Review the differences and save when ready.

For a new text file, the staging preview shows up to 2,000 lines or 256 KiB and labels a shortened preview. Staging the file includes its complete contents. In the discard confirmation, expand **Preview affected changes** and use the page arrows to read the complete text.

In staging mode:

- Point at a hunk or move the focus into it to get **Stage hunk** / **Unstage hunk** and **Discard hunk** in its header.
- Click or drag across line numbers to select individual lines. The selection can then be staged, unstaged or discarded — "Stage 12 lines", "Discard 3 lines". Discarding lines is permanent and asks for confirmation.
- `S` stages or unstages the current selection, hunk or file.
- `[` and `]` jump to the previous/next hunk.
- `Escape` clears the line selection.

Partial selections retain the unselected lines, including when unstaging additions to a newly staged file or restoring selected lines from a staged deletion. Text patches preserve CRLF content and missing final newlines. Selecting text changes does not select an unrelated executable-mode change.

Selected hunks for one file are checked and applied together. If the file, index or restore source changed since the preview, the selection stops and the diff refreshes. An invalid later hunk leaves the whole batch unapplied. Oversized or unsupported text selections offer guidance to refresh, select fewer lines or use the file actions.

Commit diffs and the edit mode can be shown **inline** or **side by side** (same menu), with word-level highlighting inside changed lines. The menu also hides whitespace changes, marks moved code and shows more context. Options that are on appear as chips above the diff; the × switches them off. New, deleted, renamed and binary files and changed file modes are described in one line instead of raw Git headers. Images and other media get a dedicated viewer with before/after, swipe and onion-skin comparison, fit and 1:1 zoom, and dimension/size readouts. Files tracked by Git LFS show an LFS badge; if only the pointer is available locally the viewer says so and you can run `git lfs pull` from the Tools panel.

## Writing the commit

The message is one field: the first line is the **subject**, `Enter` or **Add description** opens the optional **description** below it. Everything else is in **Commit options**, the **⋯** next to the commit button. What is active for the next commit shows as a chip above the message: the chosen type, an amendment, signing.

- **Conventional commit type** adds `feat:`, `fix:` and friends to the subject. Changing the type preserves the description, scope and breaking-change marker. You can edit the scope next to the chip, toggle `!`, or remove the prefix.
- **Description template** adds an editable description for change/reason/validation, before/after behavior, or a breaking change and migration. It appends to existing text. Replace the TODO hints with your explanation.
- **Message help** offers suggestions about long or vague subjects, unfinished templates, line wrapping, whitespace and breaking-change explanations. These are advisory; they do not block a commit.
- Message help also adds `Refs`, `Closes` and `BREAKING CHANGE` trailers without replacing the description.
- Draft messages are saved locally per repository and survive switching repositories or reopening the app. Canceling or finishing an amendment restores the separate draft you were writing before it.
- `Ctrl+Enter` commits on Windows/Linux; `⌘+Enter` commits on macOS. Both work everywhere in the panel. Pasting a multiline message into the subject keeps its description intact.
- A default message template can be configured under **Settings → Commits**.
- If commit signing is configured, a chip shows the format (GPG or SSH) and its tooltip the key. If the signing program is missing, the chip warns you before the commit fails.
- **Commit and push** pushes the branch right after the commit.
- **Stash changes** puts the current changes aside without committing.
- **Amend** edits the current `HEAD` commit, even if another branch has a newer commit in the history graph. It supports message-only changes and refuses an unchanged amendment. The chip shows its target hash; a possibly published commit asks for confirmation.
- **Undo last commit** performs a soft reset of `HEAD~1`, keeping the changes staged. It asks for confirmation and reminds you that this is awkward if the commit was already pushed.

The commit button names the target branch and the number of staged files, so you always see where the commit lands. If there are changes but nothing is staged, it becomes **Stage all and commit**.

Before committing, the panel checks the current Git status again. Empty staging areas and unresolved conflicts have a specific explanation. Amend and undo also check that `HEAD` is still the commit you reviewed; if it changed, the operation stops and asks you to review it again. Errors keep your draft available for correction.

## AI commit messages

The sparkle button in the message field generates a commit message from the staged diff. It appears once a provider is set up; before that, start with **Generate commit message with AI** in **Commit options**.

- Providers: OpenAI, Anthropic, Google, OpenRouter, Ollama (local, no key) or any OpenAI-compatible endpoint.
- First use opens a small setup dialog: pick a provider, paste a key, optionally name a model — then the message is generated right away. Keys go into the OS keychain.
- The output language can be set globally and overridden **per repository** in **Commit options**.
- After generating you can **regenerate**, or **refine with a hint** ("mention the migration", "keep it shorter").
- Canceling generation restores your previous message. Its backup is persisted while AI streams, so reopening the app after an interrupted generation restores the manual draft rather than incomplete output.
- If the staged diff changes while generation is running, the generated result is rejected and your previous draft returns. Review the staging area and generate again. An empty model response also keeps the previous draft.
- The prompt template is editable under **Settings → AI**.

## Splitting changes into several commits

**Split changes** in **Commit options** takes everything pending and proposes a set of logical commits.

- The changes are broken into units (hunks, whole files, new files); the AI groups them and drafts a commit message per group.
- You can edit everything before applying: rename groups, move selected units between groups, add or delete groups, rewrite messages. Each group's message has the same conventional type picker, editable structures and optional message help as the main composer. Every unit must belong to exactly one group, and every non-empty group needs a message.
- Applying stages and commits group by group with a progress indicator. **Stop after this commit** cancels between two commits — commits that were already created stay, the rest remains unstaged in the working tree.
- Preparing a proposal flattens the staging area so all pending changes can be grouped; the dialog reports when it did so. Your working files are not modified.
- Before each group, the remaining text hunks are compared with the reviewed proposal. Changed content, context or hunk counts stop the split before that group starts staging. Identical edits at different positions retain their assigned groups, even when earlier commits shift line numbers.
- If you staged other changes after planning, the split stops and preserves that staged selection. Review the current staging area before preparing a new plan.
- Each group checks the reviewed branch, commit, complete index and the raw contents of every planned file, including whole files assigned to later groups. It prepares the entire group in a separate index before replacing the real index and running a normal Git commit. Other l8git operations in the same backend cannot stage or change branches between those steps.
- Git hooks, clean filters and signing still run normally. If the commit fails, the group's staged changes stay available for review. Existing commits remain. **Generate a new proposal** reads the current changes again, so it does not reuse units from an earlier, partly completed split; preparing that new proposal flattens staging again.

This is especially useful after an agent session produced a large pile of changes — see the [Agents user guide](planning/agents-cli-integration/USER-GUIDE.md).

## Comparing and reviewing history

Select exactly two history commits and choose **Compare**, or open **Compare commits** from the command palette. Enter branches, tags or commit IDs as **Base** and **Head**, then apply the comparison. **Direct** compares their snapshots. **Common ancestor** compares the shared base with Head, showing the work added on that side.

The summary records resolved commit hashes and pins file diffs to those hashes. Inspect renames, metadata, binaries and media; filter by path or status, mark reviewed files and hide them to focus on remaining work. Review marks apply to the current comparison and reset when it changes. Oversized lists and patches show a truncation notice.

**Export review** downloads a local Markdown report with full commit hashes, comparison mode, every listed file, change totals and review marks. Hidden reviewed files are included. A checkmark records your review state; it does not certify correctness. The report identifies truncated file lists.

History search applies message, author, date and path filters together. Message search includes commit bodies. Advanced filters validate the date range before applying it, and date shortcuts fill the range. Named saved searches retain filters per repository, including selected branch scope. Failed pagination preserves loaded commits and offers a retry.

Open a commit to see its subject, description, author, date, hash (click to copy), branches and tags, and its changed files. The **⋯** menu next to the subject explains the commit with AI and shows its metadata, your local Git note and, on GitHub, the decision trail. For commits with six or more files, the search field accepts part of a path or a suffix such as `*.tar.gz`. Renamed files match both their original and current paths. Use the arrow keys to change the displayed file while typing, Enter to open the first match, or Escape to clear the filter. With a file row focused, Home and End select the first and last match, and Page Up and Page Down move by one screen.

### Repo time travel

Open **Repo time travel** from the toolbar, **Tools** or the command palette. The slider moves through the commits of the current branch, and the file tree grows and shrinks to the exact state of each commit. Color the files by hotspots (how often they changed so far) or by their last author. **Open commit** shows the commit in the usual commit view.

| Key | Action |
|-----|--------|
| `Space` | Play or pause |
| `R` | Play backward or pause |
| `←` / `→` | Previous or next commit; with `Shift` ten commits |
| `Home` / `End` | First or latest commit |
| `+` / `-` | Change the speed |

- The ride follows the main line (first parent). A merge counts as one step and shows the author of the merge commit.
- A rename appears as one deleted and one added file.
- At most the latest 10,000 commits or 400,000 file changes are loaded. Repositories with more than 400,000 files are refused.
- **Save video** records the whole ride in real time, 8 to 30 seconds at 1280×720. The file stays on your device. The format is MP4 where the web view supports it, otherwise WebM. If the web view cannot record, usually on Linux, the button is disabled and the view says so.

## Explaining a diff

**Explain diff** in the **⋯** menu next to the file name sends the current diff to the configured AI provider and returns a readable summary. The same action exists for a single commit and for a whole branch against its base (see [Branches and stacks](branches-and-stacks.md)). Explanations can be copied out.

## Conflicts

Conflicted files cannot be shown as a normal diff; the panel offers **Open conflict editor** instead.

During a rebase, both editor layouts label the left side **Rebased state (HEAD)** and the right side **Commit being replayed**, including the commit ID and subject when available. The note identifies the target base and explains that HEAD can already contain earlier replayed commits. The single-conflict and resolve-all buttons use the same roles: `1` takes the rebased state (Git stage 2), `2` takes the replayed commit (stage 3), and `3` keeps both. Outside a rebase, the usual Ours/Theirs labels remain.

The conflict editor is a three-way view of base, ours and theirs. You edit the merged result directly and mark the file resolved, which stages it. An **AI suggestion** can propose a resolution — it is always a proposal you review, never applied automatically.

Merge, rebase and cherry-pick states are visible as banners with continue / skip / abort actions and the list of conflicted paths.

## Related

- [Branches and stacks](branches-and-stacks.md) — rebase, fixup and amend into older commits
- [Safety net](safety.md) — undoing commits, resets and merges
- [Keyboard shortcuts](shortcuts.md)
