import { useRepoGroupsStore } from "@/lib/repo-groups-store";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useCallback, useLayoutEffect, type ReactNode } from "react";
import {
  IDLE_SORTABLE_STATE,
  RepoForestDndContext,
  type SortableBinderProps,
} from "./repo-forest-dnd-context";

function SortableBinder({ id, elementRef, nodeSetterRef, onState }: SortableBinderProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({
    id,
    animateLayoutChanges: () => false,
  });

  useLayoutEffect(() => {
    nodeSetterRef.current = setNodeRef;
    setNodeRef(elementRef.current);
    return () => {
      if (nodeSetterRef.current === setNodeRef) nodeSetterRef.current = null;
      setNodeRef(null);
      onState(IDLE_SORTABLE_STATE);
    };
  }, [elementRef, nodeSetterRef, onState, setNodeRef]);

  const transformStr = CSS.Transform.toString(transform);

  useLayoutEffect(() => {
    onState({
      attributes: attributes as unknown as Record<string, unknown>,
      listeners: listeners as unknown as Record<string, unknown> | undefined,
      transform: transformStr,
      isDragging,
    });
  }, [attributes, isDragging, listeners, onState, transformStr]);

  return null;
}

export function RepoForestDndRuntime({
  sortableKeys,
  vertical = false,
  children,
}: {
  sortableKeys: string[];
  vertical?: boolean;
  children: ReactNode;
}) {
  const moveNodeRelativeTo = useRepoGroupsStore((s) => s.moveNodeRelativeTo);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      moveNodeRelativeTo(String(active.id), String(over.id));
    },
    [moveNodeRelativeTo],
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={sortableKeys}
        strategy={
          vertical ? verticalListSortingStrategy : horizontalListSortingStrategy
        }
      >
        <RepoForestDndContext.Provider value={SortableBinder}>
          {children}
        </RepoForestDndContext.Provider>
      </SortableContext>
    </DndContext>
  );
}
