"use client";

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { tokenizeAgentCode } from "@/lib/agents/agent-code-highlighter";
import type {
  AgentCodeLanguage,
  AgentCodeToken,
  AgentCodeTokenLines,
} from "@/lib/agents/agent-code-types";
import { cn } from "@/lib/utils";

export type { AgentCodeLanguage, AgentCodeToken, AgentCodeTokenLines };

export interface AgentCodeProps {
  code: string;
  language?: AgentCodeLanguage;
  highlight?: boolean;
  className?: string;
}

export interface AgentCodeLineProps {
  code: string;
  tokens?: AgentCodeToken[];
  className?: string;
}

export const MAX_HIGHLIGHT_CHARS = 80_000;

// Token colours become one shared class per light/dark pair instead of inline
// custom properties on every span: identical spans can then share computed
// styles, which matters for long highlighted lists (diffs) while scrolling.
const tokenClasses = new Map<string, string>();
const insertedTokenClasses = new Set<string>();
let tokenSheet: CSSStyleSheet | null = null;
const SAFE_COLOR = /^#[0-9a-f]{3,8}$/i;
const colorId = (color: string) => (color === "currentColor" ? "cc" : color.slice(1).toLowerCase());

/** Class that colours a highlighted token in the light and dark theme. */
export function codeTokenClass(light?: string, dark?: string): string {
  const raw = `${light}|${dark}`;
  const cached = tokenClasses.get(raw);
  if (cached) return cached;
  const lightColor = light && SAFE_COLOR.test(light) ? light : "currentColor";
  const darkColor = dark && SAFE_COLOR.test(dark) ? dark : lightColor;
  // Named after its colours, so a sheet left behind by a hot reload agrees with this one.
  const name = `l8-code-${colorId(lightColor)}-${colorId(darkColor)}`;
  tokenClasses.set(raw, name);
  if (insertedTokenClasses.has(name)) return name;
  insertedTokenClasses.add(name);
  if (!tokenSheet) {
    const style = document.createElement("style");
    document.head.appendChild(style);
    tokenSheet = style.sheet!;
    // Pins Tailwind's layer order even if this sheet loads before Tailwind's.
    tokenSheet.insertRule("@layer properties, theme, base, components, utilities;", 0);
  }
  // In Tailwind's utilities layer and as specific as its dark variant
  // (`:is(.dark *)`), like the utility classes this replaces.
  tokenSheet.insertRule(
    `@layer utilities{.${name}{color:${lightColor}}.dark .${name}{color:${darkColor}}}`,
    tokenSheet.cssRules.length,
  );
  return name;
}

const MAX_TOKEN_CACHE_ENTRIES = 16;
const MAX_TOKEN_CACHE_CHARS = 200_000;
const HIGHLIGHT_DEBOUNCE_MS = 140;

type TokenCacheEntry = {
  language: AgentCodeLanguage;
  code: string;
  lines: AgentCodeTokenLines;
};

// Two-level lookup avoids concatenating up to 80 KB strings on every render,
// while a shared LRU order enforces both entry-count and character budgets.
const tokenCacheByLang = new Map<AgentCodeLanguage, Map<string, TokenCacheEntry>>();
const tokenCacheOrder = new Set<TokenCacheEntry>();
let tokenCacheChars = 0;

function getCachedTokens(
  code: string,
  language: AgentCodeLanguage,
): AgentCodeTokenLines | undefined {
  const entry = tokenCacheByLang.get(language)?.get(code);
  if (!entry) return undefined;
  // Refresh recency for LRU eviction.
  tokenCacheOrder.delete(entry);
  tokenCacheOrder.add(entry);
  return entry.lines;
}

function setCachedTokens(
  code: string,
  language: AgentCodeLanguage,
  lines: AgentCodeTokenLines,
): void {
  const existing = tokenCacheByLang.get(language)?.get(code);
  if (existing) {
    tokenCacheOrder.delete(existing);
    tokenCacheChars -= existing.code.length;
  }
  const entry: TokenCacheEntry = { language, code, lines };
  while (
    tokenCacheOrder.size > 0 &&
    (tokenCacheOrder.size >= MAX_TOKEN_CACHE_ENTRIES ||
      tokenCacheChars + code.length > MAX_TOKEN_CACHE_CHARS)
  ) {
    const oldest = tokenCacheOrder.values().next().value;
    if (!oldest) break;
    tokenCacheOrder.delete(oldest);
    tokenCacheChars -= oldest.code.length;
    const oldLangMap = tokenCacheByLang.get(oldest.language);
    if (oldLangMap) {
      oldLangMap.delete(oldest.code);
      if (oldLangMap.size === 0) tokenCacheByLang.delete(oldest.language);
    }
  }
  let langMap = tokenCacheByLang.get(language);
  if (!langMap) {
    langMap = new Map();
    tokenCacheByLang.set(language, langMap);
  }
  langMap.set(code, entry);
  tokenCacheOrder.add(entry);
  tokenCacheChars += code.length;
}

export function useAgentCodeTokens(
  code: string,
  language: AgentCodeLanguage,
  enabled = true,
) {
  const cached = enabled ? getCachedTokens(code, language) : undefined;
  const [result, setResult] = useState<{
    code: string;
    language: AgentCodeLanguage;
    lines: AgentCodeTokenLines;
  } | null>(cached ? { code, language, lines: cached } : null);
  const requested = useRef("");

  useEffect(() => {
    if (!enabled || !code || code.length > MAX_HIGHLIGHT_CHARS) {
      setResult(null);
      return;
    }
    const current = getCachedTokens(code, language);
    if (current) {
      setResult({ code, language, lines: current });
      return;
    }

    let cancelled = false;
    const growing = requested.current !== "" && code !== requested.current && code.startsWith(requested.current);
    requested.current = code;
    const timer = window.setTimeout(() => {
      void tokenizeAgentCode(code, language)
        .then((lines) => {
          if (cancelled) return;
          setCachedTokens(code, language, lines);
          setResult({ code, language, lines });
        })
        .catch(() => {
          if (!cancelled) setResult({ code, language, lines: [] });
        });
    }, growing ? HIGHLIGHT_DEBOUNCE_MS : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, enabled, language]);

  if (!enabled) return null;
  if (result?.language === language && result.code === code) return result.lines;
  if (result?.language === language && code.startsWith(result.code)) {
    return result.lines;
  }
  return null;
}

export function AgentCodeLine({
  code,
  tokens,
  className,
}: AgentCodeLineProps) {
  return (
    <span className={className}>
      {tokens
        ? tokens.map((token) => (
            <span
              key={`${token.offset}-${token.content}`}
              className={codeTokenClass(token.light, token.dark)}
            >
              {token.content}
            </span>
          ))
        : code}
    </span>
  );
}

export function AgentCode({
  code,
  language = "bash",
  highlight = true,
  className,
}: AgentCodeProps) {
  const tokens = useAgentCodeTokens(code, language, highlight);
  const lines = useMemo(() => {
    let offset = 0;
    return code.split("\n").map((content) => {
      const line = { content, offset };
      offset += content.length + 1;
      return line;
    });
  }, [code]);

  return (
    <pre
      className={cn(
        "m-0 overflow-x-auto whitespace-pre font-mono text-xs leading-5 text-foreground/85",
        className,
      )}
    >
      <code>
        {lines.map((line, index) => (
          <Fragment key={line.offset}>
            <AgentCodeLine code={line.content} tokens={tokens?.[index]} />
            {index < lines.length - 1 ? "\n" : null}
          </Fragment>
        ))}
      </code>
    </pre>
  );
}
