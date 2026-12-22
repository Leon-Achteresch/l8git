import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

export interface SortableDragState {
  attributes: Record<string, unknown>;
  listeners: Record<string, unknown> | undefined;
  transform: string | undefined;
  isDragging: boolean;
}

export const IDLE_SORTABLE_STATE: SortableDragState = {
  attributes: {},
  listeners: undefined,
  transform: undefined,
  isDragging: false,
};

export interface SortableRegistration {
  key: number;
  id: string;
  elementRef: { current: HTMLElement | null };
  nodeSetterRef: { current: ((node: HTMLElement | null) => void) | null };
  onState: (next: SortableDragState) => void;
}

export interface SortableRegistry {
  register: (entry: Omit<SortableRegistration, "key">) => () => void;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly SortableRegistration[];
}

export function createSortableRegistry(): SortableRegistry {
  let nextKey = 1;
  let entries: SortableRegistration[] = [];
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    register(entry) {
      const reg: SortableRegistration = { ...entry, key: nextKey++ };
      entries = [...entries, reg];
      notify();
      return () => {
        entries = entries.filter((item) => item.key !== reg.key);
        notify();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return entries;
    },
  };
}

export const RepoForestDndRegistryContext = createContext<SortableRegistry | null>(null);

/**
 * Registers an existing element with the sibling @dnd-kit runtime once loaded,
 * without ever unmounting or remounting the element itself.
 */
export function useLazySortable(id: string): {
  setNodeRef: (node: HTMLElement | null) => void;
  attributes: Record<string, unknown>;
  listeners: Record<string, unknown> | undefined;
  transform: string | undefined;
  isDragging: boolean;
  binder: ReactNode;
} {
  const registry = useContext(RepoForestDndRegistryContext);
  const elementRef = useRef<HTMLElement | null>(null);
  const nodeSetterRef = useRef<((node: HTMLElement | null) => void) | null>(null);
  const [state, setState] = useState<SortableDragState>(IDLE_SORTABLE_STATE);

  const setNodeRef = useCallback((node: HTMLElement | null) => {
    elementRef.current = node;
    nodeSetterRef.current?.(node);
  }, []);

  const handleState = useCallback((next: SortableDragState) => {
    setState((prev) =>
      prev.transform === next.transform &&
      prev.isDragging === next.isDragging &&
      prev.attributes === next.attributes &&
      prev.listeners === next.listeners
        ? prev
        : next,
    );
  }, []);

  useLayoutEffect(() => {
    if (!registry) return;
    return registry.register({ id, elementRef, nodeSetterRef, onState: handleState });
  }, [id, handleState, registry]);

  return {
    setNodeRef,
    attributes: state.attributes,
    listeners: state.listeners,
    transform: state.transform,
    isDragging: state.isDragging,
    binder: null,
  };
}
