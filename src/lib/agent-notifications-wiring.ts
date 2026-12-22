import { chatStoreFor } from "@/lib/agents/active-chat-store";
import type { NativeAgentProvider } from "@/lib/agents/provider-store";
import { armTurnAttention } from "@/lib/agents/turn-attention";
import { armUsageLedger } from "@/lib/agents/usage-ledger";
import {
  agentThreadEvents,
  agentThreadSnapshots,
  notifyAgentEvent,
  type AgentThreadSnapshot,
} from "@/lib/notifications";

const PROVIDERS: NativeAgentProvider[] = ["codex", "claude", "cursor", "opencode"];

function armAgentEvents(): () => void {
  const unsubscribes = PROVIDERS.map((provider) => {
    const store = chatStoreFor(provider);
    let previous: Record<string, AgentThreadSnapshot> = agentThreadSnapshots(
      store.getState().conversations,
      store.getState().requestsByThread,
    );
    return store.subscribe((state, prev) => {
      if (
        state.conversations === prev.conversations &&
        state.requestsByThread === prev.requestsByThread
      ) {
        return;
      }
      const next = agentThreadSnapshots(state.conversations, state.requestsByThread);
      const events = agentThreadEvents(previous, next);
      previous = next;
      for (const event of events) {
        const title = state.conversations[event.threadId]?.title?.trim() ?? "";
        void notifyAgentEvent(provider, event, title);
      }
    });
  });
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

export function armAgentNotifications(): () => void {
  const disposers = [armAgentEvents(), armTurnAttention(), armUsageLedger()];
  return () => {
    for (const dispose of disposers) dispose();
  };
}
