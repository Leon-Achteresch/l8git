import { expect, it } from "vitest";

import { hasBackgroundWork } from "@/lib/agents/providers/claude/chat/runtime";
import type { AgentConversation, AgentItem } from "@/lib/agents/types";

const withItems = (items: AgentItem[]) => ({ turns: [{ id: "turn-1", status: "completed", items }] }) as unknown as AgentConversation;

it("keeps a hidden Claude client alive while a background subagent may still run", () => {
  const agent = (args: unknown): AgentItem => ({ id: "i1", type: "collabAgentToolCall", status: "completed", arguments: args });
  expect(hasBackgroundWork(withItems([agent({ prompt: "x", run_in_background: true })]))).toBe(true);
  expect(hasBackgroundWork(withItems([agent({ prompt: "x" })]))).toBe(false);
  expect(hasBackgroundWork(withItems([agent(undefined)]))).toBe(false);
  expect(hasBackgroundWork(withItems([{ id: "i2", type: "commandExecution", background: true }]))).toBe(true);
  expect(hasBackgroundWork(undefined)).toBe(false);
});
