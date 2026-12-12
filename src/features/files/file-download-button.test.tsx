// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as FileDownload from "@/lib/file-download";

const lib = vi.hoisted(() => ({ fetchFileDownload: vi.fn() }));
vi.mock("@/lib/file-download", async (importOriginal) => ({
  ...(await importOriginal<typeof FileDownload>()),
  fetchFileDownload: lib.fetchFileDownload,
}));

const { FileDownloadButton } = await import("./FileDownloadButton");

/**
 * fix-qa-1212 group 1 (Admin 1, Customer 4): a file link that stays in the page. Not ready → a status line; failed
 * for good → an alert and, where the caller may ask again, Try again (`?retry=1`); never the API's JSON in a tab.
 */
function button(retry = true, href = "/api/admin/invoices/abc") {
  return render(
    <FileDownloadButton
      href={href}
      ariaLabel="Download invoice INV-1 (PDF)"
      testId="dl"
      retry={retry}
    >
      PDF
    </FileDownloadButton>,
  );
}

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(el);
    await Promise.resolve();
  });
}

beforeEach(() => {
  lib.fetchFileDownload.mockReset();
});

describe("[P2-09] FileDownloadButton (fix-qa-1212)", () => {
  it("a ready file is fetched once per press (a double tap sends one) and leaves no message", async () => {
    let settle: (v: unknown) => void = () => undefined;
    lib.fetchFileDownload.mockReturnValueOnce(
      new Promise((r) => {
        settle = r;
      }),
    );
    button();
    const el = screen.getByTestId("dl");
    fireEvent.click(el);
    fireEvent.click(el);
    expect(lib.fetchFileDownload).toHaveBeenCalledTimes(1);
    expect(lib.fetchFileDownload).toHaveBeenCalledWith("/api/admin/invoices/abc");
    await act(async () => {
      settle({ kind: "saved" });
      await Promise.resolve();
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("being prepared: the server's words in a status line", async () => {
    lib.fetchFileDownload.mockResolvedValue({
      kind: "preparing",
      message: "Still being prepared.",
    });
    button();
    await click(screen.getByTestId("dl"));
    expect(screen.getByRole("status").textContent).toBe("Still being prepared.");
  });

  it("failed: an alert and Try again, which asks with ?retry=1 and then says it is being prepared", async () => {
    lib.fetchFileDownload
      .mockResolvedValueOnce({ kind: "failed", message: "Couldn’t prepare the file." })
      .mockResolvedValueOnce({ kind: "preparing", message: "Being prepared." });
    button();
    await click(screen.getByTestId("dl"));
    expect(screen.getByRole("alert").textContent).toContain("Couldn’t prepare the file.");
    await click(screen.getByTestId("dl-retry"));
    expect(lib.fetchFileDownload).toHaveBeenLastCalledWith("/api/admin/invoices/abc?retry=1");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Being prepared.");
  });

  it("failed where the caller can't ask again: the alert only, no Try again", async () => {
    lib.fetchFileDownload.mockResolvedValue({
      kind: "failed",
      message: "Couldn’t prepare the file. Our team has been told.",
    });
    button(false);
    await click(screen.getByTestId("dl"));
    expect(screen.getByRole("alert").textContent).toContain("Our team has been told.");
    expect(screen.queryByTestId("dl-retry")).toBeNull();
  });

  it("signed out or a network error: a plain alert", async () => {
    lib.fetchFileDownload.mockResolvedValueOnce({ kind: "signed-out" }).mockResolvedValueOnce({
      kind: "error",
      message: "We couldn’t download the file. Please try again.",
    });
    button();
    await click(screen.getByTestId("dl"));
    expect(screen.getByRole("alert").textContent).toBe(
      "Your session has ended. Sign in again to download it.",
    );
    await click(screen.getByTestId("dl"));
    expect(screen.getByRole("alert").textContent).toBe(
      "We couldn’t download the file. Please try again.",
    );
  });
});
