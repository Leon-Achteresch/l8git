export type MenuPartKind =
  | "item"
  | "checkbox"
  | "radio"
  | "radioGroup"
  | "label"
  | "separator"
  | "shortcut"
  | "sub"
  | "subTrigger"
  | "subContent";

export type MenuPartProps = {
  asChild?: boolean;
  checked?: boolean | "indeterminate";
  disabled?: boolean;
  open?: boolean;
  value?: string;
  onCheckedChange?: (checked: boolean) => void;
  onClick?: unknown;
  onOpenChange?: unknown;
  onSelect?: (event: Event) => void;
  onValueChange?: (value: string) => void;
};

export const menuParts = new WeakMap<Element, MenuPartProps>();

let enabled = false;
let queue: Promise<unknown> = Promise.resolve();

export const nativeMenusEnabled = () => enabled;

export function setNativeMenus(on: boolean) {
  enabled = on;
}

export function withNativeMenuLock<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}
