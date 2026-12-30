import { GitBranch, Trash2 } from "lucide-react";
import { useState } from "react";

import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

const TARGET = "w-56 rounded border p-3 text-left text-sm data-[state=open]:bg-accent";

export default function NativeMenuScene() {
  const [log, setLog] = useState<string[]>([]);
  const [checked, setChecked] = useState(true);
  const [mode, setMode] = useState("merge");
  const [branches, setBranches] = useState<string[] | null>(null);
  const add = (entry: string) => setLog((entries) => [...entries, entry]);
  return (
    <div className="flex flex-col items-start gap-6 p-10">
      <ContextMenu onOpenChange={(open) => add(open ? "open" : "close")}>
        <ContextMenuTrigger asChild>
          <button type="button" className={TARGET}>Plain</button>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={() => add("focus")}>
          <ContextMenuLabel>Branch <strong>main</strong></ContextMenuLabel>
          <ContextMenuGroup>
            <ContextMenuItem onSelect={() => add("checkout")}>
              <GitBranch />
              <span>Checkout <code>main</code>, then pull</span>
              <ContextMenuShortcut>F5 · ⌘ R</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem disabled onSelect={() => add("merge")}>Fetch & merge</ContextMenuItem>
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuSub>
            <ContextMenuSubTrigger><span>Move</span><span>to</span></ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem onSelect={() => add("group")}>Group A</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuCheckboxItem checked={checked} onCheckedChange={setChecked}>Pinned</ContextMenuCheckboxItem>
          <ContextMenuRadioGroup value={mode} onValueChange={setMode}>
            <ContextMenuRadioItem value="merge">Merge</ContextMenuRadioItem>
            <ContextMenuRadioItem value="rebase">Rebase</ContextMenuRadioItem>
          </ContextMenuRadioGroup>
          <ContextMenuItem variant="destructive" onSelect={() => add("delete")}><Trash2 /> Delete</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <ContextMenu deferMount>
        <ContextMenuTrigger asChild>
          <button type="button" className={TARGET}>Keep open</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={(event) => { event.preventDefault(); add("kept"); }}>Stay</ContextMenuItem>
          <ContextMenuItem onSelect={() => add("done")}>Done</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button" className={TARGET}>Search field</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <input aria-label="Filter" className="w-full border px-2 text-sm" />
          <ContextMenuItem onSelect={() => add("found")}>Result</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button" className={TARGET}>Loaded submenu</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuSub onOpenChange={(open) => { if (open) setTimeout(() => setBranches(["topic"]), 50); }}>
            <ContextMenuSubTrigger>Branches</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {branches
                ? branches.map((branch) => <ContextMenuItem key={branch} onSelect={() => add(branch)}>{branch}</ContextMenuItem>)
                : <p className="px-2 text-xs">Loading</p>}
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>

      <output aria-label="Log">{log.join(" ")}</output>
      <output aria-label="Pinned">{String(checked)}</output>
      <output aria-label="Mode">{mode}</output>
    </div>
  );
}
