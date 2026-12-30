import { lazy, Suspense, useEffect, useState } from "react";
import { onToasterMountRequested, type ToasterProps } from "@/lib/toast";

const SonnerToaster = lazy(() =>
  import("./sonner-impl").then((m) => ({ default: m.SonnerToaster })),
);

/**
 * Defers loading `sonner` (~34 KB) until either the first toast is queued or
 * post-paint idle arrives, keeping toast UI out of the critical startup bundle.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const off = onToasterMountRequested(() => setMounted(true));
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      if (typeof requestIdleCallback === "function") {
        idle = requestIdleCallback(() => setMounted(true), { timeout: 3000 });
      } else {
        timer = setTimeout(() => setMounted(true), 200);
      }
    });
    return () => {
      off();
      cancelAnimationFrame(frame);
      if (idle !== undefined) cancelIdleCallback(idle);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);

  return (
    <div aria-live="off" className="contents">
      {mounted && (
        <Suspense fallback={null}>
          <SonnerToaster {...props} />
        </Suspense>
      )}
    </div>
  );
};

export { Toaster };
