import { getCurrentWindow } from "@tauri-apps/api/window";

export function focusMainWindow() {
  const window = getCurrentWindow();
  void window.unminimize().catch(() => {});
  void window.show().catch(() => {});
  void window.setFocus().catch(() => {});
}
