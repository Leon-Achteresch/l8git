import { startAppMenu } from "@/lib/app-menu-start";
import { setNativeMenus } from "@/lib/native-menu-mode";

export function setupMenu(params: URLSearchParams) {
  setNativeMenus(params.get("menu") === "native");
  void startAppMenu();
}
