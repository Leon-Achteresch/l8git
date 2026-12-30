import { useRouter } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

export function RouteTitle({ title, detail, backLabel }: { title: string; detail: string; backLabel: string }) {
  const router = useRouter();
  const inHeader = useWorkspacePrefs((s) => s.shellLayout === "focus");
  if (inHeader) return null;
  return (
    <div className="flex items-center gap-2">
      <Button type="button" variant="ghost" size="icon-sm" onClick={() => router.history.back()} aria-label={backLabel}>
        <ArrowLeft className="size-4" />
      </Button>
      <div>
        <h1 className="font-heading text-2xl leading-tight font-semibold">{title}</h1>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}
