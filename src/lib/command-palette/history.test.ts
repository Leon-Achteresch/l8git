import { describe, expect, it } from "vitest";

import { PALETTE_HISTORY_LIMIT, pushRecent, recencyBonus } from "./history";

describe("palette history", () => {
  it("moves a used command to the front without duplicates", () => {
    expect(pushRecent(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
    expect(pushRecent([], "x")).toEqual(["x"]);
  });

  it("caps the list", () => {
    const many = Array.from({ length: PALETTE_HISTORY_LIMIT }, (_, i) => `cmd-${i}`);
    const next = pushRecent(many, "new");
    expect(next).toHaveLength(PALETTE_HISTORY_LIMIT);
    expect(next[0]).toBe("new");
    expect(next).not.toContain(`cmd-${PALETTE_HISTORY_LIMIT - 1}`);
  });

  it("boosts recent commands more than older ones and ignores unused ones", () => {
    const recent = ["fresh", "older"];
    expect(recencyBonus(recent, "fresh")).toBeGreaterThan(recencyBonus(recent, "older"));
    expect(recencyBonus(recent, "unused")).toBe(0);
    expect(recencyBonus(Array.from({ length: 20 }, (_, i) => `c${i}`), "c19")).toBe(1);
  });
});
