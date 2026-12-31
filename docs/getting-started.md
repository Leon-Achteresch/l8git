# Getting started

[← Documentation index](README.md)

## Install

Download the build for your platform from the [releases page](https://github.com/Leon-Achteresch/l8git/releases):

| Platform | Artifact |
|----------|----------|
| macOS | `.dmg` |
| Windows | `.msi` |
| Linux | `.deb` or `.AppImage` |

l8git drives the system `git`, so **git must be installed and on your `PATH`**. Everything else ships with the app.

The app checks for updates on its own — you can trigger a check manually under **Settings → Updates**.

## First launch

The start screen has one main button: **Open repository**. The graph and commit panel work immediately. For AI commit messages, configure a provider and model under **Settings → AI**; a hosted provider may also need an API key.

Four ways to add a repository:

- **Open local repository** — pick a folder that already contains a Git repository.
- **Drop a folder** anywhere in the window, or on the Dock icon on macOS.
- **From the terminal or Finder** on macOS: `open -a l8git .`, or **Open With → l8git** on a folder. On Windows and Linux, pass the folder as an argument when you start l8git.
- **Clone repository** — either paste any Git remote URL, or, if you are signed in to a Git host under **Settings → Git accounts**, pick a repository from the list. Choose a destination folder and a folder name, then clone.

There is also **Create empty repository** if you want to start from scratch.

A short interactive tour points out the commit panel, the history graph, the command palette, undo and the panel bar. You can end it at any time and restart it later from the command palette ("Restart tour").

## The workspace

l8git keeps every repository you added open at the same time and restores the exact layout on the next launch. The window opens with the last view right away; fresh data follows in the background.

On macOS, closing the window keeps l8git running, so the next click on the Dock icon brings it back at once. `Cmd+Q` quits the app.

### One view for everything

The window shows three parts side by side:

1. **Sidebar** — *Commits*, *Pull requests* and *CI* at the top, then local branches, stacks, remote branches and tags. Stashes, worktrees and submodules appear below them when the repository has any.
2. **Commits** — the first row is your working copy with the number of changed files. The commit graph follows below it.
3. **Details** — what belongs to the selected row: files, diff and commit message for the working copy, or message, files and diff of a commit.

`↑` and `↓` move through the rows and the details follow. Drag the lines between the parts to change their width; `Mod+Alt+S` hides the sidebar. A repository with local changes opens on the working copy, a clean one on its newest commit.

Right-click any branch, commit, tag or file for its actions. On macOS these are native menus.

### Repository tabs and groups

With one repository the header shows its name; click it to switch, open or clone. As soon as you add a second one, each repository gets a tab. Tabs can be organized into **groups** (and subgroups) — right-click a tab to create a group, move a repository into one, rename or dissolve it. Groups are useful when you work across a frontend, a backend and an infrastructure repository at once.

Per tab you can reload the repository or show its language statistics.

### Workspaces

Workspaces split your repositories into separate sets, for example work and private projects. Switch, add or rename them from the workspace button; right-click a tab or group to move it to another workspace. Each workspace remembers the repository you had open in it and shows it again when you switch back. A workspace without repositories shows the start screen so you can open, clone or create one. Opening a repository from search, the dashboard, the inbox or a notification switches to the workspace it belongs to. Deleting a workspace moves its repositories into the active one.

### Header and menu

| Entry | What it does |
|-------|--------------|
| **Branch** | Check out, create or search a branch |
| **Pull** and **Push** | Run with one click and show how many commits are waiting. The arrow next to each offers fetch, the pull strategy, tags and the force variants |
| **Search** | Opens the [command palette](#command-palette-and-search) |
| **⋯** | Every other command, sorted like a menu bar |

On macOS the same commands are in the menu bar. The app-level views are in the **View** and **Help** menus:

| View | What it shows |
|------|---------------|
| **Dashboard** | Insights for the active repository or across all repositories: branches, upstream drift, open PRs, working copy state, contributors, languages, recent activity, repo health |
| **Inbox** | Everything waiting on you across all repositories — see [Pull requests](pull-requests.md#the-inbox). It also appears in the header as soon as something is waiting |
| **Agents** | Agent chats and the agent overview — see the [Agents user guide](planning/agents-cli-integration/USER-GUIDE.md) |
| **Help & workflows** | Searchable workflow guides, checklists, Git glossary and keyboard shortcuts |

In **Help & workflows**, enter a familiar Git command such as `git add -p` or `git rebase --continue` to find the corresponding desktop guide.

In **Dashboard → All repos**, filter the table by repository name, path or branch. Press **Escape** in the search field to show every repository again. The totals above the table cover all registered repositories across workspaces.

The Dashboard's **Repository health** card shows conflicts, active Git operations, working copy changes, upstream drift, stashes and additional worktrees. A branch without an upstream has its own state. **Refresh** reads these values again; a failed read shows an error and preserves any previously loaded value as **last known**. A value that has never loaded stays **unknown**. The card links to the relevant repository panel or workflow guide so you can investigate each item.

### Panels

The sidebar, the **View** menu and `Mod+1` to `Mod+8` switch the main area between panels:

| Panel | Purpose |
|-------|---------|
| **Changes** | Working copy, staging, commit message — see [Commits and staging](commits-and-staging.md) |
| **Commits** | Commit graph, search, blame, diffs |
| **Pull requests** | PRs/MRs of the repository — see [Pull requests](pull-requests.md) |
| **CI** | Workflow runs, jobs, steps, check annotations |
| **Stash** | Push, pop, apply, drop, show, and branch from stashes |
| **Submodules** | Init, update, sync, add, deinit |
| **Worktrees** | Add, remove, lock, unlock, prune, move |
| **Hooks** | View, edit, create, delete and toggle Git hooks |
| **Tools** | Change map, Git LFS, reflog, repo time travel, Git command log, undo, and repository-declared tools |

In **Worktrees**, search by branch, path, commit hash, status or lock reason. Enter opens the first match. Open a worktree to copy its path or HEAD.

In **Tools → Change map**, browse a directory or filter by a path or suffix such as `*.tar.gz`. Select a file and open **Working-copy diff** to inspect its staged and unstaged changes. Untracked text files show a bounded preview. Select a pull request to see which files it touches. **Refresh** reads the current working copy and selected overlays again.

The sidebar is also where you create, check out and delete branches — see [Branches and stacks](branches-and-stacks.md). `Mod+Shift+F` filters them.

### Other window layouts

**Settings → Appearance → Window layout** switches to one of the former layouts, for example **Repo rail** with one icon per repository. For these layouts, **Settings → Sidebar** reorders or hides panels, switches between list and grid, and sets labels, icons and sizes.

### Command palette and search

`Mod+K` opens the command palette. It searches branches, tags and commits, and it exposes actions directly:

- push, pull, fetch
- stage or unstage eligible files in the working copy. Both actions recheck the file list and skip merge conflicts and embedded repositories.
- create, rename, delete, merge and rebase branches; interactive rebase
- jump to any sidebar panel
- toggle the terminal, toggle the diff layout
- undo the last operation, open the reflog, open the git command log
- compare two branches, tags or commits; open a workflow guide
- open a repository, open settings, restart the tour

`Mod+Enter` on a branch result checks it out instead of jumping to its history. For a full history search (by hash, author, email, subject, body or changed path) press `Mod+F`.

#### Commands step by step (Sublime Merge style)

`Mod+Shift+P` (or `Mod+P`) opens the same palette with commands only; typing `>` in `Mod+K` does the same. Matching is fuzzy, so `mb` finds **Merge Branch…** and `co` finds **Checkout…**. The commands you used last appear first in the commands palette, and each row shows the git command it runs and its shortcut.

A command ending in `…` asks for what it needs in the same palette: **Merge Branch…** lists the branches, **Create Branch…** asks for a name, **Push…** offers `--set-upstream`, `--follow-tags` and the force variants. A breadcrumb shows the steps so far. `Backspace` in an empty input or `Escape` goes back one step.

- Type the argument straight away: `merge login` offers **Merge Branch… › feature/login**, `co rel` offers **Checkout… › release/1.2**. In the commands palette Enter runs it; in `Mod+K` it opens the step with that entry selected, so a second Enter runs it.
- Destructive steps (delete branch, drop stash, force push, `reset --hard`, abort) always start on **Cancel**, so pressing Enter twice never deletes anything.
- `Mod+Enter` on **Create Branch…**, **Stash…** and **Create Tag…** opens the full dialog with all options. On **Merge Branch…**, **Rebase Branch…** and **Reset to Commit…** it does the same once a branch or commit is picked.
- **Run Git Command…** runs any `git` command in the embedded terminal.
- While a merge, rebase or cherry-pick is in progress, **Continue**, **Skip** and **Abort** appear in the list.

Direct shortcuts: `Mod+B` Checkout…, `Mod+Shift+B` Create Branch…, `Mod+Shift+O` Switch Repository…. All of them can be changed under **Settings → Shortcuts**.

To find a tracked file, enter part of its path or a suffix such as `*.tar.gz` and choose **Find tracked files matching…**. The Blame explorer opens with that filter. Select a file to see who last changed each line. Press **Escape** in the filter to return to the directory tree.

### Terminal

Every repository has an embedded terminal, opened from **View → Terminal** at the bottom (or the right — configurable under **Settings → Appearance**). You can also configure an external terminal and your preferred IDE for "open in editor" actions.

## Settings worth knowing early

Type in the settings search to find any option. Sections you rarely need, such as signing, notifications and AI, are under **Advanced**.

- **Appearance** — language (English, German, Spanish, French, Portuguese, Japanese or Chinese), light/dark/system theme, UI scale, window layout.
- **Commits** — conventional commit icons in the history, date grouping, graph lane width, the default commit message template, and the AI section.
- **AI** — provider (OpenAI, Anthropic, Google, OpenRouter, Ollama, or any OpenAI-compatible endpoint with a custom base URL), API key, model, output language, and custom prompt templates per feature. API keys are stored in the OS keychain, never in plain text.
- **Git accounts** — sign in to GitHub, GitHub Enterprise, GitLab, Bitbucket or Gitea/Forgejo, either through the Git Credential Manager or with a token.
- **Signing** — GPG or SSH signing for commits and tags, globally or per repository.
- **Notifications** — native notifications for red CI, review requests, finished agents and long-running remote operations.
- **Shortcuts** — rebind every shortcut, with conflict detection. See [Keyboard shortcuts](shortcuts.md).

## Next steps

Open **Help & workflows** from the header or press the configured Help shortcut (default `F1`). The help center suggests a guide for the active repository, including conflicts, detached HEAD and diverged branches. Guide checklists are local reading aids; opening or checking a step does not run Git commands. Contextual help buttons in comparisons, stashes, worktrees and tools open the relevant guide directly.

- [Commits and staging](commits-and-staging.md)
- [Branches and stacks](branches-and-stacks.md)
- [Pull requests](pull-requests.md)
