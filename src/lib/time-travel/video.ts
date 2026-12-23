import { TravelModel, type TravelHistory } from "@/lib/time-travel/model";
import { TravelScene, authorColor, type ColorMode, type SceneTheme } from "@/lib/time-travel/scene";

export const VIDEO_WIDTH = 1280;
export const VIDEO_HEIGHT = 720;
export const VIDEO_TOO_LARGE = "__TIME_TRAVEL_VIDEO_TOO_LARGE__";
const FOOTER = 72;
const FRAME_RATE = 30;
const BITS_PER_SECOND = 4_000_000;
const MAX_BYTES = 60 * 1024 * 1024;
const FORMATS = ["video/mp4;codecs=avc1.42E01F", "video/mp4", "video/webm;codecs=vp9", "video/webm"];

export function videoFormat(): string | null {
  if (typeof MediaRecorder === "undefined" || typeof HTMLCanvasElement.prototype.captureStream !== "function") return null;
  return FORMATS.find((type) => MediaRecorder.isTypeSupported(type)) ?? null;
}

export const videoSeconds = (commits: number) => Math.min(30, Math.max(8, commits * 0.5));

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function recordVideo(options: {
  history: TravelHistory;
  title: string;
  mode: ColorMode;
  theme: SceneTheme;
  animate: boolean;
  formatDate: (seconds: number) => string;
  signal: AbortSignal;
  onProgress: (share: number) => void;
}): Promise<{ base64: string; type: string; extension: string }> {
  const { history, theme, signal } = options;
  const mimeType = videoFormat();
  if (!mimeType) throw new Error("Video recording is not supported");
  const canvas = document.createElement("canvas");
  canvas.width = VIDEO_WIDTH;
  canvas.height = VIDEO_HEIGHT;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas is not available");
  const model = new TravelModel(history);
  model.seek(-1);
  const scene = new TravelScene(model, options.animate);
  const sceneHeight = VIDEO_HEIGHT - FOOTER;
  const last = history.commits.length - 1;

  const paint = () => {
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
    scene.draw(ctx, VIDEO_WIDTH, sceneHeight, options.mode, theme);
    const commit = history.commits[Math.max(0, model.index)];
    const author = history.authors[commit.author];
    const top = sceneHeight;
    ctx.fillStyle = theme.tile;
    ctx.fillRect(0, top, VIDEO_WIDTH, 3);
    ctx.fillStyle = theme.accent;
    ctx.fillRect(0, top, VIDEO_WIDTH * ((model.index + 1) / history.commits.length), 3);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = theme.text;
    ctx.font = '600 20px "Geist Variable", system-ui, sans-serif';
    ctx.fillText(`${options.formatDate(commit.ts)}  ·  ${commit.hash.slice(0, 7)}`, 20, top + 25, 500);
    ctx.textAlign = "right";
    ctx.fillText(options.title, VIDEO_WIDTH - 20, top + 25, 500);
    ctx.textAlign = "left";
    ctx.fillStyle = authorColor(commit.author, theme.dark);
    ctx.beginPath();
    ctx.arc(27, top + 52, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = theme.muted;
    ctx.font = '400 16px "Geist Variable", system-ui, sans-serif';
    const line = `${author}  ·  ${commit.subject}`;
    ctx.fillText(line.length > 140 ? `${line.slice(0, 140)}…` : line, 42, top + 53, VIDEO_WIDTH - 62);
  };

  scene.relayout(VIDEO_WIDTH, sceneHeight);
  scene.advance(0);
  paint();
  const stream = canvas.captureStream(FRAME_RATE);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: BITS_PER_SECOND });
  const chunks: Blob[] = [];
  let bytes = 0;
  let frame = 0;
  let settle: ((error?: unknown) => void) | null = null;
  const finished = new Promise<void>((resolve, reject) => {
    settle = (error) => (error ? reject(error) : resolve());
  });
  const abort = () => settle?.(signal.reason ?? new DOMException("Aborted", "AbortError"));
  const pauseWhenHidden = () => {
    if (document.hidden && recorder.state === "recording") recorder.pause();
    else if (!document.hidden && recorder.state === "paused") recorder.resume();
  };
  recorder.ondataavailable = (event) => {
    bytes += event.data.size;
    if (bytes > MAX_BYTES) settle?.(new Error(VIDEO_TOO_LARGE));
    else chunks.push(event.data);
  };
  recorder.onerror = (event) => settle?.((event as ErrorEvent).error ?? new Error("Video recording failed"));
  recorder.onstop = () => settle?.();
  signal.addEventListener("abort", abort, { once: true });
  document.addEventListener("visibilitychange", pauseWhenHidden);

  try {
    signal.throwIfAborted();
    recorder.start(1000);
    pauseWhenHidden();
    const duration = videoSeconds(history.commits.length) * 1000;
    let elapsed = 0;
    let before = performance.now();
    let laidOutAt = 0;
    let dirty = false;
    const step = (now: number) => {
      const passed = Math.min(100, Math.max(0, now - before));
      before = now;
      elapsed += passed;
      const share = Math.min(1, elapsed / duration);
      const touched = model.seek(Math.floor(share * (last + 1)) - (share < 1 ? 0 : 1));
      if (touched.length) dirty = true;
      if (dirty && now - laidOutAt > 100) {
        scene.relayout(VIDEO_WIDTH, sceneHeight);
        laidOutAt = now;
        dirty = false;
      }
      scene.flash(touched);
      scene.advance(passed);
      paint();
      options.onProgress(share);
      if (elapsed > duration + 1200) {
        if (recorder.state !== "inactive") recorder.stop();
      } else frame = requestAnimationFrame(tick);
    };
    const tick = (now: number) => {
      try {
        step(now);
      } catch (error) {
        settle?.(error);
      }
    };
    frame = requestAnimationFrame(tick);
    await finished;
    const type = recorder.mimeType || mimeType;
    return { base64: await toBase64(new Blob(chunks, { type })), type, extension: type.includes("mp4") ? "mp4" : "webm" };
  } finally {
    cancelAnimationFrame(frame);
    signal.removeEventListener("abort", abort);
    document.removeEventListener("visibilitychange", pauseWhenHidden);
    recorder.ondataavailable = null;
    if (recorder.state !== "inactive") recorder.stop();
    for (const track of stream.getTracks()) track.stop();
  }
}
