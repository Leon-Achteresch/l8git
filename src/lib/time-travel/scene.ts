import { layoutTiles, type Rect } from "@/lib/change-workflow-ui/map-layout";
import { baseName, type TravelDir, type TravelModel } from "@/lib/time-travel/model";

export type ColorMode = "heat" | "author";
export type SceneTheme = { background: string; tile: string; accent: string; text: string; muted: string; dark: boolean };

type TileContent = { dir: TravelDir; file: number; name: string; count: number; heat: number; author: number; frame: boolean };
export type Tile = Rect & TileContent & { goal: Rect; flash: number; pass: number };

const MIN_TILE_AREA = 90;
const ROUNDED_FROM = 12;
const FOLDER_WEIGHT = 0.8;
const HEADER = 15;
const SETTLE_MS = 130;
const FLASH_MS = 900;

export function authorColor(author: number, dark: boolean): string {
  return `hsl(${Math.round((author * 137.508 + 210) % 360)} 62% ${dark ? 64 : 44}%)`;
}

const centre = (r: Rect): Rect => ({ x: r.x + r.w / 2, y: r.y + r.h / 2, w: 0, h: 0 });
const blockKey = (dir: TravelDir) => -(dir.id * 2 + 1);
const frameKey = (dir: TravelDir) => -(dir.id * 2 + 2);

export class TravelScene {
  readonly tiles = new Map<number, Tile>();
  private readonly groupSize = new Map<TravelDir, number>();
  private pass = 0;
  private peak = 1;

  constructor(
    private readonly model: TravelModel,
    public animate: boolean,
  ) {}

  relayout(width: number, height: number) {
    this.pass++;
    this.groupSize.clear();
    this.peak = Math.max(4, this.model.hotspots(1)[0]?.count ?? 0);
    if (this.model.root.live > 0) this.expand(this.model.root, { x: 0, y: 0, w: width, h: height });
    for (const [key, tile] of this.tiles) {
      if (tile.pass === this.pass) continue;
      if (this.animate) tile.goal = centre(tile);
      else this.tiles.delete(key);
    }
  }

  flash(files: readonly number[]) {
    for (const file of files) {
      const home = this.model.dirOf[file];
      const size = this.groupSize.get(home);
      let tile = size ? this.tiles.get(home.files[Math.floor(this.model.slotOf[file] / size) * size]) : undefined;
      for (let dir: TravelDir | null = home; !tile && dir; dir = dir.parent) tile = this.tiles.get(blockKey(dir));
      if (tile) tile.flash = FLASH_MS;
    }
  }

  advance(ms: number): boolean {
    const ease = this.animate ? 1 - Math.exp(-ms / SETTLE_MS) : 1;
    let moving = false;
    for (const [key, tile] of this.tiles) {
      const { goal } = tile;
      let rest = 0;
      for (const side of ["x", "y", "w", "h"] as const) {
        const gap = goal[side] - tile[side];
        if (Math.abs(gap) < 0.3) tile[side] = goal[side];
        else {
          tile[side] += gap * ease;
          rest++;
        }
      }
      if (tile.flash > 0) {
        tile.flash = Math.max(0, tile.flash - ms);
        rest++;
      }
      if (rest) moving = true;
      else if (tile.pass !== this.pass) this.tiles.delete(key);
    }
    return moving;
  }

  hit(x: number, y: number): Tile | null {
    for (const tile of this.tiles.values()) {
      const { goal } = tile;
      if (!tile.frame && tile.pass === this.pass && x >= goal.x && x < goal.x + goal.w && y >= goal.y && y < goal.y + goal.h) return tile;
    }
    return null;
  }

