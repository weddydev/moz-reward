"use client";

import { toast } from "@/components/ui/Toast";
import { InstallGuide } from "./InstallGuide";

const say = (message: string): void => {
  toast(message, "error");
};

/** The iPhone guide in the customer shell, which has the toasts (the public shop page has none: `InstallButton`). */
export function ShellInstallGuide(): React.JSX.Element {
  return <InstallGuide onFail={say} />;
}
