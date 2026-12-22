import { startTransition, useEffect, useState, type ReactNode } from "react";

export function MountLater({ steps = 1, children }: { steps?: number; children: ReactNode }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (step < steps) startTransition(() => setStep(step + 1));
  }, [step, steps]);
  return step < steps ? null : children;
}
