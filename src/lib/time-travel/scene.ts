import { layoutTiles, type Rect } from "@/lib/change-workflow-ui/map-layout";
import { baseName, type TravelDir, type TravelModel } from "@/lib/time-travel/model";

export type ColorMode = "heat" | "author";
export type SceneTheme = { background: string; tile: string; accent: string; text: string; muted: string; dark: boolean };

type Tile = Rect & { goal: Rect; file: number; dir: TravelDir | null; frame: boolean; flash: number; pass: number };

const MIN_TILE_AREA = 40;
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
  private pass = 0;
  private peak = 1;

  constructor(
    private readonly model: TravelModel,
    public animate: boolean,
  ) {}

  relayout(width: number, height: number) {
    this.pass++;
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
      let tile = this.tiles.get(file);
      for (let dir: TravelDir | null = this.model.dirOf[file]; !tile && dir; dir = dir.parent) tile = this.tiles.get(blockKey(dir));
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
      if (!tile.frame && tile.pass === this.pass && x >= tile.x && x < tile.x + tile.w && y >= tile.y && y < tile.y + tile.h) return tile;
    }
    return null;
  }

  draw(ctx: CanvasRenderingContext2D, width: number, height: number, mode: ColorMode, theme: SceneTheme) {
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, width, height);
    const { heat, lastAuthor, history } = this.model;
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
      const changes = tile.dir ? tile.dir.heat / Math.max(1, tile.dir.live) : heat[tile.file];
      const author = tile.dir ? -1 : lastAuthor[tile.file];
      const round = Math.min(3, w / 4, h / 4);
      const box = () => {
        ctx.beginPath();
        if (round >= 1) ctx.roundRect(tile.x, tile.y, w, h, round);
        else ctx.rect(tile.x, tile.y, w, h);
      };
      box();
      ctx.fillStyle = theme.tile;
      ctx.fill();
      if (mode === "author" ? author >= 0 : changes > 0) {
        ctx.globalAlpha = mode === "author" ? 0.75 : 0.12 + 0.88 * Math.min(1, Math.log1p(changes) / scale);
        ctx.fillStyle = mode === "author" ? authorColor(author, theme.dark) : theme.accent;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      if (tile.flash > 0) {
        ctx.globalAlpha = this.animate ? tile.flash / FLASH_MS : 1;
        ctx.strokeStyle = theme.text;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    for (const tile of this.tiles.values()) {
      if (tile.frame || tile.flash <= 0 || tile.w < 60 || tile.h < 18) continue;
      const name = tile.dir ? tile.dir.name : baseName(history.paths[tile.file]);
      this.label(ctx, name, tile, tile.y + 9, theme.text, "500 11px", theme.background);
    }
    for (const tile of labels) {
      if (tile.dir && tile.w > 34 && tile.h > HEADER) this.label(ctx, tile.dir.name, tile, tile.y + HEADER / 2, theme.muted, "500 10px");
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
    const { live } = this.model;
    const items: { item: TravelDir | number; weight: number }[] = [];
    for (const child of dir.dirs) if (child.live > 0) items.push({ item: child, weight: child.live });
    for (const file of dir.files) if (live[file]) items.push({ item: file, weight: 1 });
    if (items.length * MIN_TILE_AREA > rect.w * rect.h) {
      this.place(blockKey(dir), -1, dir, false, rect);
      return;
    }
    for (const { item, rect: tile } of layoutTiles(items, rect)) {
      if (typeof item === "number") {
        this.place(item, item, null, false, tile);
        continue;
      }
      if ((tile.w * tile.h) / item.live < MIN_TILE_AREA) {
        this.place(blockKey(item), -1, item, false, tile);
        continue;
      }
      const roomy = tile.w > 34 && tile.h > HEADER * 2;
      if (!roomy) {
        this.expand(item, tile);
        continue;
      }
      this.place(frameKey(item), -1, item, true, tile);
      this.expand(item, { x: tile.x + 1, y: tile.y + HEADER, w: tile.w - 3, h: tile.h - HEADER - 2 });
    }
  }

  private place(key: number, file: number, dir: TravelDir | null, frame: boolean, goal: Rect) {
    const known = this.tiles.get(key);
    if (known) {
      known.goal = goal;
      known.pass = this.pass;
      return;
    }
    this.tiles.set(key, { ...(this.animate ? centre(goal) : goal), goal, file, dir, frame, flash: 0, pass: this.pass });
  }
}
