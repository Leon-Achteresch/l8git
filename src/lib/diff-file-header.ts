import type { DiffLine } from "./unified-diff";

export type DiffFileNote =
  | { kind: "renamed" | "copied"; from: string }
  | { kind: "created" | "deleted" | "binary" }
  | { kind: "mode"; before: string; after: string };

export type DiffFileHeader = { path: string; notes: DiffFileNote[] };

export type DiffLayout = { rows: number[]; headers: ReadonlyMap<number, DiffFileHeader> };

const HEADER_LINE =
  /^(diff --git|---|\+\+\+|rename from|rename to|copy from|copy to|new file mode|deleted file mode|old mode|new mode) (.*?)\t?$/;

const withoutSide = (path: string) => path.replace(/^("?)[ab]\//, "$1");

function sharedPath(names: string): string {
  const half = (names.length - 1) / 2;
  const before = withoutSide(names.slice(0, half));
  return before === withoutSide(names.slice(half + 1)) ? before : "";
}

export function readDiffFileHeader(lines: readonly string[]): DiffFileHeader {
  const notes: DiffFileNote[] = [];
  let path = "";
  let oldMode = "";
  for (const line of lines) {
    if (line === "GIT binary patch" || line.startsWith("Binary files ")) {
      notes.push({ kind: "binary" });
      continue;
    }
    const [, key, value] = HEADER_LINE.exec(line) ?? [];
    if (key === "diff --git") path = sharedPath(value);
    else if (key === "---" || key === "+++") path = value === "/dev/null" ? path : withoutSide(value);
    else if (key === "rename to" || key === "copy to") path = value;
    else if (key === "rename from") notes.push({ kind: "renamed", from: value });
    else if (key === "copy from") notes.push({ kind: "copied", from: value });
    else if (key === "new file mode") notes.push({ kind: "created" });
    else if (key === "deleted file mode") notes.push({ kind: "deleted" });
    else if (key === "old mode") oldMode = value;
    else if (key === "new mode") notes.push({ kind: "mode", before: oldMode, after: value });
  }
  return { path, notes };
}

const startsFile = (line: DiffLine) => line.kind === "meta" && line.text.startsWith("diff ");

export function layoutDiff(lines: readonly DiffLine[], fileIsNamed: boolean): DiffLayout {
  const rows: number[] = [];
  const headers = new Map<number, DiffFileHeader>();
  const showPath = !fileIsNamed || lines.filter(startsFile).length > 1;
  let open = -1;
  const close = (end: number) => {
    if (open < 0) return;
    const header = readDiffFileHeader(lines.slice(open, end).map((line) => line.text));
    if (header.notes.length > 0 || (showPath && header.path)) {
      headers.set(open, showPath ? header : { ...header, path: "" });
      rows.push(open);
    }
    open = -1;
  };
  lines.forEach((line, index) => {
    const inFileHeader = open >= 0 && startsFile(lines[open]) && line.kind === "ctx";
    const inHeader = inFileHeader || (line.kind === "meta" && !line.text.startsWith("\\"));
    if (!inHeader) {
      close(index);
      rows.push(index);
    } else if (open < 0 || startsFile(line)) {
      close(index);
      open = index;
    }
  });
  close(lines.length);
  return { rows, headers };
}

export const hunkContext = (header: string) => /^@@+ .*? @@+ ?(.*)$/.exec(header)?.[1].trim() ?? "";
