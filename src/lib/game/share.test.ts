import { describe, expect, it, vi } from "vitest";
import { gameShareText, shareScore } from "./share";

const ORIGIN = "https://moz.example";

describe("[P4-06] sharing a game score", () => {
  it("[P4-06] uses the Web Share API with the score and the game link only", async () => {
    const share = vi.fn(async () => {});
    expect(await shareScore(12, ORIGIN, { share })).toBe("shared");
    expect(share).toHaveBeenCalledWith({
      title: "Stack the Gold",
      text: "I stacked 12 gold bars in Stack the Gold on Moz Rewards.",
      url: "https://moz.example/game",
    });
  });

  it("[P4-06] falls back to copying the link when there is no Web Share", async () => {
    const writeText = vi.fn(async () => {});
    expect(await shareScore(1, ORIGIN, { clipboard: { writeText } })).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(
      "I stacked 1 gold bar in Stack the Gold on Moz Rewards. https://moz.example/game",
    );
  });

  it("[P4-06] a cancelled share copies nothing; a refused share falls back to the copy", async () => {
    const writeText = vi.fn(async () => {});
    const cancel = vi.fn(async () => {
      throw new DOMException("cancelled", "AbortError");
    });
    expect(await shareScore(3, ORIGIN, { share: cancel, clipboard: { writeText } })).toBe(
      "cancelled",
    );
    expect(writeText).not.toHaveBeenCalled();
    const refuse = vi.fn(async () => {
      throw new DOMException("no", "NotAllowedError");
    });
    expect(await shareScore(3, ORIGIN, { share: refuse, clipboard: { writeText } })).toBe("copied");
  });

  it("[P4-06] nothing available, or the copy refused: failed (the UI says so)", async () => {
    expect(await shareScore(3, ORIGIN, {})).toBe("failed");
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    expect(await shareScore(3, ORIGIN, { clipboard: { writeText } })).toBe("failed");
  });

  it("[P4-06] large scores read with separators and the text carries no personal data", () => {
    expect(gameShareText(1234)).toBe("I stacked 1,234 gold bars in Stack the Gold on Moz Rewards.");
    expect(gameShareText(0)).toBe("I stacked 0 gold bars in Stack the Gold on Moz Rewards.");
  });
});
