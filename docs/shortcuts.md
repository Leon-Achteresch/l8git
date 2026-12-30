# Keyboard shortcuts

[← Documentation index](README.md)

`Mod` is **Cmd** on macOS and **Ctrl** everywhere else. Press `Mod+/` at any time to see the current bindings inside the app.

## Global

| Shortcut | Action |
|----------|--------|
| `Mod+K` | Open command palette (search and commands) |
| `Mod+Shift+P` / `Mod+P` | Open command palette with commands only (Sublime Merge style) |
| `Mod+B` | Checkout… (pick or create a branch) |
| `Mod+Shift+B` | Create Branch… |
| `Mod+Shift+O` | Switch Repository… |
| `Mod+R` | Reload active repository |
| `F5` | Reload active repository (alternate) |
| `Mod+Shift+R` | Reload all repositories |
| `Mod+Alt+↑` | Push |
| `Mod+Alt+↓` | Pull |
| `Mod+Alt+Shift+↓` | Fetch |
| `Mod+Shift+S` | Stash… |
| `Mod+O` | Open local repository |
| `Mod+,` | Settings |
| `F1` | Help & workflows |
| `Mod+/` | Show keyboard shortcuts |

The menu bar on macOS and the **⋯** menu in the header list the app's commands with their current shortcuts.

## Navigation

| Shortcut | Action |
|----------|--------|
| `Mod+1` … `Mod+8` | Switch to sidebar panel 1 to 8 (`Mod+1` changes, `Mod+2` commits) |

The slots follow the order of the panels in the sidebar, so they respect the reordering and hiding you configure under **Settings → Sidebar**.

These work in the **Focus** window layout, which is the default:

| Shortcut | Action |
|----------|--------|
| `Mod+0` | Select the current commit (HEAD) |
| `Mod+9` | Write the commit message |
| `Mod+F` | Search and filter commits |
| `Mod+Shift+F` | Filter branches in the sidebar |
| `Mod+Alt+S` | Show or hide the sidebar |

## History

Active while the commit history has focus.

| Shortcut | Action |
|----------|--------|
| `C` | Check out the selected commit (detached HEAD) |
| `R` | Interactive rebase from the selection |
| `Y` | Copy the commit hash |

## Commit panel

Active while the commit panel has focus.

| Shortcut | Action |
|----------|--------|
| `S` | Stage or unstage the selection, hunk or file |
| `[` | Previous hunk |
| `]` | Next hunk |
| `Escape` | Clear the line selection |
| `Mod+Alt+F` | Filter files |

## Branch sidebar

| Shortcut | Action |
|----------|--------|
| `N` | New branch |
| `Enter` | Check out the focused branch |

## Rebinding

**Settings → Shortcuts** lets you rebind every shortcut above.

- Click a binding and press the key combination you want; it is recorded directly.
- Conflicts are detected and marked. Panel-scoped bindings (history, commit, branch) may reuse the same key as long as they belong to different panels — a conflict with a global shortcut is always flagged.
- Each row can be reset individually, or reset everything at once.
- Bindings are stored locally, per installation.

## Context keys that are not rebindable

These are fixed keys inside specific surfaces:

**Commit panel**

| Key | Action |
|-----|--------|
| `↑` / `↓` | Move between files; with `Shift` select a range |
| `Space` / `Enter` | Stage or unstage the selection |
| `Backspace` / `Delete` | Discard the selection, after a confirmation |
| `→` / `←` | Go to the diff / back to the file list |
| `Mod+Enter` | Commit |

**Everywhere**

| Key | Action |
|-----|--------|
| `Mod++` / `Mod+-` | Make the interface larger or smaller |

**Interactive rebase editor**

| Key | Action |
|-----|--------|
| `P` | pick |
| `R` | reword |
| `S` | squash |
| `F` | fixup |
| `E` | edit |
| `D` | drop |
| `Alt+↑` / `Alt+↓` | Move the commit up or down |
| `↑` / `↓` | Move between commits |

**Changes and commits (Focus layout)**

| Key | Action |
|-----|--------|
| `↑` / `↓` | Move through the changes row and the commits |
| `Home` / `End` | Jump to the changes row or the last loaded commit |
| `PageUp` / `PageDown` | Move by one page |
| `Shift` + any of these | Extend the selection |
| `Mod+A` | Select all loaded commits |
| `Enter` / `→` | Go into the details |
| `Escape` / `←` | Go back to the list; in the list `Escape` closes the search |

**Sidebar (Focus layout)**

| Key | Action |
|-----|--------|
| `↑` / `↓`, `Home` / `End` | Move through places, sections and branches |
| `←` / `→` | Close or open a section |

**Search and command palette**

| Key | Action |
|-----|--------|
| `Mod+Enter` | Check out the selected branch instead of jumping to its history; on a command with “More options…” open its full dialog |
| `>` | As the first character in `Mod+K`: show commands only |
| `Backspace` (empty input) / `Escape` | Go back one step in a multi-step command |
| `Enter` | Run the command, pick the option or confirm the input. Confirmation steps start on **Cancel** |

**Agent chat**

| Key | Action |
|-----|--------|
| `Enter` | Send — or steer the turn while one is running |
| `Shift+Enter` | New line |

**Terminal dock**

| Input | Action |
|-------|--------|
| `Shift+click` on a shell entry | Open a new terminal instance |

## Related

- [Getting started](getting-started.md#command-palette-and-search)
- [Commits and staging](commits-and-staging.md#hunk-and-line-staging)
- [Branches and stacks](branches-and-stacks.md#interactive-rebase)
