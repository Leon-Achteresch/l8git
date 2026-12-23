export function createPaletteSelection() {
  let value = "";
  let preferred = "";
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: string) => {
      if (next === value) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    prefer: (next: string) => {
      preferred = next;
    },
    takePreferred: () => {
      const taken = preferred;
      preferred = "";
      return taken;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type PaletteSelection = ReturnType<typeof createPaletteSelection>;

export function optionId(listId: string, value: string): string {
  return `${listId}-${value.replace(/[\s%]/g, (char) => `%${char.charCodeAt(0)};`)}`;
}

export type OptionMove = "first" | "last" | "next" | "previous" | "nextGroup" | "previousGroup";

export function stepOption<T extends { parentElement: unknown }>(rows: readonly T[], at: number, move: OptionMove): T | undefined {
  const group = rows[at]?.parentElement;
  switch (move) {
    case "first":
      return rows[0];
    case "last":
      return rows[rows.length - 1];
    case "next":
      return rows[at + 1];
    case "previous":
      return rows[at - 1];
    case "nextGroup":
      return rows.find((row, index) => index > at && row.parentElement !== group);
    case "previousGroup": {
      const previous = rows.slice(0, Math.max(0, at)).reverse().find((row) => row.parentElement !== group);
      return previous && rows.find((row) => row.parentElement === previous.parentElement);
    }
  }
}
