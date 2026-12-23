export type SemanticKind = "markdown" | "json" | "yaml" | "npm-lock";

/** Which semantic views a path supports (in addition to the patch). */
export function semanticKind(file: string): SemanticKind | null {
  const f = file.toLowerCase();
  if (/(^|\/)package-lock\.json$/.test(f)) return "npm-lock";
  if (/\.(md|markdown|mdx)$/.test(f)) return "markdown";
  if (/\.json$/.test(f)) return "json";
  if (/\.ya?ml$/.test(f)) return "yaml";
  return null;
}
