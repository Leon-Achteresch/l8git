import type { ReactNode } from "react";

import { fuzzyMatch, type FuzzyMatch } from "./fuzzy";

export type PaletteOption = {
  id: string;
  label: string;
  detail?: string;
  hint?: string;
  icon?: ReactNode;
  keywords?: string;
  danger?: boolean;
};

export type PaletteStep =
  | {
      kind: "pick";
      title: string;
      placeholder: string;
      options: PaletteOption[];
      empty?: string;
      create?: (query: string) => PaletteOption | null;
    }
  | {
      kind: "input";
      title: string;
      placeholder: string;
      initial?: string | (() => Promise<string>);
      allowEmpty?: boolean;
      submitLabel: (value: string) => string;
      validate?: (value: string) => string | null;
    }
  | {
      kind: "confirm";
      title: string;
      message: string;
      confirmLabel: string;
    };

export type PaletteFlow = {
  id: string;
  title: string;
  step: (args: string[]) => PaletteStep | null;
  run: (args: string[], alt: boolean) => void | Promise<void>;
  altLabel?: string;
  inlineArgs?: boolean;
  keywords?: string;
  alias?: string;
};

export const CONFIRM_YES = "__confirm__";
export const CONFIRM_NO = "__cancel__";

export type RankedOption = { option: PaletteOption; match: FuzzyMatch };

export function rankOptions(query: string, options: readonly PaletteOption[]): RankedOption[] {
  const q = query.trim();
  if (!q) return options.map(option => ({ option, match: { score: 0, positions: [] } }));
  const ranked: RankedOption[] = [];
  for (const option of options) {
    const label = fuzzyMatch(q, option.label);
    const extra = label ? null : option.keywords ? fuzzyMatch(q, option.keywords) : null;
    if (label) ranked.push({ option, match: label });
    else if (extra) ranked.push({ option, match: { score: extra.score - 20, positions: [] } });
  }
  return ranked.sort((a, b) => b.match.score - a.match.score);
}

function bestCommandMatch(part: string, flow: PaletteFlow): FuzzyMatch | null {
  const threshold = part.replace(/\s+/g, "").length * 3;
  const candidates = [flow.title, ...(flow.alias ? [flow.alias] : []), ...(flow.keywords?.split(/\s+/) ?? [])]
    .map(text => fuzzyMatch(part, text))
    .filter((match): match is FuzzyMatch => !!match && match.score >= threshold);
  return candidates.sort((a, b) => b.score - a.score)[0] ?? null;
}

export type InlineArgMatch = {
  flow: PaletteFlow;
  option: PaletteOption;
  score: number;
  argPositions: number[];
};

export function inlineArgMatches(
  query: string,
  flows: readonly PaletteFlow[],
  limit = 6,
): InlineArgMatch[] {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return [];
  const whole = tokens.join(" ");
  const namesCommand = (flow: PaletteFlow) =>
    [flow.title, flow.alias].some(name => name && (fuzzyMatch(whole, name)?.score ?? 0) >= whole.replace(/\s+/g, "").length * 3);
  const best = new Map<string, InlineArgMatch>();
  for (const flow of flows) {
    if (!flow.inlineArgs) continue;
    const splits = [];
    for (let split = 1; split < tokens.length; split++) {
      const command = bestCommandMatch(tokens.slice(0, split).join(" "), flow);
      if (command) splits.push({ command, argPart: tokens.slice(split).join(" ") });
    }
    if (splits.length === 0 || namesCommand(flow)) continue;
    const step = flow.step([]);
    if (step?.kind !== "pick") continue;
    for (const { command, argPart } of splits) {
      for (const { option, match } of rankOptions(argPart, step.options).slice(0, 3)) {
        const key = `${flow.id}\u0000${option.id}`;
        const score = command.score + match.score;
        const previous = best.get(key);
        if (!previous || previous.score < score) {
          best.set(key, { flow, option, score, argPositions: match.positions });
        }
      }
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
