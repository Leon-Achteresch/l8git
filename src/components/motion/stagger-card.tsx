import { m } from "motion/react";
import type { ReactNode } from "react";

export function StaggerCard({
  index,
  children,
  className,
}: {
  index: number;
  children: ReactNode;
  className?: string;
}) {
  return (
    <m.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        type: "spring",
        stiffness: 300,
        damping: 28,
        mass: 0.75,
        delay: Math.min(index, 6) * 0.04,
      }}
      className={className}
    >
      {children}
    </m.div>
  );
}
