import { expect, test } from "./support/test";
import { judgePage, SYNTHETIC_PAGES } from "../../scripts/lib/synthetic-check";

/**
 * P5-12 step D: the pages the synthetic checks load pass the checks' own rules on the production build (status 200,
 * HTML, the page title, private signed-in pages, no session cookie for anonymous visits), so a renamed title or a
 * redirect fails here before it fails the timer on the host. Signed in as a customer with no profile and no
 * membership, like the sealed test account (design check L4).
 */
test("[P5-12] the synthetic checks' pages pass their rules (anonymous, then a customer with no profile)", async ({
  page,
  signInAs,
}) => {
  const anonymous = SYNTHETIC_PAGES.filter((p) => !p.signedIn);
  for (const p of anonymous) {
    const res = await page.request.get(p.path, { maxRedirects: 0 });
    const verdict = judgePage(p, {
      status: res.status(),
      headers: new Headers(res.headersArray().map((h) => [h.name, h.value] as [string, string])),
      body: await res.text(),
    });
    expect(verdict, p.path).toEqual({ ok: true, detail: "status 200" });
  }
  await signInAs("customer", { profile: false });
  for (const p of SYNTHETIC_PAGES.filter((x) => x.signedIn)) {
    const res = await page.request.get(p.path, { maxRedirects: 0 });
    const verdict = judgePage(p, {
      status: res.status(),
      headers: new Headers(res.headersArray().map((h) => [h.name, h.value] as [string, string])),
      body: await res.text(),
    });
    expect(verdict, p.path).toEqual({ ok: true, detail: "status 200" });
  }
});
