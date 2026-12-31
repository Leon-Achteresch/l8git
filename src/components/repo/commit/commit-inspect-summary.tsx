import { Copy, GitBranch, Tag, X } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { parseCommitInspectMetadata } from "@/lib/commit-inspect-metadata";
import { copyText } from "@/lib/copy-text";
import { useGravatarUrl } from "@/lib/gravatar";
import { useRepoStore } from "@/lib/repo-store";
import { CommitAvatar } from "./commit-avatar";
import { CommitSignatureBadge } from "./commit-signature-badge";

const MAX_VISIBLE_REFS = 4;

function CommitRefs({ path, commitHash }: { path: string; commitHash: string }) {
  const branches = useRepoStore((s) => s.repos[path]?.branches);
  const tags = useRepoStore((s) => s.repos[path]?.tags);
  const refs = useMemo(
    () => [
      ...(branches ?? []).filter((branch) => branch.tip === commitHash).map(({ name }) => ({ name, Icon: GitBranch })),
      ...(tags ?? []).filter((tag) => tag.commit === commitHash).map(({ name }) => ({ name, Icon: Tag })),
    ],
    [branches, tags, commitHash],
  );
  const hidden = refs.slice(MAX_VISIBLE_REFS);
  return (
    <>
      {refs.slice(0, MAX_VISIBLE_REFS).map(({ name, Icon }) => (
        <span
          key={`${Icon === Tag}:${name}`}
          title={name}
          className="flex h-5 min-w-0 max-w-48 items-center gap-1 rounded-full border border-border px-2 text-foreground"
        >
          <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{name}</span>
        </span>
      ))}
      {hidden.length > 0 && (
        <span title={hidden.map((ref) => ref.name).join("\n")} className="tabular-nums">
          +{hidden.length}
        </span>
      )}
    </>
  );
}

export function CommitInspectSummary({
  path,
  commitHash,
  header,
  placeholder,
  menu,
  onClose,
}: {
  path: string;
  commitHash: string;
  header: string | null;
  placeholder: string;
  menu: ReactNode;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { author, email, date, subject, body } = useMemo(() => parseCommitInspectMetadata(header ?? ""), [header]);
  const remoteAvatar = useMemo(
    () => useRepoStore.getState().repos[path]?.commits.find((commit) => commit.hash === commitHash)?.author_avatar?.trim(),
    [path, commitHash],
  );
  const gravatar = useGravatarUrl(email ?? "");
  const parsedDate = date ? new Date(date) : null;
  const validDate = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;
  const dateText = validDate
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(validDate)
    : date;
  const dateLabel = t("commitInspect.authorDate");

  return (
    <header className="flex shrink-0 select-text flex-col gap-1.5 border-b border-border/60 px-3 py-3">
      <div className="flex shrink-0 items-start gap-2">
        {header === null ? (
          <p role="status" className="min-w-0 flex-1 text-[0.8125rem] leading-5 text-muted-foreground">
            {placeholder}
          </p>
        ) : (
          <h2
            title={subject}
            className="line-clamp-3 min-w-0 flex-1 text-[0.9375rem] leading-5 font-semibold break-words text-foreground"
          >
            {subject || "—"}
          </h2>
        )}
        <div className="-my-1 -mr-2 flex shrink-0 items-center">
          {menu}
          <Button
            type="button"
            variant="subtle"
            size="icon-sm"
            aria-label={t("dialogs.closeAria")}
            title={t("dialogs.closeAria")}
            onClick={onClose}
            data-inspect-close=""
          >
            <X aria-hidden />
          </Button>
        </div>
      </div>
      {body && (
        <p className="-mb-0.5 max-h-[min(11rem,30cqh)] overflow-y-auto pb-2 [@container(max-height:18rem)]:hidden text-[0.8125rem] leading-5 break-words whitespace-pre-wrap text-foreground [mask-image:linear-gradient(to_bottom,black_calc(100%-0.5rem),transparent)]">
          {body}
        </p>
      )}
      {header !== null && (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {author && (
            <span className="flex min-w-0 items-center gap-1.5" title={email ? `${author} <${email}>` : author}>
              <CommitAvatar
                url={remoteAvatar || gravatar}
                fallbackUrl={remoteAvatar ? (gravatar ?? null) : undefined}
                name={author}
                size="xs"
              />
              <span className="truncate text-foreground">{author}</span>
            </span>
          )}
          {dateText && (
            <time title={`${dateLabel}: ${dateText}`} dateTime={validDate?.toISOString()} className="tabular-nums">
              <span className="sr-only">{dateLabel}: </span>
              {dateText}
            </time>
          )}
          <button
            type="button"
            title={`${t("reflog.copyHash")}\n${commitHash}`}
            aria-label={`${t("reflog.copyHash")}: ${commitHash.slice(0, 8)}`}
            onClick={() => void copyText(commitHash, t("reflog.hashCopied"), t("crash.copyFailed"))}
            className="-mx-1 flex h-5 items-center gap-1 rounded-md px-1 font-mono outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {commitHash.slice(0, 8)}
            <Copy aria-hidden className="size-3" />
          </button>
          <CommitRefs path={path} commitHash={commitHash} />
          <CommitSignatureBadge path={path} commitHash={commitHash} />
        </div>
      )}
    </header>
  );
}
