// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StepUpProof } from "@/lib/step-up-proof";
import type { ActionResult } from "@/server/actionTemplate";

const webauthn = vi.hoisted(() => ({
  supported: true,
  startAuthentication: vi.fn(),
}));
vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: webauthn.startAuthentication,
}));
// The support check reads `PublicKeyCredential` itself (the package loads only for a prompt; P5-08).
Object.defineProperty(globalThis, "PublicKeyCredential", {
  configurable: true,
  get: () => (webauthn.supported ? function PublicKeyCredential(): void {} : undefined),
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/audit",
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

const { networkErrorMessage } = await import("./network");
const { PasskeyStepUpProvider } = await import("./passkey-step-up");
const { PASSKEY_CANCELLED_MESSAGE, proveWithPasskey } = await import("./prove-with-passkey");
const { StepUpDialog } = await import("@/features/admin/StepUpDialog");

const OPTIONS = {
  passkeyOptions: { challenge: "Y2hhbGxlbmdl", rpId: "localhost", userVerification: "required" },
};
const ASSERTION = {
  id: "Y3JlZA",
  rawId: "Y3JlZA",
  type: "public-key",
  response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature: "c2ln" },
  clientExtensionResults: {},
};

beforeEach(() => {
  // jsdom has no <dialog> modal API or matchMedia (as in admin/network-errors.test.tsx).
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  webauthn.supported = true;
});

describe("[P5-07] proveWithPasskey: the two calls of one step-up action", () => {
  it("[P5-07] options, the browser prompt, then the assertion (extension results dropped)", async () => {
    webauthn.startAuthentication.mockResolvedValue(ASSERTION);
    const call = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: OPTIONS })
      .mockResolvedValueOnce({ ok: true, data: { confirmed: true } });
    expect(await proveWithPasskey(call)).toEqual({ ok: true, data: { confirmed: true } });
    expect(call).toHaveBeenNthCalledWith(1, { passkey: "options" });
    expect(webauthn.startAuthentication).toHaveBeenCalledWith({
      optionsJSON: OPTIONS.passkeyOptions,
    });
    const { clientExtensionResults: _dropped, ...sent } = ASSERTION;
    expect(call).toHaveBeenNthCalledWith(2, { passkey: sent });
  });

  it("[P5-07] a closed prompt is VALIDATION on the code field, and no second call is made", async () => {
    webauthn.startAuthentication.mockRejectedValue(new DOMException("closed", "NotAllowedError"));
    const call = vi.fn().mockResolvedValue({ ok: true, data: OPTIONS });
    expect(await proveWithPasskey(call)).toEqual({
      ok: false,
      error: {
        code: "VALIDATION",
        message: PASSKEY_CANCELLED_MESSAGE,
        fieldErrors: { code: [PASSKEY_CANCELLED_MESSAGE] },
      },
    });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] the prompt's code can't be fetched: the network's words, not \"cancelled\" (KI-384)", async () => {
    vi.stubGlobal("reportError", vi.fn());
    vi.resetModules();
    vi.doMock("@simplewebauthn/browser", () => {
      throw new Error("Failed to load chunk");
    });
    try {
      const { proveWithPasskey: prove } = await import("./prove-with-passkey");
      const call = vi.fn().mockResolvedValue({ ok: true, data: OPTIONS });
      const res = await prove(call);
      expect(res).toMatchObject({
        ok: false,
        error: { code: "VALIDATION", fieldErrors: { code: [networkErrorMessage()] } },
      });
      expect(call).toHaveBeenCalledTimes(1);
    } finally {
      vi.doMock("@simplewebauthn/browser", () => ({
        startAuthentication: webauthn.startAuthentication,
      }));
      vi.unstubAllGlobals();
    }
  });

  it("[P5-07] a refused first call (e.g. no passkey on the account) is answered as is, with no prompt", async () => {
    const refused = { ok: false, error: { code: "FORBIDDEN", message: "No passkey." } };
    const call = vi.fn().mockResolvedValue(refused);
    expect(await proveWithPasskey(call)).toBe(refused);
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });
});

type Verify = (proof: StepUpProof) => Promise<ActionResult<unknown>>;

function dialog(verify: Verify, onConfirmed = vi.fn(() => Promise.resolve())) {
  return (
    <StepUpDialog
      open
      description="Confirm"
      confirm="Confirm"
      testId="pk"
      verify={verify}
      onClose={() => undefined}
      onConfirmed={onConfirmed}
    />
  );
}

describe("[P5-07] StepUpDialog: Use a passkey", () => {
  it("[P5-07] offered only to an account with a passkey, in a browser with WebAuthn", () => {
    const verify = vi.fn<Verify>();
    const { unmount } = render(dialog(verify));
    expect(screen.queryByTestId("pk-passkey")).toBeNull();
    unmount();

    render(<PasskeyStepUpProvider hasPasskey>{dialog(verify)}</PasskeyStepUpProvider>);
    expect(screen.getByTestId("pk-passkey")).toHaveTextContent("Use a passkey");
    cleanup();

    webauthn.supported = false;
    render(<PasskeyStepUpProvider hasPasskey>{dialog(verify)}</PasskeyStepUpProvider>);
    expect(screen.queryByTestId("pk-passkey")).toBeNull();
  });

  it("[P5-07] a passkey confirms without a code, then the dialog's follow-up runs", async () => {
    webauthn.startAuthentication.mockResolvedValue(ASSERTION);
    const verify = vi
      .fn<Verify>()
      .mockResolvedValueOnce({ ok: true, data: OPTIONS })
      .mockResolvedValueOnce({ ok: true, data: { confirmed: true } });
    const onConfirmed = vi.fn(() => Promise.resolve());
    render(<PasskeyStepUpProvider hasPasskey>{dialog(verify, onConfirmed)}</PasskeyStepUpProvider>);
    fireEvent.click(screen.getByTestId("pk-passkey"));
    await waitFor(() => {
      expect(onConfirmed).toHaveBeenCalledTimes(1);
    });
    expect(verify).toHaveBeenNthCalledWith(1, { passkey: "options" });
  });

  it("[P5-07] a passkey refusal is said on the code field; the code path stays open (not the Security-settings block)", async () => {
    const verify = vi.fn<Verify>().mockResolvedValue({
      ok: false,
      error: { code: "FORBIDDEN", message: "There's no passkey on this account." },
    });
    render(<PasskeyStepUpProvider hasPasskey>{dialog(verify)}</PasskeyStepUpProvider>);
    fireEvent.click(screen.getByTestId("pk-passkey"));
    expect(await screen.findByText("There's no passkey on this account.")).toBeInTheDocument();
    expect(screen.queryByTestId("pk-blocked")).toBeNull();
    expect(screen.getByTestId("pk-code")).toBeInTheDocument();
  });

  it("[P5-07] the code path sends `{ code }` as before", async () => {
    const verify = vi.fn<Verify>().mockResolvedValue({ ok: true, data: { confirmed: true } });
    render(dialog(verify));
    fireEvent.change(screen.getByTestId("pk-code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("pk-confirm"));
    await waitFor(() => {
      expect(verify).toHaveBeenCalledWith({ code: "123456" });
    });
  });
});
