import { SearchX } from "lucide-react";
import { StandaloneStatePage } from "@/features/portal/StateBody";

/** Unknown or malformed tag ID (P2-14): a designed 404 that names no shop. */
export default function TagNotFound(): React.JSX.Element {
  return (
    <StandaloneStatePage
      as="main"
      page="tag-not-found"
      icon={SearchX}
      title="We don't recognise this tag"
      message="Ask the shop for its code, or scan the QR code on its sign."
      action={{ href: "/scan", label: "Enter a shop code" }}
    />
  );
}
