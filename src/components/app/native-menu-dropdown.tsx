import { formatForDisplay, type HotkeyChord } from "@tanstack/react-hotkeys";
import { useRef, useState } from "react";

import {
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { readAppMenu, type MenuEntry } from "@/lib/app-menu";
import type { MenuPick } from "@/lib/native-menu";

function MenuEntries({ entries, onPick }: { entries: readonly MenuEntry[]; onPick: (entry: MenuPick) => void }) {
  const inset = entries.some((entry) => entry.kind === "item" && entry.checked !== undefined) || undefined;
  return entries.map((entry, index) => {
    if (entry.kind === "separator") return <DropdownMenuSeparator key={index} />;
    if (entry.kind === "label" || entry.kind === "native") {
      return <DropdownMenuLabel key={index} inset={inset}>{entry.label}</DropdownMenuLabel>;
    }
    if (entry.kind === "submenu") {
      return (
        <DropdownMenuSub key={entry.id}>
          <DropdownMenuSubTrigger inset={inset} disabled={!entry.enabled}>{entry.label}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <MenuEntries entries={entry.items} onPick={onPick} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      );
    }
    const content = (
      <>
        <span className="truncate">{entry.label}</span>
        {entry.chord && <DropdownMenuShortcut>{formatForDisplay(entry.chord as HotkeyChord)}</DropdownMenuShortcut>}
      </>
    );
    const props = { disabled: !entry.enabled, onSelect: () => onPick(entry) };
    return entry.checked === undefined ? (
      <DropdownMenuItem key={entry.id} inset={inset} {...props}>{content}</DropdownMenuItem>
    ) : (
      <DropdownMenuCheckboxItem key={entry.id} checked={entry.checked} {...props}>{content}</DropdownMenuCheckboxItem>
    );
  });
}

export function AppMenuDropdown() {
  const [entries] = useState(() => readAppMenu("button"));
  const picked = useRef<MenuPick | null>(null);
  return (
    <DropdownMenuContent
      align="end"
      onCloseAutoFocus={() => {
        setTimeout(() => picked.current?.run());
      }}
    >
      <MenuEntries
        entries={entries}
        onPick={(entry) => {
          picked.current = entry;
        }}
      />
    </DropdownMenuContent>
  );
}
