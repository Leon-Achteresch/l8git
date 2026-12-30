import { useOnboardingPrefs } from '@/lib/onboarding-prefs';
import { useRepoStore, type Branch, type Commit, type RepoInfo, type StatusEntry, type TagRef } from '@/lib/repo-store';
import { useWorkspacePrefs } from '@/lib/workspace-prefs';
import { useWorkspaceStore } from '@/lib/workspace-store';
import type { TestInvoke } from './audit-fixtures';

export const FOCUS_PATH = '/tmp/atlas-web';
const API_PATH = '/tmp/atlas-api';
const DOCS_PATH = '/tmp/atlas-docs';
export const focusHash = (index: number) => (0xabc0000 + index * 7919).toString(16).padStart(40, '3');
const HOUR = 3_600_000;

const WORK: [subject: string, author: string][] = [
  ['Show branches, commits and details in one calm view', 'Mira Vogt'],
  ['Keep the scroll position when switching to the changes', 'Jonas Falk'],
  ['Merge branch \'feature/search-index\'', 'Mira Vogt'],
  ['Rank exact matches first in the commit search', 'Aiko Tanaka'],
  ['Load the next page before the list runs out', 'Jonas Falk'],
  ['Index file paths next to the commit subject', 'Aiko Tanaka'],
  ['Stop the spinner after a cancelled fetch', 'Sam Okafor'],
  ['Remember the width of the sidebar', 'Mira Vogt'],
  ['Merge branch \'fix/stash-order\'', 'Sam Okafor'],
  ['Sort stashes by date instead of index', 'Sam Okafor'],
  ['Group remote branches by their prefix', 'Jonas Falk'],
  ['Keep the stash message when the pop fails', 'Sam Okafor'],
  ['Release 2.4.0', 'Mira Vogt'],
  ['Explain why a push was rejected', 'Aiko Tanaka'],
];

const COMMITS: Commit[] = Array.from({ length: 140 }, (_, index) => {
  const [subject, author] = WORK[index % WORK.length];
  const place = (index - 2) % 6;
  const parents = index === 139 ? []
    : index < 2 ? [2]
    : place === 0 && index + 2 < 140 ? [index + 2, index + 1]
    : (place === 1 || place === 2) && index + 2 < 140 ? [index + 2]
    : [index + 1];
  const hash = focusHash(index);
  return {
    hash, short_hash: hash.slice(-7), subject: index < WORK.length ? subject : `${subject} (${index})`, author,
    email: `${author.split(' ')[0].toLowerCase()}@example.invalid`, date: new Date(Date.now() - (index * 5 + 1) * HOUR).toISOString(),
    body: 'The old view kept four toolbars on screen.\nThis keeps one.', parents: parents.map(focusHash), tags: index === 12 ? ['v2.4.0'] : [], author_avatar: null,
  };
});

const ref = (name: string, tip: number | string, current = false): Branch => ({ name, tip: typeof tip === 'number' ? focusHash(tip) : tip, is_current: current, is_remote: name.startsWith('origin/') });
export const ARCHIVED_TIP = 'e'.repeat(40);
const BRANCHES = [
  ref('main', 1, true), ref('feature/calm-layout', 0), ref('feature/search-index', 3), ref('fix/stash-order', 9), ref('release/2.4', 12), ref('archive/2023', ARCHIVED_TIP),
  ref('origin/main', 6), ref('origin/feature/search-index', 3), ref('origin/release/2.4', 12),
];
const TAGS: TagRef[] = [{ name: 'v2.4.0', commit: focusHash(12), kind: 'annotated', message: 'Release 2.4.0', tagger: 'Mira Vogt' }];

