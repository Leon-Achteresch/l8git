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
import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import {
  IDLE_SORTABLE_STATE,
  type SortableRegistration,
  type SortableRegistry,
} from "./repo-forest-dnd-context";

function SortableBinder({ entry }: { entry: SortableRegistration }) {
  const { id, elementRef, nodeSetterRef, onState } = entry;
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
  registry,
  sortableKeys,
  vertical = false,
}: {
  registry: SortableRegistry;
  sortableKeys: string[];
  vertical?: boolean;
}) {
  const entries = useSyncExternalStore(
    registry.subscribe,
    registry.getSnapshot,
    registry.getSnapshot,
  );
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
        {entries.map((entry) => (
          <SortableBinder key={entry.key} entry={entry} />
        ))}
      </SortableContext>
    </DndContext>
  );
}
