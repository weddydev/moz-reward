// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BroadcastBanner } from "@/features/broadcasts/BroadcastBanner";
import { BROADCAST_MESSAGES } from "@/lib/broadcast-text";
import * as actions from "./actions";
import { BroadcastComposer, LOCK_SCREEN_NOTE } from "./BroadcastComposer";
import { PREVIEW_PLACEHOLDER } from "./view";

const toastMock = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => "/admin/broadcasts",
}));
vi.mock("./actions", () => ({
  stepUpForBroadcastAction: vi.fn(),
  createBroadcastAction: vi.fn(),
  cancelBroadcastAction: vi.fn(),
}));

/**
 * [P4-09] step H: the admin broadcast composer (plan docs/plans/p4-09.md §5, §6 "Preview exact banner", NOTE 16,
 * `<script>`). The server's rules: tests/integration/broadcasts.test.ts; the page end to end: tests/e2e/broadcasts.spec.ts.
 */
const stepUp = vi.mocked(actions.stepUpForBroadcastAction);
const create = vi.mocked(actions.createBroadcastAction);
const UNREACHABLE = "We couldn't reach Moz Rewards. Please try again.";
const SCHEDULE = { day: "2026-12-14", time: "09:00" };

beforeEach(() => {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  // jsdom has no <dialog> modal API (as in network-errors.test.tsx).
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
  vi.useRealTimers();
});

const field = (id: string): HTMLInputElement => screen.getByTestId(id);
const type = (id: string, value: string): void => {
  fireEvent.change(field(id), { target: { value } });
};

async function renderComposer(): Promise<void> {
  render(<BroadcastComposer schedule={SCHEDULE} />);
  // KI-20: the fields open once React owns them.
  await waitFor(() => {
    expect(field("broadcast-title")).toBeEnabled();
  });
}

/** The banner the dashboard would render for this text, as markup. */
function bannerHtml(title: string, body: string): string {
  const { container, unmount } = render(<BroadcastBanner title={title} body={body} />);
  const html = container.firstElementChild?.outerHTML ?? "";
  unmount();
  return html;
}

const previewHtml = (): string =>
  screen.getByTestId("broadcast-preview").firstElementChild?.outerHTML ?? "";

