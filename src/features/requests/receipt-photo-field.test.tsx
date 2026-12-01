// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as UploadClient from "@/features/uploads/upload-client";
import type { ReceiptPhotoState } from "./ReceiptPhotoField";

const client = vi.hoisted(() => ({ uploadImage: vi.fn() }));
vi.mock("@/features/uploads/upload-client", async (orig) => ({
  ...(await orig<typeof UploadClient>()),
  uploadImage: client.uploadImage,
}));

const { ReceiptPhotoField } = await import("./ReceiptPhotoField");

const SHOP = "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11";
const UPLOAD = "6f1f2b0e-7c11-4c39-9a51-0b5f6c1e6a4e";
const photo = (type = "image/jpeg", size = 2048): File =>
  new File([new Uint8Array(size)], "receipt.jpg", { type });

beforeAll(() => {
  Object.assign(URL, { createObjectURL: () => "blob:receipt", revokeObjectURL: () => undefined });
});
beforeEach(() => {
  client.uploadImage.mockReset();
});

async function choose(file: File): Promise<void> {
  await act(async () => {
    fireEvent.change(screen.getByTestId("receipt-photo-input"), { target: { files: [file] } });
    await Promise.resolve();
  });
}

function setup(): { states: ReceiptPhotoState[] } {
  const states: ReceiptPhotoState[] = [];
  render(<ReceiptPhotoField shopId={SHOP} onChange={(s) => states.push(s)} />);
  return { states };
}

describe("[P2-05] approve form receipt photo (C-96)", () => {
  it("uploads as a private receipt without waiting for processing, holds Approve while it goes, then hands over the id", async () => {
    let finish: (v: unknown) => void = () => undefined;
    client.uploadImage.mockReturnValue(new Promise((r) => (finish = r)));
    const { states } = setup();
    await choose(photo());
    expect(client.uploadImage).toHaveBeenCalledWith(
      expect.objectContaining({ shopId: SHOP, purpose: "receipt", waitForReady: false }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Uploading…");
    expect(states.at(-1)).toEqual({ uploadId: null, busy: true });
    await act(async () => {
      finish({ ok: true, uploadId: UPLOAD, previewUrl: null });
      await Promise.resolve();
    });
    expect(screen.getByRole("status")).toHaveTextContent("Photo added.");
    expect(states.at(-1)).toEqual({ uploadId: UPLOAD, busy: false });
  });

  it("Remove drops the photo (and aborts one still uploading): the approval goes without it", async () => {
    let signal: AbortSignal | undefined;
    client.uploadImage.mockImplementation((args: { signal: AbortSignal }) => {
      signal = args.signal;
      return new Promise(() => undefined);
    });
    const { states } = setup();
    await choose(photo());
    await act(async () => {
      fireEvent.click(screen.getByTestId("receipt-photo-remove"));
      await Promise.resolve();
    });
    expect(signal?.aborted).toBe(true);
    expect(screen.getByTestId("receipt-photo-add")).toBeTruthy();
    expect(states.at(-1)).toEqual({ uploadId: null, busy: false });
  });

  it("a wrong type or an oversized file is refused before any upload; a refused upload shows its words", async () => {
    setup();
    await choose(photo("application/pdf"));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a JPEG, PNG, WebP or HEIC photo.");
    await choose(photo("image/jpeg", 9 * 1024 * 1024));
    expect(screen.getByRole("alert")).toHaveTextContent("That photo is over 8 MB.");
    expect(client.uploadImage).not.toHaveBeenCalled();
    client.uploadImage.mockResolvedValue({ ok: false, message: "Too many uploads. Try later." });
    await choose(photo());
    expect(screen.getByRole("alert")).toHaveTextContent("Too many uploads. Try later.");
    expect(screen.getByTestId("receipt-photo-add")).toBeTruthy();
  });
});
