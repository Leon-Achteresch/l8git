import { toast } from "sonner";
import i18n from "@/lib/i18n";

export function gitSummary(output: string): string | undefined {
  const lines = output.split("\n").map((line) => line.trim());
  const refs = lines.filter((line) => line.includes(" -> "));
  return (
    lines.find((line) => /^\d+ files? changed|up[- ]to[- ]date/i.test(line)) ??
    (refs.length > 1 ? `${refs[0]} (+${refs.length - 1})` : refs[0])
  );
}

export function toastGitDone(title: string, output = "") {
  if (output.includes("No local changes to save")) toast.info(i18n.t("focusLayout.noChanges"));
  else toast.success(title, { description: gitSummary(output) });
}