describe("[P4-09] broadcast composer", () => {
  it("[P4-09] the preview is the dashboard BroadcastBanner: outerHTML equal, with the text as it will be stored", async () => {
    await renderComposer();
    expect(previewHtml()).toBe(bannerHtml(PREVIEW_PLACEHOLDER.title, PREVIEW_PLACEHOLDER.body));

    // Spaces trimmed, a bidi override stripped, the body's line break kept: what the server stores.
    type("broadcast-title", "  Planned\u202E maintenance tonight ");
    type("broadcast-body", "The app may be slow from 10pm.\nApprovals still work.  ");
    expect(previewHtml()).toBe(
      bannerHtml(
        "Planned maintenance tonight",
        "The app may be slow from 10pm.\nApprovals still work.",
      ),
    );
    const preview = within(screen.getByTestId("broadcast-preview"));
    expect(preview.getByTestId("broadcast-banner")).toHaveAttribute("role", "note");
    // P4-C close (code LOW): the banner is a note (no live region), so the preview is open to assistive tech as a
    // labelled group a screen reader user can check, and typing reads nothing aloud.
    const group = screen.getByRole("group", { name: "How it looks on a shop's dashboard" });
    expect(group).toBe(screen.getByTestId("broadcast-preview"));
    expect(group).not.toHaveAttribute("aria-hidden");
    expect(group.querySelector("[aria-live], [role=status], [role=alert]")).toBeNull();
  });

  it("[P4-09] says the text is shown on lock screens (NOTE 16)", async () => {
    await renderComposer();
    expect(screen.getByTestId("broadcast-lock-screens")).toHaveTextContent(LOCK_SCREEN_NOTE);
    expect(LOCK_SCREEN_NOTE.startsWith("Shown on lock screens")).toBe(true);
  });

  it("[P4-09] a <script> title shows as text in the preview: no element made", async () => {
    await renderComposer();
    type("broadcast-title", "<script>window.__xss=1</script>");
    type("broadcast-body", "<img src=x onerror=alert(1)>");
    const preview = screen.getByTestId("broadcast-preview");
    expect(preview.querySelector("script, img")).toBeNull();
    expect(within(preview).getByTestId("broadcast-banner-title").textContent).toBe(
      "<script>window.__xss=1</script>",
    );
    expect(within(preview).getByTestId("broadcast-banner-body").textContent).toBe(
      "<img src=x onerror=alert(1)>",
    );
  });

  it("[P4-09] an empty or link-like draft is refused before any code is asked for", async () => {
    await renderComposer();
    fireEvent.click(screen.getByTestId("broadcast-submit"));
    await waitFor(() => {
      expect(screen.getByText(BROADCAST_MESSAGES.titleMissing)).toBeInTheDocument();
    });
    expect(screen.getByText(BROADCAST_MESSAGES.bodyMissing)).toBeInTheDocument();

    type("broadcast-title", "Read the news");
    type("broadcast-body", "Details at moz.co.uk or call 07700 900123.");
    fireEvent.click(screen.getByTestId("broadcast-submit"));
    await waitFor(() => {
      expect(screen.getByText(BROADCAST_MESSAGES.link)).toBeInTheDocument();
    });
    expect(screen.queryByTestId("broadcast-step-up-code")).toBeNull();
    expect(stepUp).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("[P4-09] P4-C close QA: a refused draft moves focus to the first field to fix (not left on Send)", async () => {
    await renderComposer();
    const submit = screen.getByTestId("broadcast-submit");
    submit.focus();
    fireEvent.click(submit);
    await waitFor(() => {
      expect(field("broadcast-title")).toHaveFocus();
    });
    type("broadcast-title", "Read the news");
    submit.focus();
    fireEvent.click(submit);
    await waitFor(() => {
      expect(field("broadcast-body")).toHaveFocus();
    });
    type("broadcast-body", "All fine.");
    fireEvent.click(screen.getByRole("radio", { name: "Schedule" }));
    type("broadcast-day", "2027-03-28");
    type("broadcast-time", "01:30");
    submit.focus();
    fireEvent.click(submit);
    await waitFor(() => {
      expect(field("broadcast-day")).toHaveFocus();
    });
  });

  it("[P4-09] a scheduled time in the spring-forward gap is refused on the form", async () => {
    await renderComposer();
    type("broadcast-title", "Clocks change");
    type("broadcast-body", "Nothing to do.");
    fireEvent.click(screen.getByRole("radio", { name: "Schedule" }));
    type("broadcast-day", "2027-03-28");
    type("broadcast-time", "01:30");
    fireEvent.click(screen.getByTestId("broadcast-submit"));
    await waitFor(() => {
      expect(screen.getByText(/doesn.t exist/i)).toBeInTheDocument();
    });
    expect(stepUp).not.toHaveBeenCalled();
  });

  it("[P4-09] Schedule asks for the code bound to this exact draft, then creates it and clears the form", async () => {
    stepUp.mockResolvedValue({ ok: true, data: { confirmed: true } });
    create.mockResolvedValue({
      ok: true,
      data: {
        broadcastId: "0193b3f0-0000-7000-8000-000000000001",
        sendAt: "2027-01-05T09:00:00.000Z",
        showUntil: "2027-01-08T09:00:00.000Z",
      },
    });
    await renderComposer();
    type("broadcast-title", "New year, new features");
    type("broadcast-body", "Have a look on Monday.");
    fireEvent.click(screen.getByRole("radio", { name: "Schedule" }));
    type("broadcast-day", "2027-01-05");
    type("broadcast-time", "09:00");
    fireEvent.change(screen.getByTestId("broadcast-show-days"), { target: { value: "3" } });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
    fireEvent.click(screen.getByTestId("broadcast-submit"));
    const code = await screen.findByTestId("broadcast-step-up-code");
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("broadcast-step-up-confirm"));
    const draft = {
      title: "New year, new features",
      body: "Have a look on Monday.",
      when: { kind: "at", day: "2027-01-05", time: "09:00" },
      showDays: 3,
    };
    await waitFor(() => {
      expect(create).toHaveBeenCalledWith(draft);
    });
    expect(stepUp).toHaveBeenCalledWith({ code: "123456", ...draft });
    expect(toastMock).toHaveBeenCalledWith("Scheduled for 5 Jan 2027, 09:00.", "success");
    expect(field("broadcast-title").value).toBe("");
    expect(refresh).toHaveBeenCalled();
  });

  it("[P4-09] a refusal from the server shows on its field (the draft kept)", async () => {
    stepUp.mockResolvedValue({ ok: true, data: { confirmed: true } });
    create.mockResolvedValue({
      ok: false,
      error: {
        code: "CONFLICT",
        message: BROADCAST_MESSAGES.tooMany,
      },
    });
    await renderComposer();
    type("broadcast-title", "Planned maintenance");
    type("broadcast-body", "Tonight from 10pm.");
    fireEvent.click(screen.getByTestId("broadcast-submit"));
    fireEvent.change(await screen.findByTestId("broadcast-step-up-code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByTestId("broadcast-step-up-confirm"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(BROADCAST_MESSAGES.tooMany, "error");
    });
    expect(create).toHaveBeenCalledWith({
      title: "Planned maintenance",
      body: "Tonight from 10pm.",
      when: { kind: "now" },
      showDays: 7,
    });
    expect(field("broadcast-title").value).toBe("Planned maintenance");
  });

  it("[P4-09] a send lost on the network says so in the code dialog, the draft kept", async () => {
    stepUp.mockResolvedValue({ ok: true, data: { confirmed: true } });
    create.mockRejectedValue(new TypeError("Failed to fetch"));
    await renderComposer();
    type("broadcast-title", "Planned maintenance");
    type("broadcast-body", "Tonight from 10pm.");
    fireEvent.click(screen.getByTestId("broadcast-submit"));
    fireEvent.change(await screen.findByTestId("broadcast-step-up-code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByTestId("broadcast-step-up-confirm"));
    await waitFor(() => {
      expect(screen.getByText(UNREACHABLE)).toBeInTheDocument();
    });
    expect(field("broadcast-title").value).toBe("Planned maintenance");
    expect(toastMock).not.toHaveBeenCalledWith(expect.stringMatching(/^Sending/), "success");
  });
});
