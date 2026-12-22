import { memo, useState } from "react";

import { AgentStatusChip, agentStatusChipClass } from "@/components/agents/ui/agent-status-chip";
import { AgentStepsCard } from "@/components/agents/ui/agent-steps-card";
import { AgentThinkingBlock } from "@/components/agents/ui/agent-thinking";
import type { TranscriptEntry } from "@/lib/agents/agents-page";

function ToolRow({ entry }: { entry: Extract<TranscriptEntry, { kind: "tool" }> }) {
  const [animated, setAnimated] = useState(entry.running);
  if (entry.running && !animated) setAnimated(true);
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
      {animated ? (
        <AgentStatusChip tone={entry.running ? "working" : "idle"}>{entry.label}</AgentStatusChip>
      ) : (
        <span data-tone="idle" className={agentStatusChipClass("idle")}>
          <span className="min-w-0 truncate">{entry.label}</span>
        </span>
      )}
      <span className="min-w-0 truncate font-mono text-xs">{entry.detail}</span>
    </div>
  );
}

export const TranscriptRow = memo(function TranscriptRow({ entry }: { entry: TranscriptEntry }) {
  if (entry.kind === "user") {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-2xl bg-muted px-3 py-2 text-sm">{entry.text}</p>
      </div>
    );
  }
  if (entry.kind === "agent") return <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm">{entry.text}</p>;
  if (entry.kind === "reasoning") {
    return <AgentThinkingBlock text={entry.text} redacted={entry.redacted} completed={entry.completed} />;
  }
  if (entry.kind === "plan") {
    return (
      <AgentStepsCard
        steps={entry.steps.map(step => ({
          id: step.id,
          label: step.label,
          status: step.status === "completed" ? "done" : step.status === "inProgress" ? "active" : "pending",
        }))}
      />
    );
  }
  if (entry.kind === "error") {
    return <p className="text-sm text-destructive" role="alert">{entry.text}</p>;
  }
  return <ToolRow entry={entry} />;
});
