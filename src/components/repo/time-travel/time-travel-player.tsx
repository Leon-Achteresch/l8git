import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatDate } from "@/lib/format";
import { TravelModel, changeFile, changeKind, type ChangeKind, type TravelHistory } from "@/lib/time-travel/model";
import { TravelScene, authorColor, type ColorMode, type SceneTheme } from "@/lib/time-travel/scene";
import { cn } from "@/lib/utils";
import { GitCommitHorizontal, Pause, Play, StepBack, StepForward, Video } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

const SPEEDS = [2, 10, 30, 100, 300];
const RIDE_SECONDS = 40;
const FILE_ROWS = 100;
const RANKING_ROWS = 8;
const KIND_STYLE: Record<ChangeKind, string> = {
  A: "text-emerald-700 dark:text-emerald-400",
  M: "text-amber-700 dark:text-amber-400",
  D: "text-red-700 dark:text-red-400",
};
const KIND_LABEL: Record<ChangeKind, string> = { A: "timeTravel.added", M: "timeTravel.modified", D: "timeTravel.deleted" };

function readTheme(): SceneTheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const dark = root.classList.contains("dark");
  return {
    background: token("--background"),
    tile: dark ? "#2a2a33" : "#dcd7ca",
    accent: token("--primary"),
    text: token("--foreground"),
    muted: token("--muted-foreground"),
    dark,
  };
}

