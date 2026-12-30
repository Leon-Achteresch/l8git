import { Ellipsis } from "lucide-react";
import { useEffect, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { deferredDialog } from "@/components/ui/deferred-dialog";
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAppMenuDialogs } from "@/lib/app-menu-dialogs";
import { nativeMenusEnabled } from "@/lib/native-menu-mode";

const ActivityDialog = deferredDialog(() => import("@/components/app/activity-dialog").then((m) => m.ActivityDialog));

async function openNativeMenu(button: HTMLElement) {
  const [{ readAppMenu }, { popupNativeMenu }] = await Promise.all([import("@/lib/app-menu"), import("@/lib/native-menu")]);
  const { left, bottom } = button.getBoundingClientRect();
  const picked = await popupNativeMenu(readAppMenu("button"), { x: left, y: bottom + 4 });
  picked?.run();
}

function ActivityHost() {
  const { activityOpen, setActivityOpen } = useAppMenuDialogs();
  useEffect(() => {
    useAppMenuDialogs.setState({ mounted: true });
    return () => useAppMenuDialogs.setState({ mounted: false, activityOpen: false });
  }, []);
  return <ActivityDialog open={activityOpen} onOpenChange={setActivityOpen} />;
}

export function AppMenuButton() {
  const { t } = useTranslation();
  const [native, setNative] = useState(nativeMenusEnabled);
  const [open, setOpen] = useState(false);
  const [Dropdown, setDropdown] = useState<ComponentType | null>(null);
  const label = t("appMenu.open");
  const loadDropdown = () =>
    void import("@/components/app/native-menu-dropdown").then((m) => setDropdown(() => m.AppMenuDropdown));
  const changeOpen = (next: boolean) => {
    if (next) loadDropdown();
    setOpen(next);
  };
  const showDropdown = (error: unknown) => {
    console.error("[l8git] Native menu failed", error);
    setNative(false);
    changeOpen(true);
  };
  const button = (
    <Button
      variant="ghost"
      size="icon"
      className="size-7"
      aria-label={label}
      aria-haspopup="menu"
      title={label}
      onPointerEnter={native ? undefined : loadDropdown}
      onFocus={native ? undefined : loadDropdown}
      onClick={native ? (event) => void openNativeMenu(event.currentTarget).catch(showDropdown) : undefined}
    >
      <Ellipsis className="size-4" />
    </Button>
  );
  return (
    <>
      {native ? button : (
        <DropdownMenu open={open} onOpenChange={changeOpen}>
          <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
          {open && Dropdown && <Dropdown />}
        </DropdownMenu>
      )}
      <ActivityHost />
    </>
  );
}