const entry = (path: string, state: 'staged' | 'unstaged' | 'untracked'): StatusEntry => ({
  path, index_status: state === 'staged' ? 'M' : state === 'untracked' ? '?' : ' ', worktree_status: state === 'staged' ? ' ' : state === 'untracked' ? '?' : 'M',
  staged: state === 'staged', unstaged: state === 'unstaged', untracked: state === 'untracked',
  additions_staged: state === 'staged' ? 12 : 0, deletions_staged: state === 'staged' ? 4 : 0, additions_unstaged: state === 'unstaged' ? 7 : 0, deletions_unstaged: state === 'unstaged' ? 2 : 0,
  binary: false, embedded_repo: false,
});
const CHANGES = [entry('src/components/shell/header.tsx', 'staged'), entry('src/components/workspace/list.tsx', 'unstaged'), entry('docs/shortcuts.md', 'untracked')];
const patch = (file: string) => [
  `diff --git a/${file} b/${file}`, 'index 1111111..2222222 100644', `--- a/${file}`, `+++ b/${file}`,
  '@@ -12,9 +12,10 @@ export function CommitRow({ commit, selected }: Props) {', '   const { t } = useTranslation();', '-  const [open, setOpen] = useState(false);', '-  const icon = iconFor(commit.subject);',
  '+  const date = formatRelative(commit.date);', '   return (', '-    <li className="row" onClick={() => setOpen(!open)}>', '-      {icon}', '+    <li role="option" aria-selected={selected}>',
  '       <span>{commit.subject}</span>', '+      <span>{commit.author}</span>', '+      <time dateTime={commit.date}>{date}</time>', '     </li>', '   );', '',
].join('\n');

