import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

import { TranscriptRow } from "@/components/agents/transcript/transcript-row";
import type { TranscriptEntry } from "@/lib/agents/agents-page";

const CHUNK_ENTRIES = 25;
const TAIL_CHUNKS = 3;
const ENTRY_HEIGHT = 56;

function chunkEntries(entries: readonly TranscriptEntry[]): TranscriptEntry[][] {
  const chunks: TranscriptEntry[][] = [];
  for (let start = 0; start < entries.length; start += CHUNK_ENTRIES) {
    chunks.push(entries.slice(start, start + CHUNK_ENTRIES));
  }
  return chunks;
}

const TranscriptChunk = memo(
  function TranscriptChunk({ entries, mounted }: { entries: readonly TranscriptEntry[]; mounted: boolean }) {
    if (!mounted) return <div data-chunk-pending="" style={{ height: entries.length * ENTRY_HEIGHT }} />;
    return (
      <div className="space-y-3">
        {entries.map(entry => (
          <TranscriptRow key={entry.key} entry={entry} />
        ))}
      </div>
    );
  },
  (previous, next) =>
    previous.mounted === next.mounted &&
    previous.entries.length === next.entries.length &&
    previous.entries.every((entry, index) => entry === next.entries[index]),
);

export function TranscriptChunks({
  entries,
  scroller,
}: {
  entries: readonly TranscriptEntry[];
  scroller: RefObject<HTMLElement | null>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const chunks = useMemo(() => chunkEntries(entries), [entries]);
  const [mounted, setMounted] = useState<ReadonlySet<number>>(new Set());
  const unmountedTail = chunks
    .map((_, index) => index)
    .slice(-TAIL_CHUNKS)
    .filter(index => !mounted.has(index));
  if (unmountedTail.length > 0) setMounted(new Set([...mounted, ...unmountedTail]));

  useEffect(() => {
    const root = scroller.current;
    const container = list.current;
    const pending = container?.querySelectorAll(":scope > [data-chunk-pending]");
    if (!root || !container || !pending?.length) return;
    const observer = new IntersectionObserver(
      records => {
        const elements = [...container.children];
        const near = records.filter(record => record.isIntersecting).map(record => elements.indexOf(record.target));
        if (near.length === 0) return;
        const view = root.getBoundingClientRect();
        const visible = elements.filter(element => {
          const box = element.getBoundingClientRect();
          return box.bottom > view.top && box.top < view.bottom;
        });
        const anchor = visible.find(element => !element.hasAttribute("data-chunk-pending")) ?? visible[0];
        const before = anchor?.getBoundingClientRect().top ?? 0;
        flushSync(() => setMounted(current => new Set([...current, ...near])));
        const shift = (anchor?.getBoundingClientRect().top ?? 0) - before;
        if (shift !== 0) root.scrollTop += shift;
      },
      { root, rootMargin: "100% 0px" },
    );
    for (const element of pending) observer.observe(element);
    return () => observer.disconnect();
  }, [mounted, chunks.length, scroller]);

  return (
    <div ref={list} className="w-full min-w-0 max-w-5xl space-y-3">
      {chunks.map((chunk, index) => (
        <TranscriptChunk key={index} entries={chunk} mounted={mounted.has(index)} />
      ))}
    </div>
  );
}
