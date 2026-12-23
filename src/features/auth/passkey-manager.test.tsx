// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAST_OWNER_PASSKEY_MESSAGE } from "@/lib/passkeys";

const mocks = vi.hoisted(() => ({
  supported: true,
  addPasskey: vi.fn(),
  refresh: vi.fn(),
  stepUpForPasskeyAddAction: vi.fn(),
  removePasskeyAction: vi.fn(),
}));
vi.mock("@simplewebauthn/browser", () => ({
  startAuthentication: vi.fn(),
}));
// The support check reads `PublicKeyCredential` itself (the package loads only for a prompt; P5-08).
Object.defineProperty(globalThis, "PublicKeyCredential", {
  configurable: true,
  get: () => (mocks.supported ? function PublicKeyCredential(): void {} : undefined),
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/staff/security",
  useRouter: () => ({ refresh: mocks.refresh, push: () => undefined }),
}));
vi.mock("@/lib/auth-client-passkey", () => ({
  passkeyAuthClient: { passkey: { addPasskey: mocks.addPasskey } },
}));
vi.mock("./passkey-actions", () => ({
  stepUpForPasskeyAddAction: mocks.stepUpForPasskeyAddAction,
  removePasskeyAction: mocks.removePasskeyAction,
}));

const { networkErrorMessage } = await import("./network");
const { PasskeyManager } = await import("./PasskeyManager");

const ONE = [{ id: "pk-1", name: "MacBook", added: "1 Dec 2026", synced: true }];
const TWO = [...ONE, { id: "pk-2", name: null, added: "3 Dec 2026", synced: false }];

beforeEach(() => {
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
  mocks.supported = true;
});

describe("[P5-07] PasskeyManager (staff security page)", () => {
  it("[P5-07] lists passkeys by name, else by date, with Synced marked", () => {
    render(<PasskeyManager passkeys={TWO} adminOwner={false} required={false} />);
    const rows = screen.getAllByTestId("passkey-row");
    expect(rows[0]).toHaveTextContent("MacBook");
    expect(rows[0]).toHaveTextContent("Synced");
    expect(rows[1]).toHaveTextContent("Passkey added 3 Dec 2026");
    expect(screen.getAllByTestId("passkey-remove")).toHaveLength(2);
  });

  it("[P5-07] HIGH-3: an admin owner's only passkey has no Remove, and the page says why", () => {
    render(<PasskeyManager passkeys={ONE} adminOwner required={false} />);
    expect(screen.queryByTestId("passkey-remove")).toBeNull();
    expect(screen.getByTestId("passkey-last-owner")).toHaveTextContent(LAST_OWNER_PASSKEY_MESSAGE);
  });

  it("[P5-07] an admin owner with two passkeys may remove either", () => {
    render(<PasskeyManager passkeys={TWO} adminOwner required={false} />);
    expect(screen.getAllByTestId("passkey-remove")).toHaveLength(2);
    expect(screen.queryByTestId("passkey-last-owner")).toBeNull();
  });

  it("[P5-07] the enrolment state: the alert first; once enrolled, a way on to the admin pages", () => {
    const { rerender } = render(<PasskeyManager passkeys={[]} adminOwner required />);
    expect(screen.getByTestId("passkey-required")).toHaveTextContent("Admin owners need a passkey");
    expect(screen.queryByTestId("passkey-continue")).toBeNull();
    rerender(<PasskeyManager passkeys={ONE} adminOwner required />);
    expect(screen.queryByTestId("passkey-required")).toBeNull();
    expect(screen.getByTestId("passkey-continue")).toHaveAttribute("href", "/admin");
  });

  it("[P5-07] Add: the step-up first, then the browser ceremony, then the list refreshes", async () => {
    mocks.stepUpForPasskeyAddAction.mockResolvedValue({ ok: true, data: { confirmed: true } });
    mocks.addPasskey.mockResolvedValue({ data: { id: "pk-3" }, error: null });
    render(<PasskeyManager passkeys={[]} adminOwner={false} required={false} />);
    fireEvent.click(screen.getByTestId("passkey-add"));
    fireEvent.change(screen.getByTestId("passkey-add-step-up-code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByTestId("passkey-add-step-up-confirm"));
    await waitFor(() => {
      expect(mocks.addPasskey).toHaveBeenCalledTimes(1);
    });
    expect(mocks.stepUpForPasskeyAddAction).toHaveBeenCalledWith({ code: "123456" });
    expect(await screen.findByText("Passkey added.")).toBeInTheDocument();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("[P5-07] Add cancelled in the browser: nothing added, said plainly", async () => {
    mocks.stepUpForPasskeyAddAction.mockResolvedValue({ ok: true, data: { confirmed: true } });
    mocks.addPasskey.mockResolvedValue({
      data: null,
      error: { code: "ERROR_CEREMONY_ABORTED", message: "Registration cancelled", status: 400 },
    });
    render(<PasskeyManager passkeys={[]} adminOwner={false} required={false} />);
    fireEvent.click(screen.getByTestId("passkey-add"));
    fireEvent.change(screen.getByTestId("passkey-add-step-up-code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByTestId("passkey-add-step-up-confirm"));
    expect(
      await screen.findByText("No passkey was added. Try again when you're ready."),
    ).toBeInTheDocument();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("[P5-14] Add, and the passkey code can't be fetched: the network's words, no bug reported (KI-384)", async () => {
    const reported = vi.fn();
    vi.stubGlobal("reportError", reported);
    mocks.stepUpForPasskeyAddAction.mockResolvedValue({ ok: true, data: { confirmed: true } });
    mocks.addPasskey.mockRejectedValue(new Error("Failed to load chunk /_next/static/chunks/a.js"));
    render(<PasskeyManager passkeys={[]} adminOwner={false} required={false} />);
    fireEvent.click(screen.getByTestId("passkey-add"));
    fireEvent.change(screen.getByTestId("passkey-add-step-up-code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByTestId("passkey-add-step-up-confirm"));
    expect(await screen.findByText(networkErrorMessage())).toBeInTheDocument();
    expect(reported).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("[P5-07] Remove sends that passkey's id with the proof, then refreshes", async () => {
    mocks.removePasskeyAction.mockResolvedValue({
      ok: true,
      data: { removed: true, remaining: 1 },
    });
    render(<PasskeyManager passkeys={TWO} adminOwner={false} required={false} />);
    fireEvent.click(screen.getAllByTestId("passkey-remove")[1] as HTMLElement);
    fireEvent.change(screen.getByTestId("passkey-remove-step-up-code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByTestId("passkey-remove-step-up-confirm"));
    await waitFor(() => {
      expect(mocks.removePasskeyAction).toHaveBeenCalledWith({ passkeyId: "pk-2", code: "654321" });
    });
    expect(await screen.findByText("Passkey removed.")).toBeInTheDocument();
  });

  it("[P5-07] a browser without WebAuthn can't add one, and says so", () => {
    mocks.supported = false;
    render(<PasskeyManager passkeys={[]} adminOwner={false} required={false} />);
    expect(screen.queryByTestId("passkey-add")).toBeNull();
    expect(screen.getByTestId("passkey-unsupported")).toBeInTheDocument();
  });
});
