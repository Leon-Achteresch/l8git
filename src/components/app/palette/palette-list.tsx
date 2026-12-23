import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { SearchIcon } from "lucide-react";

import { InputGroup, InputGroupAddon } from "@/components/ui/input-group";
import { optionId, stepOption, type OptionMove, type PaletteSelection } from "@/lib/command-palette/selection";
import { cn } from "@/lib/utils";

const ENABLED_OPTION = '[role="option"]:not([aria-disabled="true"])';

const ListContext = createContext<{ id: string; selection: PaletteSelection; onUserScroll: () => void } | null>(null);

function usePaletteList() {
  const context = use(ListContext);
  if (!context) throw new Error("Palette parts must be rendered inside PaletteRoot");
  return context;
}

function scrollToOption(row: HTMLElement) {
  if (!row.previousElementSibling) row.parentElement?.previousElementSibling?.scrollIntoView({ block: "nearest" });
  row.scrollIntoView({ block: "nearest" });
}

export function PaletteRoot({
  selection,
  results,
  reveal,
  onKeyDown,
  children,
}: {
  selection: PaletteSelection;
  results: string;
  reveal: () => boolean;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  const id = useId();
  const shownResults = useRef<string | null>(null);
  const lastScrollHeight = useRef(0);
  const keepSelectedVisible = useRef(false);
  const context = useMemo(() => ({
    id,
    selection,
    onUserScroll: () => { keepSelectedVisible.current = false; },
  }), [id, selection]);

  useLayoutEffect(() => {
    const list = document.getElementById(id);
    if (!list) return;
    const sameResults = shownResults.current === results;
    const wanted = selection.takePreferred() || (sameResults ? selection.get() : "");
    shownResults.current = results;
    if (wanted) {
      const current = document.getElementById(optionId(id, wanted));
      if (current) {
        selection.set(wanted);
        if (sameResults && keepSelectedVisible.current) {
          const scrollHeight = list.scrollHeight;
          if (lastScrollHeight.current !== scrollHeight) {
            lastScrollHeight.current = scrollHeight;
            scrollToOption(current);
          }
        }
        return;
      }
    }
    keepSelectedVisible.current = false;
    const first = list.querySelector<HTMLElement>(ENABLED_OPTION);
    selection.set(first?.dataset.value ?? "");
    if (list.dataset.scrolled) {
      delete list.dataset.scrolled;
      list.scrollTop = 0;
    }
    if (first && first !== list.querySelector('[role="option"]')) scrollToOption(first);
  });

  const go = (event: KeyboardEvent, move: OptionMove) => {
    event.preventDefault();
    const find = (step: OptionMove) => {
      const rows = [...(document.getElementById(id)?.querySelectorAll<HTMLElement>(ENABLED_OPTION) ?? [])];
      return stepOption(rows, rows.findIndex((row) => row.dataset.value === selection.get()), step);
    };
    if (move === "last") reveal();
    let target = find(move);
    if (!target && reveal()) target = find(move);
    if (!target && move === "nextGroup") target = find("next");
    if (!target && move === "previousGroup") target = find("previous");
    if (!target) return;
    keepSelectedVisible.current = true;
    selection.set(target.dataset.value ?? "");
    scrollToOption(target);
    lastScrollHeight.current = document.getElementById(id)?.scrollHeight ?? 0;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const next = event.metaKey ? "last" : event.altKey ? "nextGroup" : "next";
    const previous = event.metaKey ? "first" : event.altKey ? "previousGroup" : "previous";
    switch (event.key) {
      case "ArrowDown":
        go(event, next);
        break;
      case "ArrowUp":
        go(event, previous);
        break;
      case "Home":
        go(event, "first");
        break;
      case "End":
        go(event, "last");
        break;
      case "n":
      case "j":
        if (event.ctrlKey) go(event, next);
        break;
      case "p":
      case "k":
        if (event.ctrlKey) go(event, previous);
        break;
      case "Enter":
        event.preventDefault();
        document.getElementById(optionId(id, selection.get()))?.click();
    }
  };

  return (
    <ListContext value={context}>
      <div
        data-slot="command"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className="flex size-full min-h-0 flex-col overflow-hidden rounded-xl! bg-popover p-1 text-popover-foreground"
      >
        {children}
      </div>
    </ListContext>
  );
}

export function PaletteInput({ onValueChange, ...props }: Omit<ComponentProps<"input">, "onChange"> & { onValueChange: (value: string) => void }) {
  const { id, selection } = usePaletteList();
  const selected = useSyncExternalStore(selection.subscribe, selection.get);
  return (
    <div data-slot="command-input-wrapper" className="p-1 pb-0">
      <InputGroup className="h-10! rounded-lg! border-input/30 bg-input/30 shadow-none! *:data-[slot=input-group-addon]:pl-2!">
        <input
          {...props}
          cmdk-input=""
          data-slot="command-input"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded
          aria-controls={id}
          aria-activedescendant={selected ? optionId(id, selected) : undefined}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => onValueChange(event.target.value)}
          className="w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
        />
        <InputGroupAddon>
          <SearchIcon className="size-4 shrink-0 opacity-50" />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

export function PaletteList({ label, children }: { label: string; children: ReactNode }) {
  const { id, onUserScroll } = usePaletteList();
  return (
    <div
      id={id}
      data-slot="command-list"
      role="listbox"
      aria-label={label}
      tabIndex={-1}
      onWheel={onUserScroll}
      onPointerDown={onUserScroll}
      onMouseDown={(event) => event.preventDefault()}
      onScroll={(event) => {
        event.currentTarget.dataset.scrolled = "true";
      }}
      className="no-scrollbar flex-1 scroll-py-1 overflow-x-hidden overflow-y-auto outline-none [overflow-anchor:none]"
    >
      {children}
    </div>
  );
}

export function PaletteEmpty({ children }: { children: ReactNode }) {
  return <div data-slot="command-empty" role="presentation" className="py-6 text-center text-sm">{children}</div>;
}

export function PaletteGroup({ heading, children }: { heading?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <div data-slot="command-group" role="presentation" className="overflow-hidden p-1 text-foreground">
      {heading && <div id={headingId} aria-hidden className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{heading}</div>}
      <div role="group" aria-labelledby={heading ? headingId : undefined}>{children}</div>
    </div>
  );
}

export function PaletteSeparator() {
  return <div data-slot="command-separator" role="separator" className="-mx-1 h-px bg-border" />;
}

const ITEM_CLASS =
  "group/command-item relative flex cursor-pointer items-center gap-2 rounded-lg py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-selected:bg-muted data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-foreground";

export function PaletteItem({ value, disabled, onSelect, className, children }: {
  value: string;
  disabled?: boolean;
  onSelect: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { id, selection } = usePaletteList();
  const selected = useSyncExternalStore(selection.subscribe, () => selection.get() === value);
  return (
    <div
      id={optionId(id, value)}
      cmdk-item=""
      data-slot="command-item"
      data-value={value}
      data-selected={selected || undefined}
      data-disabled={disabled || undefined}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      onPointerMove={disabled ? undefined : () => selection.set(value)}
      onClick={disabled ? undefined : () => {
        selection.set(value);
        onSelect();
      }}
      className={className ? cn(ITEM_CLASS, className) : ITEM_CLASS}
    >
      {children}
    </div>
  );
}

export function PaletteShortcut({ title, children }: { title: string; children: ReactNode }) {
  return (
    <span
      data-slot="command-shortcut"
      title={title}
      className="ml-auto font-keycap text-xs tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground"
    >
      {children}
    </span>
  );
}
