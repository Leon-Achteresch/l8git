import { LazyMotion, MotionConfig, MotionGlobalConfig } from "motion/react";
import { useEffect } from "react";
import type { ReactNode } from "react";

import { useAnimationPrefs } from "@/lib/animation-prefs";

const loadMotionFeatures = () =>
  import("./motion-features").then((m) => m.default);

function applyAnimationPrefs({ animationsEnabled }: { animationsEnabled: boolean }) {
  MotionGlobalConfig.skipAnimations = !animationsEnabled;
}
applyAnimationPrefs(useAnimationPrefs.getState());
useAnimationPrefs.subscribe(applyAnimationPrefs);

export function MotionProvider({ children }: { children: ReactNode }) {
  const enabled = useAnimationPrefs((s) => s.animationsEnabled);

  useEffect(() => {
    const root = document.documentElement;
    if (enabled) root.removeAttribute("data-animations");
    else root.setAttribute("data-animations", "off");
  }, [enabled]);

  useEffect(() => {
    const root = document.documentElement;
    const setInactive = (inactive: boolean) => {
      if (inactive) root.setAttribute("data-window-inactive", "true");
      else root.removeAttribute("data-window-inactive");
    };
    if (document.hidden) setInactive(true);
    const onBlur = () => setInactive(true);
    const onFocus = () => {
      if (!document.hidden) setInactive(false);
    };
    const onVisibility = () => {
      setInactive(document.hidden || !document.hasFocus());
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      root.removeAttribute("data-window-inactive");
    };
  }, []);

  return (
    <LazyMotion features={loadMotionFeatures}>
      <MotionConfig
        reducedMotion={enabled ? "user" : "always"}
        transition={{ type: "spring", stiffness: 420, damping: 32, mass: 0.6 }}
      >
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
