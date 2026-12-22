import { describe, expect, it } from "vitest";

import { codePieces } from "./diff-code-pieces";

const tokens = [
  { content: "const", offset: 0, light: "#111", dark: "#eee" },
  { content: "", offset: 5 },
  { content: " value", offset: 5 },
];

describe("codePieces", () => {
  it("keeps tokens whole and drops empty ones without word changes", () => {
    const plain = [
      { text: "const", light: "#111", dark: "#eee", changed: false },
      { text: " value", light: undefined, dark: undefined, changed: false },
    ];
    expect(codePieces(tokens, null)).toEqual(plain);
    expect(codePieces(tokens, [{ text: "const value", changed: false }])).toEqual(plain);
  });

  it("splits tokens at changed word boundaries", () => {
    expect(
      codePieces(tokens, [
        { text: "const va", changed: false },
        { text: "lu", changed: true },
        { text: "e", changed: false },
      ]).map(({ text, changed }) => [text, changed]),
    ).toEqual([["const", false], [" va", false], ["lu", true], ["e", false]]);
  });
});
