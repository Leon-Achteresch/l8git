import { describe, expect, it } from "vitest";

import { brickColumn } from "@/components/dashboard/brick-bar-chart";
import { heatmapLevelPaths } from "@/components/dashboard/calendar-heatmap";
import { roundedRectPath } from "@/components/dashboard/chart-paths";

const shapes = (path: string) => path.split("z").length - 1;

describe("roundedRectPath", () => {
  it("traces a closed rounded rectangle from its top edge", () => {
    expect(roundedRectPath(10, 20, 11, 4, 1.5)).toBe(
      "M11.5 20h8a1.5 1.5 0 0 1 1.5 1.5v1a1.5 1.5 0 0 1 -1.5 1.5h-8a1.5 1.5 0 0 1 -1.5 -1.5v-1a1.5 1.5 0 0 1 1.5 -1.5z",
    );
  });
});

describe("brickColumn", () => {
  const column = (primary: number, secondary: number) =>
    brickColumn({ key: "k", label: "l", primary, secondary }, 40, 10, 120, 20, 100);

  it("stacks secondary bricks on top of primary bricks", () => {
    const { primary, secondary } = column(50, 25);
    expect(shapes(primary)).toBe(10);
    expect(shapes(secondary)).toBe(5);
    expect(primary.startsWith("M41.5 116h")).toBe(true);
    expect(secondary.startsWith("M41.5 56h")).toBe(true);
  });

  it("shows at least one brick for any activity and none without it", () => {
    expect(shapes(column(1, 0).primary)).toBe(1);
    expect(shapes(column(0, 1).secondary)).toBe(1);
    expect(column(0, 0)).toEqual({ primary: "", secondary: "" });
  });
});

describe("heatmapLevelPaths", () => {
  it("groups the days of all weeks into one path per level", () => {
    const day = (count: number) => ({ date: `2026-01-${count}`, count });
    const paths = heatmapLevelPaths([[null, day(0), day(1)], [day(10), day(10), null]], 10);
    expect(paths.map(shapes)).toEqual([1, 1, 0, 0, 2]);
    expect(paths[4]).toBe(roundedRectPath(44, 18, 11, 11, 2.5) + roundedRectPath(44, 32, 11, 11, 2.5));
  });
});