export function TimeTravelPlayer({
  history,
  reduced,
  suspended,
  onInspect,
  onExport,
}: {
  history: TravelHistory;
  reduced: boolean;
  suspended: boolean;
  onInspect: (hash: string) => void;
  onExport: ((mode: ColorMode, theme: SceneTheme) => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const last = history.commits.length - 1;
  const model = useMemo(() => new TravelModel(history), [history]);
  const scene = useMemo(() => new TravelScene(model, false), [model]);
  const [index, setIndex] = useState(last);
  const [direction, setDirection] = useState<-1 | 0 | 1>(0);
  const [speed, setSpeed] = useState(() => SPEEDS.find((rate) => rate * RIDE_SECONDS >= last) ?? SPEEDS[SPEEDS.length - 1]);
  const [mode, setMode] = useState<ColorMode>("heat");
  const [theme, setTheme] = useState(readTheme);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const position = useRef(last);
  const wake = useRef<() => void>(() => {});
  const live = useRef({ direction, speed, mode, theme, reduced });
  live.current = { direction, speed, mode, theme, reduced };

  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(readTheme()));
    observer.observe(document.documentElement, { attributes: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (suspended) setDirection(0);
  }, [suspended]);

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d", { alpha: false });
    if (!element || !ctx) return;
    let frame = 0;
    let before = 0;
    let laidOutAt = 0;
    let shown = model.index;
    let width = 0;
    let height = 0;
    let stale = true;

    const tick = (now: number) => {
      frame = 0;
      const passed = before ? Math.min(100, now - before) : 16;
      before = now;
      const view = live.current;
      if (view.direction) {
        position.current = Math.max(0, Math.min(last, position.current + (view.direction * view.speed * passed) / 1000));
        if (position.current === (view.direction > 0 ? last : 0)) {
          live.current.direction = 0;
          setDirection(0);
        }
      }
      const rest = view.reduced ? 250 : 100;
      const due = now - laidOutAt >= rest || !view.direction;
      if (due || !view.reduced) {
        const touched = model.seek(Math.floor(position.current + 1e-6));
        if (touched.length) stale = true;
        if (stale && due) {
          scene.relayout(width, height);
          laidOutAt = now;
          stale = false;
        }
        scene.flash(touched);
        if (due && shown !== model.index) {
          shown = model.index;
          setIndex(shown);
        }
      }
      const moving = scene.advance(passed);
      ctx.setTransform(element.width / width, 0, 0, element.height / height, 0, 0);
      scene.draw(ctx, width, height, view.mode, view.theme);
      scene.animate = !view.reduced;
      if (moving || stale || live.current.direction || shown !== model.index) frame = requestAnimationFrame(tick);
      else before = 0;
    };
    wake.current = () => {
      if (!frame && width && height) frame = requestAnimationFrame(tick);
    };
    const resize = new ResizeObserver(([entry]) => {
      width = Math.max(1, entry.contentRect.width);
      height = Math.max(1, entry.contentRect.height);
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      stale = true;
      wake.current();
    });
    resize.observe(element);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      wake.current = () => {};
    };
  }, [last, model, scene]);

  useEffect(() => wake.current(), [direction, mode, theme, reduced]);

  const goTo = useCallback(
    (target: number) => {
      live.current.direction = 0;
      setDirection(0);
      position.current = Math.max(0, Math.min(last, target));
      wake.current();
    },
    [last],
  );
  const play = useCallback(
    (next: -1 | 1) => {
      setDirection((current) => (current === next ? 0 : next));
      if (live.current.direction === next) return;
      if (next > 0 && position.current >= last) position.current = 0;
      if (next < 0 && position.current <= 0) position.current = last;
    },
    [last],
  );

  useEffect(() => {
    if (suspended) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]:not([data-commit-listbox])')) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      const here = Math.floor(position.current);
      const step = event.shiftKey ? 10 : 1;
      const shift = (by: number) => setSpeed((rate) => SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(rate) + by))]);
      const actions: Record<string, () => void> = {
        " ": () => play(live.current.direction || 1),
        r: () => play(-1),
        ArrowLeft: () => goTo(here - step),
        ArrowRight: () => goTo(here + step),
        Home: () => goTo(0),
        End: () => goTo(last),
        "+": () => shift(1),
        "-": () => shift(-1),
      };
      if (event.key === " " && target?.closest("button, a")) return;
      const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
      if (!action) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goTo, last, play, suspended]);

  const commit = history.commits[index];
  const date = formatDate(new Date(commit.ts * 1000).toISOString());
  const author = history.authors[commit.author];
  const dayOf = (at: number) => new Date(history.commits[at].ts * 1000).toLocaleDateString(i18n.resolvedLanguage, { dateStyle: "medium" });
  const tile = pointer && scene.hit(pointer.x, pointer.y);
  const hover = !tile ? null : tile.file < 0 || tile.count > 1 ? t("timeTravel.folderInfo", { name: tile.dir.name || "/", count: tile.count }) : t("timeTravel.fileInfo", { path: history.paths[tile.file], count: tile.heat });
  const [rankings, setRankings] = useState(() => ({ index, hotspots: model.hotspots(RANKING_ROWS), authors: model.topAuthors(RANKING_ROWS) }));
  if (rankings.index !== index) setRankings({ index, hotspots: model.hotspots(RANKING_ROWS), authors: model.topAuthors(RANKING_ROWS) });
  const { hotspots, authors } = rankings;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="relative min-h-40 min-w-0 flex-1 p-3">
          <canvas
            ref={canvas}
            role="img"
            aria-label={t("timeTravel.canvasLabel", { files: model.fileCount, date })}
            className="size-full"
            onPointerMove={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setPointer({ x: event.clientX - box.left, y: event.clientY - box.top });
            }}
            onPointerLeave={() => setPointer(null)}
          />
        </div>
        <aside className="flex max-h-[45%] w-full shrink-0 flex-col overflow-y-auto border-t border-border/40 text-[13px] md:max-h-none md:w-80 md:border-t-0 md:border-l" aria-label={t("timeTravel.details")}>
          <section className="space-y-2 border-b border-border/40 p-4">
            <p className="text-lg font-medium tabular-nums tracking-tight" data-testid="travel-date">{date}</p>
            <p className="line-clamp-3 break-words font-medium" title={commit.subject}>{commit.subject || t("timeTravel.noMessage")}</p>
            <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <span className="size-2 shrink-0 rounded-full" style={{ background: authorColor(commit.author, theme.dark) }} />
              <span className="truncate" data-testid="travel-author">{author}</span>
              <span className="ml-auto shrink-0 tabular-nums">{t("timeTravel.files", { count: model.fileCount })}</span>
            </p>
            <Button type="button" variant="outline" size="sm" className="w-full justify-start gap-2" onClick={() => onInspect(commit.hash)}>
              <GitCommitHorizontal className="size-3.5" />
              {t("timeTravel.openCommit")}
              <code className="ml-auto font-mono text-xs text-muted-foreground" data-testid="travel-hash">{commit.hash.slice(0, 7)}</code>
            </Button>
          </section>

          <section className="border-b border-border/40 p-4">
            <h3 className="mb-2 text-xs font-medium text-muted-foreground">{t("timeTravel.changedFiles", { count: commit.changes.length })}</h3>
            <ul className="max-h-56 space-y-1 overflow-y-auto" data-testid="travel-files">
              {commit.changes.slice(0, FILE_ROWS).map((change) => {
                const kind = changeKind(change);
                const file = history.paths[changeFile(change)];
                return (
                  <li key={change} className="flex items-baseline gap-2">
                    <span className={cn("w-3 shrink-0 font-mono text-xs font-semibold", KIND_STYLE[kind])} title={t(KIND_LABEL[kind])}>
                      <span aria-hidden>{kind}</span>
                      <span className="sr-only">{t(KIND_LABEL[kind])}</span>
                    </span>
                    <span className="min-w-0 truncate" title={file}>{file}</span>
                  </li>
                );
              })}
            </ul>
            {commit.changes.length > FILE_ROWS && <p className="mt-1 text-xs text-muted-foreground">{t("timeTravel.moreFiles", { count: commit.changes.length - FILE_ROWS })}</p>}
          </section>

          <Ranking title={t("timeTravel.hotspots")} empty={t("timeTravel.none")} rows={hotspots.map(({ file, count }) => ({ key: file, name: history.paths[file], count }))} />
          <Ranking
            title={t("timeTravel.authors")}
            empty={t("timeTravel.none")}
            rows={authors.map((entry) => ({ key: entry.author, name: history.authors[entry.author], count: entry.commits, color: authorColor(entry.author, theme.dark) }))}
          />
        </aside>
      </div>

      <div className="shrink-0 space-y-3 border-t border-border/40 px-4 py-3">
        <Slider
          min={0}
          max={Math.max(1, last)}
          disabled={last === 0}
          value={[index]}
          onValueChange={([value]) => goTo(value)}
          thumbProps={{ "aria-label": t("timeTravel.position"), "aria-valuetext": t("timeTravel.positionValue", { index: index + 1, total: last + 1, date, author }) }}
        />
        <div className="flex justify-between gap-3 text-[0.6875rem] tabular-nums text-muted-foreground">
          <span>{dayOf(0)}</span>
          <span className="min-w-0 truncate text-foreground" data-testid="travel-hover">{hover ?? `${index + 1} / ${last + 1}`}</span>
          <span>{dayOf(last)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-1">
            <Control label={t("timeTravel.stepBack")} keys="←" disabled={index === 0} onClick={() => goTo(index - 1)}><StepBack /></Control>
            <Control label={t(direction < 0 ? "timeTravel.pause" : "timeTravel.playBackward")} keys="R" disabled={last === 0} onClick={() => play(-1)}>{direction < 0 ? <Pause /> : <Play className="-scale-x-100" />}</Control>
            <Control label={t(direction > 0 ? "timeTravel.pause" : "timeTravel.play")} keys={t("timeTravel.spaceKey")} primary disabled={last === 0} onClick={() => play(1)}>{direction > 0 ? <Pause /> : <Play />}</Control>
            <Control label={t("timeTravel.stepForward")} keys="→" disabled={index === last} onClick={() => goTo(index + 1)}><StepForward /></Control>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{t("timeTravel.speed")}</span>
            <ToggleGroup type="single" size="sm" value={String(speed)} onValueChange={(value) => value && setSpeed(Number(value))} aria-label={t("timeTravel.speed")}>
              {SPEEDS.map((rate) => <ToggleGroupItem key={rate} value={String(rate)} className="tabular-nums">{rate}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
          <ToggleGroup type="single" size="sm" value={mode} onValueChange={(value) => value && setMode(value as ColorMode)} aria-label={t("timeTravel.colorBy")}>
            <ToggleGroupItem value="heat">{t("timeTravel.hotspots")}</ToggleGroupItem>
            <ToggleGroupItem value="author">{t("timeTravel.authors")}</ToggleGroupItem>
          </ToggleGroup>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {!onExport && <p className="max-w-72 text-xs text-muted-foreground">{t("timeTravel.videoUnsupported")}</p>}
            <Button type="button" variant="outline" size="sm" className="gap-1.5" disabled={!onExport} onClick={() => onExport?.(mode, theme)}>
              <Video className="size-3.5" />
              {t("timeTravel.saveVideo")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Control({ label, keys, primary, children, ...props }: { label: string; keys: string; primary?: boolean } & React.ComponentProps<typeof Button>) {
  return (
    <Button type="button" variant={primary ? "default" : "ghost"} size="icon-sm" className="rounded-full" aria-label={label} title={`${label} (${keys})`} {...props}>
      {children}
    </Button>
  );
}

function Ranking({ title, empty, rows }: { title: string; empty: string; rows: { key: number; name: string; count: number; color?: string }[] }) {
  const peak = rows[0]?.count ?? 1;
  return (
    <section className="border-b border-border/40 p-4 last:border-b-0">
      <h3 className="mb-2 text-xs font-medium text-muted-foreground">{title}</h3>
      {rows.length === 0 && <p className="text-xs text-muted-foreground">{empty}</p>}
      <ol className="space-y-1.5">
        {rows.map((row) => (
          <li key={row.key}>
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 truncate" title={row.name}>{row.name}</span>
              <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{row.count}</span>
            </div>
            <div className="mt-0.5 h-1 rounded-[3px] bg-primary" style={{ width: `${(row.count / peak) * 100}%`, background: row.color }} />
          </li>
        ))}
      </ol>
    </section>
  );
}
