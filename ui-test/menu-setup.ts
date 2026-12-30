import { startAppMenu } from "@/lib/app-menu-start";
import { setNativeMenus } from "@/lib/native-menu-mode";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

export function setupMenu(params: URLSearchParams) {
  useWorkspacePrefs.setState({ shellLayout: params.get("layout") === "rail" ? "rail" : "focus" });
  setNativeMenus(params.get("menu") === "native");
  void startAppMenu();
}
