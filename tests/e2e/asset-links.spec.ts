import { expect, test } from "./support/test";

test("[P5-04] asset links answer JSON at once, with no redirect, and trust no app until a key is configured", async ({
  request,
}) => {
  const res = await request.get("/.well-known/assetlinks.json", { maxRedirects: 0 });
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("application/json");
  expect(await res.json()).toEqual([]);
});
