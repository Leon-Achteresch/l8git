import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ComponentType,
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

export interface SortableBinderProps {
  id: string;
  elementRef: { current: HTMLElement | null };
  nodeSetterRef: { current: ((node: HTMLElement | null) => void) | null };
  onState: (next: SortableDragState) => void;
}

export const RepoForestDndContext = createContext<ComponentType<SortableBinderProps> | null>(null);

/**
 * Attaches @dnd-kit's useSortable to an existing element only after the lazy
 * DnD runtime has loaded, without unmounting or remounting the element itself.
 */
export function useLazySortable(id: string): {
  setNodeRef: (node: HTMLElement | null) => void;
  attributes: Record<string, unknown>;
  listeners: Record<string, unknown> | undefined;
  transform: string | undefined;
  isDragging: boolean;
  binder: ReactNode;
} {
  const Binder = useContext(RepoForestDndContext);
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

  const binder = Binder ? (
    <Binder
      id={id}
      elementRef={elementRef}
      nodeSetterRef={nodeSetterRef}
      onState={handleState}
    />
  ) : null;

  return {
    setNodeRef,
    attributes: state.attributes,
    listeners: state.listeners,
    transform: state.transform,
    isDragging: state.isDragging,
    binder,
  };
}
