import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = import.meta.dirname;
const css = readFileSync(join(root, "index.css"), "utf8");
const classes = new Set(
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") || (file.endsWith(".ts") && !file.endsWith(".test.ts")))
    .flatMap((file) =>
      readFileSync(join(root, file), "utf8").match(
        /(?<=[\s"'`])(?:[\w[\]=-]+:)*(?:-?space-[xy]|divide)-(?:px|\d+(?:\.\d+)?|[xy]\b(?!-)|[a-z][\w-]*\/\d+)(?=[\s"'`])/g,
      ) ?? [],
    ),
);

it("finds the spacing and divider classes in use", () => {
  expect(classes).toContain("space-y-1.5");
  expect(classes).toContain("-space-x-2");
  expect(classes).toContain("divide-y");
  expect(classes).toContain("divide-border/40");
});

it("keeps `:not(:last-child)` rules rejectable, so WebKit does not restyle the document on every append", () => {
  const missing = [...classes].filter(
    (name) => !css.includes(`:where(.${name.replace(/[./:[\]=]/g, "\\$&")}) > :where(:not(:last-child)) {`),
  );
  expect(missing).toEqual([]);
});
