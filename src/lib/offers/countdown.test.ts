import { describe, expect, it } from "vitest";
import { countdownText, estimateOffset, lastDayText } from "./countdown";

const END = Date.parse("2026-12-05T00:00:00.000Z");
const HOUR = 3_600_000;

describe("[P3-05] countdowns run on the server's clock", () => {
  it.each([-HOUR, 0, HOUR])(
    "[P3-05] a browser clock %d ms off still shows the right time left",
    (skew) => {
      const serverNow = END - 2 * HOUR;
      const offset = estimateOffset(null, serverNow, serverNow + skew);
      const tenMinutesLater = serverNow + skew + 600_000;
      expect(END - (tenMinutesLater + offset)).toBe(2 * HOUR - 600_000);
    },
  );

  it("[P3-05] a page restored from the browser's cache (an old server time) never adds time", () => {
    const clientNow = END - HOUR;
    const fresh = estimateOffset(null, clientNow, clientNow);
    // Back button ten minutes later: the same page arrives with its first render's server time.
    expect(estimateOffset(fresh, clientNow, clientNow + 600_000)).toBe(fresh);
  });

  it("[P3-05] the time left reads in hours, then minutes, then seconds, then Ended", () => {
    expect(countdownText(26 * HOUR)).toBe("Ends in 26h 0m");
    expect(countdownText(5 * HOUR + 24 * 60_000 + 31_000)).toBe("Ends in 5h 24m");
    expect(countdownText(HOUR - 1)).toBe("Ends in 59m 59s");
    expect(countdownText(9_000)).toBe("Ends in 9s");
    expect(countdownText(400)).toBe("Ends in 1s");
    expect(countdownText(0)).toBe("Ended");
    expect(countdownText(-5_000)).toBe("Ended");
  });

  it("[P3-05] an offer that runs to a UK midnight names the day before, in winter and summer time", () => {
    expect(lastDayText("2026-12-05T00:00:00.000Z")).toBe("Ends 4 Dec 2026");
    expect(lastDayText("2026-07-04T23:00:00.000Z")).toBe("Ends 4 Jul 2026");
    expect(lastDayText("2026-12-05T17:00:00.000Z")).toBe("Ends 5 Dec 2026");
  });
});

describe("[DI-03] an offer's last day on the shop's date", () => {
  it("an Indian shop's end at 02:00 is that day there, the day before in the UK", () => {
    expect(lastDayText("2026-12-29T20:30:00.000Z", "IN")).toBe("Ends 30 Dec 2026");
    expect(lastDayText("2026-12-29T20:30:00.000Z")).toBe("Ends 29 Dec 2026");
    expect(lastDayText("2026-12-29T21:00:00.000Z", "SA")).toBe("Ends 29 Dec 2026"); // midnight in Riyadh
  });
});
