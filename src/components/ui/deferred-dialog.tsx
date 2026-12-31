import { useEffect, useState, type ComponentType } from "react";
import { useEverTrue } from "@/lib/use-ever-true";

/** Keep a closed dialog's code off the startup path, retaining its state after first use. */
export function deferredDialog<P extends { open: boolean }>(load: () => Promise<ComponentType<P>>) {
  function LoadedDialog(props: P) {
    const [loaded, setLoaded] = useState<{ Dialog?: ComponentType<P>; error?: unknown }>({});
    useEffect(() => {
      let active = true;
      load().then(
        (Dialog) => active && setLoaded({ Dialog }),
        (error: unknown) => active && setLoaded({ error }),
      );
      return () => {
        active = false;
      };
    }, []);
    if (loaded.error) throw loaded.error;
    return loaded.Dialog ? <loaded.Dialog {...props} /> : null;
  }
  return function DeferredDialog(props: P) {
    return useEverTrue(props.open) ? <LoadedDialog {...props} /> : null;
  };
}
