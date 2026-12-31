import { describe, expect, it } from "vitest";
import { TravelModel, changeFile, changeKind, type TravelHistory } from "./model";
import { TravelScene } from "./scene";
import { videoSeconds } from "./video";

const M = 0;
const A = 1;
const D = 2;
const change = (file: number, kind: number) => file * 4 + kind;

const history: TravelHistory = {
  paths: ["a.ts", "src/b.ts", "src/deep/c.ts", "old.ts"],
  files: [0, 2],
  authors: ["Ada", "Bo"],
  truncated: true,
  commits: [
    { hash: "1", ts: 10, author: 0, subject: "one", changes: [change(1, A)] },
    { hash: "2", ts: 20, author: 1, subject: "two", changes: [change(1, M), change(3, D)] },
    { hash: "3", ts: 30, author: 0, subject: "three", changes: [change(0, M), change(2, A), change(1, D)] },
  ],
};

const livePaths = (model: TravelModel) => history.paths.filter((_, file) => model.live[file]);
const snapshot = (model: TravelModel) => ({
  live: [...model.live],
  heat: [...model.heat],
  author: [...model.lastAuthor],
  commits: [...model.authorCommits],
  files: model.fileCount,
  rootHeat: model.root.heat,
});

describe("TravelModel", () => {
  it("decodes changes", () => {
    expect([changeFile(change(7, D)), changeKind(change(7, D)), changeKind(change(7, A)), changeKind(change(7, M))]).toEqual([7, "D", "A", "M"]);
  });

  it("rebuilds the tree before the loaded window and at every commit", () => {
    const model = new TravelModel(history);
    expect(livePaths(model)).toEqual(["a.ts", "src/deep/c.ts"]);
    model.seek(-1);
    expect(livePaths(model)).toEqual(["a.ts", "old.ts"]);
    expect([...model.heat]).toEqual([0, 0, 0, 0]);
    model.seek(0);
    expect(livePaths(model)).toEqual(["a.ts", "src/b.ts", "old.ts"]);
    model.seek(1);
    expect(livePaths(model)).toEqual(["a.ts", "src/b.ts"]);
  });

  it("reaches the same state forward, backward and by jumping", () => {
    const forward = new TravelModel(history);
    forward.seek(-1);
    const states = [-1, 0, 1, 2].map((index) => {
      forward.seek(index);
      return snapshot(forward);
    });
    for (const index of [1, -1, 2, 0, 2, 1, 0, -1]) {
      forward.seek(index);
      expect(snapshot(forward)).toEqual(states[index + 1]);
    }
    forward.seek(99);
    expect(forward.index).toBe(2);
  });

  it("ranks only existing files and active authors", () => {
    const model = new TravelModel(history);
    model.seek(1);
    expect(model.hotspots(5)).toEqual([{ file: 1, count: 2 }]);
    expect(model.topAuthors(5)).toEqual([{ author: 0, commits: 1 }, { author: 1, commits: 1 }]);
    model.seek(2);
    expect(model.hotspots(1)).toEqual([{ file: 0, count: 1 }]);
    expect(model.topAuthors(1)).toEqual([{ author: 0, commits: 2 }]);
  });
});

describe("TravelScene", () => {
  it("names the living file of a group, not its deleted neighbour", () => {
    const paths = Array.from({ length: 40_000 }, (_, i) => `f${String(i).padStart(5, "0")}`);
    const alive = paths.map((_, i) => i).filter((i) => i > 1_000 || i === 1);
    const model = new TravelModel({ paths, files: alive, authors: ["Ada"], truncated: true, commits: [{ hash: "1", ts: 1, author: 0, subject: "", changes: [] }] });
    const scene = new TravelScene(model, false);
    scene.relayout(1000, 700);
    expect(scene.tiles.get(0)).toMatchObject({ file: 1, name: "f00001", count: 1 });
  });

  it("shows exactly the live files and lets removed ones shrink away", () => {
    const model = new TravelModel(history);
    const scene = new TravelScene(model, true);
    const visible = () => [...scene.tiles.keys()].filter((key) => key >= 0).sort();
    scene.relayout(800, 600);
    scene.flash([0]);
    while (scene.advance(50));
    expect(visible()).toEqual([0, 2]);
    model.seek(1);
    scene.relayout(800, 600);
    expect(visible()).toEqual([0, 1, 2]);
    const before = scene.tiles.get(2)?.w ?? 0;
    scene.advance(50);
    expect(scene.tiles.get(2)?.w).toBeLessThan(before);
    while (scene.advance(50));
    expect(visible()).toEqual([0, 1]);
    const kept = scene.tiles.get(0);
    expect(kept && scene.hit(kept.x + kept.w / 2, kept.y + kept.h / 2)?.file).toBe(0);
    expect(scene.hit(900, 900)).toBeNull();
  });

  it("jumps without motion when animation is off", () => {
    const model = new TravelModel(history);
    const scene = new TravelScene(model, false);
    scene.relayout(800, 600);
    expect(scene.advance(0)).toBe(false);
    model.seek(1);
    scene.relayout(800, 600);
    expect(scene.advance(0)).toBe(false);
    expect([...scene.tiles.keys()].filter((key) => key >= 0).sort()).toEqual([0, 1]);
  });

  it("groups crowded files so every file is counted and the tile count stays bounded", () => {
    const count = 60_000;
    const paths = Array.from({ length: count }, (_, i) => (i < 30_000 ? `flat-${i}` : `pkg/${i % 50}/file-${i}`));
    const model = new TravelModel({ paths, files: paths.map((_, i) => i), authors: ["Ada"], truncated: false, commits: [{ hash: "1", ts: 1, author: 0, subject: "", changes: [] }] });
    const scene = new TravelScene(model, false);
    scene.relayout(1000, 700);
    expect(model.fileCount).toBe(count);
    const tiles = [...scene.tiles.values()].filter((tile) => !tile.frame);
    expect(tiles.length).toBeLessThan((1000 * 700) / 45);
    expect(tiles.length).toBeGreaterThan(1_000);
    expect(tiles.reduce((sum, tile) => sum + tile.count, 0)).toBe(count);
    scene.flash([0, 59_999]);
    expect(tiles.filter((tile) => tile.flash > 0)).toHaveLength(2);
  });
});

it("keeps videos between 8 and 30 seconds", () => {
  expect([1, 30, 10_000].map(videoSeconds)).toEqual([8, 15, 30]);
});
