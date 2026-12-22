let agentStoresLoaded = false;
const listeners = new Set<() => void>();

/** Called once when the agent chat stores module is evaluated. */
export function markAgentStoresLoaded(): void {
  if (agentStoresLoaded) return;
  agentStoresLoaded = true;
  for (const listener of listeners) listener();
  listeners.clear();
}

/** Runs `listener` immediately if agent stores are loaded, otherwise once on first load. */
export function onAgentStoresLoaded(listener: () => void): () => void {
  if (agentStoresLoaded) {
    listener();
    return () => {};
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
