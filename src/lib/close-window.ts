import { getCurrentWindow } from "@tauri-apps/api/window";

const SAVE_LIMIT_MS = 300;

export async function closeWindow() {
  const saved = import("@/lib/startup-memory").then((memory) => memory.saveLastView());
  const limit = new Promise<void>((resolve) => setTimeout(resolve, SAVE_LIMIT_MS));
  await Promise.race([saved, limit]).catch(() => {});
  await getCurrentWindow().close();
}
