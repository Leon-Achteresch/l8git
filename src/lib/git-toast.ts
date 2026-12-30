import { toast } from "sonner";
import i18n from "@/lib/i18n";

const PROBLEM = /^(CONFLICT |Applying autostash resulted in conflicts|Autostash exists)/;

const trimmedLines = (output: string) => output.split("\n").map((line) => line.trim());

export function gitSummary(output: string): string | undefined {
  const lines = trimmedLines(output);
  const refs = lines.filter((line) => line.includes(" -> "));
  return (
    lines.find((line) => /^\d+ files? changed|up[- ]to[- ]date/i.test(line)) ??
    (refs.length > 1 ? `${refs[0]} (+${refs.length - 1})` : refs[0])
  );
}

export function toastGitDone(title: string, output = "") {
  const problem = trimmedLines(output).find((line) => PROBLEM.test(line));
  if (problem) toast.warning(title, { description: problem, duration: 10_000 });
  else if (output.includes("No local changes to save")) toast.info(i18n.t("focusLayout.noChanges"));
  else toast.success(title, { description: gitSummary(output) });
}