  draw(ctx: CanvasRenderingContext2D, width: number, height: number, mode: ColorMode, theme: SceneTheme) {
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, width, height);
    const scale = Math.log1p(this.peak);
    const labels: Tile[] = [];
    for (const tile of this.tiles.values()) {
      if (tile.frame) {
        labels.push(tile);
        continue;
      }
      const w = tile.w - 1;
      const h = tile.h - 1;
      if (w <= 0 || h <= 0) continue;
      const { heat: changes, author } = tile;
      const rounded = w >= ROUNDED_FROM && h >= ROUNDED_FROM && "roundRect" in ctx;
      if (rounded) {
        ctx.beginPath();
        ctx.roundRect(tile.x, tile.y, w, h, 3);
      }
      const fill = () => (rounded ? ctx.fill() : ctx.fillRect(tile.x, tile.y, w, h));
      ctx.fillStyle = theme.tile;
      fill();
      if (mode === "author" ? author >= 0 : changes > 0) {
        ctx.globalAlpha = mode === "author" ? 0.75 : 0.12 + 0.88 * Math.min(1, Math.log1p(changes) / scale);
        ctx.fillStyle = mode === "author" ? authorColor(author, theme.dark) : theme.accent;
        fill();
        ctx.globalAlpha = 1;
      }
      if (tile.flash > 0) {
        ctx.globalAlpha = this.animate ? tile.flash / FLASH_MS : 1;
        ctx.strokeStyle = theme.text;
        ctx.lineWidth = 2;
        if (rounded) ctx.stroke();
        else ctx.strokeRect(tile.x, tile.y, w, h);
        ctx.globalAlpha = 1;
      }
    }
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    for (const tile of this.tiles.values()) {
      if (tile.frame || tile.flash <= 0 || tile.w < 60 || tile.h < 18) continue;
      this.label(ctx, tile.name, tile, tile.y + 9, theme.text, "500 11px", theme.background);
    }
    for (const tile of labels) {
      if (tile.w > 34 && tile.h > HEADER) this.label(ctx, tile.name, tile, tile.y + HEADER / 2, theme.muted, "500 10px");
    }
  }

  private label(ctx: CanvasRenderingContext2D, text: string, box: Rect, y: number, color: string, font: string, halo?: string) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w - 2, box.h);
    ctx.clip();
    ctx.font = `${font} "Geist Variable", system-ui, sans-serif`;
    if (halo) {
      ctx.strokeStyle = halo;
      ctx.lineWidth = 3;
      ctx.strokeText(text, box.x + 4, y);
    }
    ctx.fillStyle = color;
    ctx.fillText(text, box.x + 4, y);
    ctx.restore();
  }

  private expand(dir: TravelDir, rect: Rect) {
    const { live, heat, lastAuthor, history } = this.model;
    const area = rect.w * rect.h;
    const items: { item: TravelDir | TileContent; key: number; weight: number }[] = [];
    let total = 0;
    let loose = dir.live;
    for (const child of dir.dirs) {
      if (child.live === 0) continue;
      const weight = child.live ** FOLDER_WEIGHT;
      items.push({ item: child, key: 0, weight });
      total += weight;
      loose -= child.live;
    }
    if (items.length * MIN_TILE_AREA > area) {
      this.place(blockKey(dir), this.block(dir), rect);
      return;
    }
    if (loose > 0) {
      const looseWeight = loose ** FOLDER_WEIGHT;
      const areaPerFile = (area * looseWeight) / (total + looseWeight) / loose;
      const size = areaPerFile >= MIN_TILE_AREA ? 1 : 2 ** Math.ceil(Math.log2(MIN_TILE_AREA / areaPerFile));
      this.groupSize.set(dir, size);
      const groups: typeof items = [];
      for (let start = 0; start < dir.files.length; start += size) {
        let count = 0;
        let hottest = -1;
        for (let slot = start; slot < Math.min(start + size, dir.files.length); slot++) {
          const file = dir.files[slot];
          if (!live[file]) continue;
          count++;
          if (hottest < 0 || heat[file] > heat[hottest]) hottest = file;
        }
        if (count === 0) continue;
        groups.push({
          item: { dir, file: hottest, name: baseName(history.paths[hottest]), count, heat: heat[hottest], author: lastAuthor[hottest], frame: false },
          key: dir.files[start],
          weight: 1,
        });
      }
      for (const group of groups) items.push({ ...group, weight: looseWeight / groups.length });
    }
    for (const { item: entry, rect: tile } of layoutTiles(items.map((item) => ({ item, weight: item.weight })), rect)) {
      const { item, key } = entry;
      if ("frame" in item) {
        this.place(key, item, tile);
        continue;
      }
      if (tile.w * tile.h < MIN_TILE_AREA * 2) {
        this.place(blockKey(item), this.block(item), tile);
        continue;
      }
      if (tile.w <= 34 || tile.h <= HEADER * 2) {
        this.expand(item, tile);
        continue;
      }
      this.place(frameKey(item), { ...this.block(item), frame: true }, tile);
      this.expand(item, { x: tile.x + 1, y: tile.y + HEADER, w: tile.w - 3, h: tile.h - HEADER - 2 });
    }
  }

  private block(dir: TravelDir): TileContent {
    return { dir, file: -1, name: dir.name, count: dir.live, heat: dir.heat / Math.max(1, dir.live), author: -1, frame: false };
  }

  private place(key: number, content: TileContent, goal: Rect) {
    const known = this.tiles.get(key);
    if (known) {
      Object.assign(known, content, { goal, pass: this.pass });
      return;
    }
    this.tiles.set(key, { ...(this.animate ? centre(goal) : goal), ...content, goal, flash: 0, pass: this.pass });
  }
}
