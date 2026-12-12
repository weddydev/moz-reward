import { describe, expect, it } from "vitest";
import { installMode } from "./install-mode";

describe("[P1-02] the install button (fix-qa-1212 Visitor 4)", () => {
  it("[fix-qa-1212] hidden once installed, whatever the browser offers", () => {
    expect(installMode({ standalone: true, ios: false, promptReady: true })).toBe("hidden");
    expect(installMode({ standalone: true, ios: true, promptReady: false })).toBe("hidden");
  });

  it("[fix-qa-1212] the browser's own prompt when it offered one; the iOS guide on iPhone/iPad; else nothing", () => {
    expect(installMode({ standalone: false, ios: false, promptReady: true })).toBe("prompt");
    expect(installMode({ standalone: false, ios: true, promptReady: false })).toBe("ios-guide");
    expect(installMode({ standalone: false, ios: false, promptReady: false })).toBe("hidden");
  });
});
