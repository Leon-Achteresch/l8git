import { m } from "motion/react";

export function MagicPill({
  layoutId,
  layoutDependency,
  className,
}: {
  layoutId: string;
  layoutDependency?: unknown;
  className?: string;
}) {
  return (
    <m.span
      layoutId={layoutId}
      layoutDependency={layoutDependency}
      aria-hidden
      transition={{ type: "spring", stiffness: 520, damping: 38, mass: 0.7 }}
      className={className}
    />
  );
}
