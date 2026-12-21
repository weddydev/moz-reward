import { describe, expect, it } from "vitest";
import {
  DEMO_NOTICE,
  DEMO_NOTICE_KEY,
  DEMO_TERMS_PATH,
  demoNoticeKey,
  isDemoNoticeHidden,
  rememberSeen,
  shouldAutoOpen,
  textVersion,
  type NoticeStorage,
} from "./demo-notice";

function memory(): NoticeStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}
const blocked = (): NoticeStorage => {
  throw new DOMException("The operation is insecure.", "SecurityError");
};

describe("[DI-04] the demo notice's words and version", () => {
  it("is the drafted text word for word, in one place", () => {
    expect(DEMO_NOTICE.title).toBe("This is a demo version of Moz Rewards.");
    expect(DEMO_NOTICE.paragraphs.join(" ")).toBe(
      "It is provided only so you can see how the service works. It is not the final service: features, content and data may change or be removed. The legal, privacy and regulatory requirements of your country will be met in the full release before it launches there. Please don't rely on it for real business. For shops outside the UK, the information entered is used only for this demo, is stored on servers in Europe, and is deleted after the demo; you can ask us to delete it sooner.",
    );
    expect(DEMO_TERMS_PATH).toBe("/demo-terms");
  });

  it("derives the storage key from the text: a changed word is a new version, the same text the same key", () => {
    expect(DEMO_NOTICE_KEY).toMatch(/^moz:demo-notice:[0-9a-f]{8}$/);
    expect(demoNoticeKey({ ...DEMO_NOTICE })).toBe(DEMO_NOTICE_KEY);
    const changed = { ...DEMO_NOTICE, paragraphs: [...DEMO_NOTICE.paragraphs, "One more line."] };
    expect(demoNoticeKey(changed)).not.toBe(DEMO_NOTICE_KEY);
    expect(textVersion("a")).not.toBe(textVersion("b"));
    expect(textVersion("")).toBe("811c9dc5");
  });

  it("hides on the admin console only", () => {
    expect(isDemoNoticeHidden("/admin")).toBe(true);
    expect(isDemoNoticeHidden("/admin/shops/1")).toBe(true);
    for (const p of ["/", "/market", "/join", "/me", "/dashboard", "/s/abc", "/administrator"])
      expect(isDemoNoticeHidden(p), p).toBe(false);
  });
});

describe("[DI-04] the first-visit rule", () => {
  it("opens until this wording is remembered, then never again on this device", () => {
    const s = memory();
    expect(shouldAutoOpen(() => s, false)).toBe(true);
    rememberSeen(() => s);
    expect(s.data.get(DEMO_NOTICE_KEY)).toBe("1");
    expect(shouldAutoOpen(() => s, false)).toBe(false);
    // A new wording has a new key: shown once more.
    expect(shouldAutoOpen(() => s, false, "moz:demo-notice:00000000")).toBe(true);
  });

  it("storage blocked: opens once per page load, never again on a navigation, and remembering doesn't throw", () => {
    expect(shouldAutoOpen(blocked, false)).toBe(true);
    expect(shouldAutoOpen(blocked, true)).toBe(false);
    expect(() => {
      rememberSeen(blocked);
    }).not.toThrow();
  });

  it("already shown this page load: never twice, even with an empty storage", () => {
    expect(shouldAutoOpen(() => memory(), true)).toBe(false);
  });
});
