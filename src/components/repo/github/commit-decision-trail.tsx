import { formatBackendError } from '@/lib/backend-error';
import { getPullMeta, listCommitPulls, type DecisionPull, type PullMeta } from "@/lib/github-expansion/api";
import type { GithubTarget } from "@/lib/github-ui/target";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { IssueDetailSheet } from "./issue-detail-sheet";

type Trail = { pull: DecisionPull; meta: PullMeta | null }[];

/** 78: commit → PR(s) → closing issues + review evidence, every item a source link. No generated summary. */
export function CommitDecisionTrail({ target, sha }: { target: GithubTarget; sha: string }) {
  const { t } = useTranslation();
  const [trail, setTrail] = useState<Trail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issue, setIssue] = useState<{ repo: string; number: number } | null>(null);
  const { account: a, fullName } = target;

  useEffect(() => {
    let alive = true;
    setTrail(null);
    setError(null);
    listCommitPulls(a, fullName, sha)
      .then(({ items }) => Promise.all(items.map(async (p) => ({ pull: p, meta: await getPullMeta(a, fullName, p.number).catch(() => null) }))))
      .then(
        (loaded) => { if (alive) setTrail(loaded); },
        (e) => { if (alive) setError(formatBackendError(e)); },
      );
    return () => {
      alive = false;
    };
  }, [a, fullName, sha]);

  return (
    <div className="space-y-2">
      {error && <p role="status" className="text-muted-foreground">{t("decision.error", { error })}</p>}
      {!trail && !error && <p role="status" className="text-muted-foreground">{t("common.loading")}</p>}
      {trail?.length === 0 && <p role="status" className="text-muted-foreground">{t("decision.none")}</p>}
      {trail?.map(({ pull, meta }) => (
        <div key={pull.number}>
          <a href={pull.html_url} target="_blank" rel="noreferrer" className="font-medium hover:underline">#{pull.number} {pull.title}</a>
          <p className="text-muted-foreground">{pull.merged_at ? t("decision.merged", { when: new Date(pull.merged_at).toLocaleDateString() }) : pull.state}</p>
          {pull.body && <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-muted-foreground">{pull.body}</p>}
          {meta && meta.closingIssues.length > 0 && (
            <p className="mt-1">
              {t("decision.issues")}{" "}
              {meta.closingIssues.map((i) => (
                <button key={i.id} type="button" className="mr-1.5 text-primary hover:underline" onClick={() => setIssue({ repo: i.repository.nameWithOwner, number: i.number })}>
                  {i.repository.nameWithOwner !== fullName ? i.repository.nameWithOwner : ""}#{i.number} {i.title}
                </button>
              ))}
            </p>
          )}
          {meta && meta.latestReviews.length > 0 && (
            <p className="mt-1 text-muted-foreground">
              {t("decision.reviews")} {meta.latestReviews.map((r) => `${r.login}: ${r.state.toLowerCase()}`).join(", ")}
            </p>
          )}
          {!meta && <p className="mt-1 text-muted-foreground">{t("decision.metaUnavailable")}</p>}
        </div>
      ))}
      {issue && <IssueDetailSheet account={a} fullName={issue.repo} number={issue.number} onClose={() => setIssue(null)} onChanged={() => {}} />}
    </div>
  );
}
