import { describe, expect, it } from "vitest";
import { changedLines } from "./changed-lines";

const apply = (current: string, next: string) => {
  const edit = changedLines(current, next);
  return edit ? current.slice(0, edit.start) + edit.text + current.slice(edit.end) : current;
};

describe("changedLines", () => {
  it("replaces only the lines of a resolved conflict", () => {
    const current = "a\nb\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> x\nc\nd\n";
    const next = "a\nb\nours\nc\nd\n";
    const edit = changedLines(current, next)!;
    expect(current.slice(0, edit.start)).toBe("a\nb\n");
    expect(current.slice(edit.end)).toBe("c\nd\n");
    expect(edit.text).toBe("ours\n");
  });

  it("returns null for equal texts", () => {
    expect(changedLines("a\n", "a\n")).toBeNull();
  });

  it("starts and ends at line boundaries, so surrogate pairs and CRLF stay whole", () => {
    const pairs = [["a\n\u{1F600}x\nb", "a\n\u{1F601}x\nb"], ["a\r\nb\r\nc", "a\r\nx\r\nc"], ["a\r\nb", "a\nb"]];
    for (const [current, next] of pairs) {
      const edit = changedLines(current, next)!;
      for (const offset of [edit.start, edit.end]) expect(offset === 0 || offset === current.length || current[offset - 1] === "\n").toBe(true);
      expect(apply(current, next)).toBe(next);
    }
  });

  it("rebuilds the next text for any small edit", () => {
    const parts = ["", "a", "\n", "a\n", "a\na\n", "a\na", "\n\n", "b\na\n", "a\nb\na", "\r\n", "a\r\nb\r\n"];
    for (const current of parts) for (const next of parts) expect(apply(current, next)).toBe(next);
  });
});
