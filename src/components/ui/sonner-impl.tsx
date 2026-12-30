import { useEffect } from "react";
import { useTheme } from "next-themes";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react";
import { SpinIcon } from "@/components/motion/kit";
import { markToasterMounted } from "@/lib/toast";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

export function SonnerToaster({ ...props }: ToasterProps) {
  const { theme = "system" } = useTheme();
  const focusLayout = useWorkspacePrefs((s) => s.shellLayout === "focus");
  useEffect(() => {
    markToasterMounted();
  }, []);

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group pointer-events-auto"
      position={focusLayout ? "bottom-left" : "bottom-right"}
      gap={8}
      closeButton
      richColors={false}
      duration={4200}
      expand={false}
      visibleToasts={4}
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <SpinIcon icon={Loader2Icon} className="size-4" />,
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "12px",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
          title: "font-medium text-[0.8125rem]",
          description: "text-xs text-muted-foreground",
        },
      }}
      {...props}
    />
  );
}