export function seedFocusFixture(scene: string): boolean {
  if (!scene.startsWith('focus')) return false;
  const clean = scene === 'focus-clean';
  const many = scene === 'focus-tabs';
  const bare = scene === 'focus-bare';
  const slow = scene === 'focus-slow-status';
  useOnboardingPrefs.setState({ tourDone: true, tourActive: false, welcomeDismissed: true });
  useWorkspacePrefs.setState({ shellLayout: 'focus' });
  const info: RepoInfo = { path: FOCUS_PATH, branch: 'main', commits: COMMITS.slice(0, 80), branches: BRANCHES, tags: TAGS, ...(bare ? { is_bare: true } : {}) };
  const small = (path: string, subject: string): RepoInfo => {
    const commit = { ...COMMITS[4], hash: path.length.toString(16).padStart(40, '7'), short_hash: `7777${path.length}`, subject, parents: [], tags: [] };
    return { path, branch: 'main', commits: [commit], branches: [ref('main', commit.hash, true)], tags: [] };
  };
  const repos: Record<string, RepoInfo> = {
    [FOCUS_PATH]: info,
    ...(many ? { [API_PATH]: small(API_PATH, 'Return the page size with every list'), [DOCS_PATH]: small(DOCS_PATH, 'Describe the focus layout') } : {}),
  };
  const paths = Object.keys(repos);
  let changes = clean || bare ? [] : CHANGES;
  let sync = clean || bare ? { ahead: 0, behind: 0 } : { ahead: 2, behind: 3 };
  if (slow) window.addEventListener('release-status', () => void useRepoStore.getState().reloadStatus(FOCUS_PATH), { once: true });
  const remoteDone = (next: typeof sync) => new Promise(resolve => { setTimeout(() => { sync = next; resolve(''); }, 400); });
  window.__L8GIT_TEST_CALLS__ = [];
  const invoke: TestInvoke = async (command, args) => {
    window.__L8GIT_TEST_CALLS__?.push({ command, args });
    const path = String(args?.path ?? FOCUS_PATH);
    const main = path === FOCUS_PATH;
    const commits = main ? COMMITS : (repos[path]?.commits ?? []);
    const page = commits.slice(Number(args?.skip ?? 0), Number(args?.skip ?? 0) + Number(args?.limit ?? 80));
    switch (command) {
      case 'remote_status': return { running: false, managed: false, port: 9418, roots: [], binary: null, configPath: null };
      case 'open_repo': return repos[path];
      case 'repo_log_page': return page;
      case 'repo_history_page': {
        const { query = '', author = '' } = (args?.filter ?? {}) as { query?: string; author?: string };
        return commits.filter(commit => commit.subject.toLowerCase().includes(query.toLowerCase()) && commit.author.toLowerCase().includes(author.toLowerCase())).slice(Number(args?.skip ?? 0), Number(args?.skip ?? 0) + Number(args?.limit ?? 80));
      }
      case 'repo_search_commits': {
        const needle = String(args?.query ?? '').toLowerCase();
        return commits.filter(commit => commit.subject.toLowerCase().includes(needle)).map(commit => ({ commit, matched_paths: [] }));
      }
      case 'repo_full_status': return { entries: main ? changes : [], upstream_sync: main ? sync : { ahead: 0, behind: 0 }, has_upstream: true };
      case 'repo_status_paths':
      case 'repo_status': return main ? changes : [];
      case 'repo_file_diff': return { staged: patch(String(args?.file)), unstaged: patch(String(args?.file)), untracked_plain: null, is_binary: false, fingerprint: null };
      case 'repo_untracked_file_preview': return { text: '# Keyboard shortcuts\n', is_binary: false, truncated: false };
      case 'repo_commit_inspect': {
        const commit = commits.find(item => item.hash === args?.commit) ?? (args?.commit === 'HEAD' ? commits[1] : { ...COMMITS[13], hash: ARCHIVED_TIP, subject: 'Archive the 2023 prototype' });
        return {
          header: `commit ${commit.hash}\nAuthor:     ${commit.author} <${commit.email}>\nAuthorDate: ${commit.date}\nCommitDate: ${commit.date}\n\n    ${commit.subject}\n\n${commit.body.split('\n').map(line => `    ${line}`).join('\n')}\n`,
          files: [{ path: 'src/components/shell/header.tsx', status: 'M', additions: 24, deletions: 61, binary: false }, { path: 'src/components/workspace/list.tsx', status: 'A', additions: 118, deletions: 0, binary: false }, { path: 'src/locales/en.json', status: 'M', additions: 6, deletions: 1, binary: false }],
        };
      }
      case 'repo_commit_file_diff': return { diff: patch(String(args?.file)), is_binary: false };
      case 'stage_files': changes = changes.map(item => (args?.files as string[] | undefined)?.includes(item.path) ? entry(item.path, 'staged') : item); return null;
      case 'git_pull': return remoteDone({ ...sync, behind: 0 });
      case 'git_push': return remoteDone({ ...sync, ahead: 0 });
      case 'git_fetch': return remoteDone(sync);
      case 'list_git_remotes': return [{ name: 'origin', url: 'https://github.com/example/atlas-web.git' }, { name: 'fork', url: 'https://github.com/mira/atlas-web.git' }];
      case 'branch_push_remote': return 'origin';
      case 'pr_provider_capabilities': return main ? { provider: 'github', label: 'GitHub', host: 'github.com', can_approve: true, can_request_changes: true, can_auto_merge: true, can_draft: true, can_delete_source_branch: true, can_rerun_checks: true, can_workflows: true, can_inline_comments: true, can_draft_reviews: true, can_resolve_threads: true, merge_strategies: ['merge', 'squash', 'rebase'] } : null;
      case 'commit_signature_status': return { state: 'unsigned', signer: null, key: null };
      case 'git_bisect_status': return { active: false, done: false, current_hash: null, result_hash: null, marked_bad: [], marked_good: [] };
      case 'rebase_status': return { in_progress: false, conflicted_paths: [] };
      case 'merge_state': return { in_progress: false, merge_head: null, conflicted_paths: [] };
      case 'cherry_pick_state': return { in_progress: false, head: null, conflicted_paths: [] };
      case 'git_am_state': return { in_progress: false, subject: null, step: null, total: null, conflicted_paths: [] };
      case 'stack_list': return { stacks: [], branches: [] };
      case 'list_stashes': return main && !clean ? [{ index: 0, refname: 'stash@{0}', branch: 'main', subject: 'Try a wider column', date: new Date().toISOString(), hash: 'd'.repeat(40), message: 'Try a wider column' }] : [];
      case 'list_worktrees': return [{ path, head: focusHash(1).slice(-7), head_oid: focusHash(1), branch: 'main', is_main: true, is_locked: false, lock_reason: null, is_prunable: false, prunable_reason: null }];
      case 'commit_identity_preview': return { gitDir: `${path}/.git`, author: { name: 'Mira Vogt', email: 'mira@example.invalid' }, committer: { name: 'Mira Vogt', email: 'mira@example.invalid' } };
      case 'list_submodules': case 'list_remotes': case 'resolve_repo_commit_avatars': case 'git_command_log': case 'list_repo_tools': return [];
      case 'read_repo_favicon': case 'git_credential_helper': return null;
      default: throw Error(`Unimplemented focus fixture command: ${command}`);
    }
  };
  window.__L8GIT_TEST_INVOKE__ = invoke;
  useRepoStore.setState({
    paths, repos, favicons: Object.fromEntries(paths.map(path => [path, null])),
    status: slow ? {} : Object.fromEntries(paths.map(path => [path, path === FOCUS_PATH ? changes : []])),
    upstreamSync: { [FOCUS_PATH]: sync }, hasUpstream: { [FOCUS_PATH]: true },
    activePath: FOCUS_PATH,
  });
  useWorkspaceStore.getState().initDefaultWorkspace(paths);
  return true;
}
