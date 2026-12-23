import type { AgentChatState } from "@/lib/agents/chat-store";
import type { AgentConversation } from "@/lib/agents/types";

export const MAX_CACHED_CONVERSATIONS = 6;

type CacheState = Pick<AgentChatState, "conversations" | "visibleThreadId" | "requestsByThread">;

export function createConversationCache({
  canEvict,
  onEvict,
}: {
  canEvict: (conversation: AgentConversation) => boolean;
  onEvict?: (conversation: AgentConversation) => void;
}) {
  const recent = new Set<string>();

  const touch = (threadId: string): void => {
    recent.delete(threadId);
    recent.add(threadId);
  };

  const put = (
    state: CacheState,
    conversation: AgentConversation,
  ): Record<string, AgentConversation> => {
    touch(conversation.threadId);
    const conversations = { ...state.conversations, [conversation.threadId]: conversation };
    for (const id of recent) if (!conversations[id]) recent.delete(id);
    const ids = Object.keys(conversations);
    let overflow = ids.length - MAX_CACHED_CONVERSATIONS;
    if (overflow <= 0) return conversations;
    for (const id of [...ids.filter((candidate) => !recent.has(candidate)), ...recent]) {
      if (overflow <= 0) break;
      const candidate = conversations[id];
      if (
        id === conversation.threadId ||
        id === state.visibleThreadId ||
        candidate.activeTurnId ||
        candidate.loading ||
        (state.requestsByThread[id]?.length ?? 0) > 0 ||
        !canEvict(candidate)
      ) {
        continue;
      }
      delete conversations[id];
      recent.delete(id);
      onEvict?.(candidate);
      overflow -= 1;
    }
    return conversations;
  };

  return { touch, put };
}
