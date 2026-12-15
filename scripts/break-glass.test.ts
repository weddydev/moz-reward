import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { breakGlassInputSchema } from "@/lib/break-glass";
import { totpCode } from "@/lib/totp-secret";
import { generate } from "./break-glass";

const dirs: string[] = [];
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "break-glass-"));
  dirs.push(dir);
  return path.join(dir, "credentials.json");
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("[P5-07] break-glass CLI generate (Q8: secrets never in argv, env or output)", () => {
  it("[P5-07] writes valid credentials to a new 0600 file with the authenticator URI", async () => {
    const out = await tempFile();
    await generate(out, "Break.Glass@Example.com", "Break-glass admin");
    if (process.platform !== "win32") expect((await stat(out)).mode & 0o777).toBe(0o600);
    const parsed = breakGlassInputSchema.parse(JSON.parse(await readFile(out, "utf8")));
    expect(parsed.email).toBe("break.glass@example.com");
    expect(parsed.password.length).toBeGreaterThanOrEqual(40);
    expect(parsed.otpauthUri).toMatch(/^otpauth:\/\/totp\/Moz%20Rewards/);
    expect(totpCode(parsed.totpSecret)).toMatch(/^\d{6}$/);
  });

  it("[P5-07] never overwrites an existing file, and two runs never share a secret", async () => {
    const out = await tempFile();
    await writeFile(out, "keep me", "utf8");
    await expect(generate(out, "a@example.com", "x")).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(out, "utf8")).toBe("keep me");
    const [a, b] = [await tempFile(), await tempFile()];
    await generate(a, "a@example.com", "x");
    await generate(b, "a@example.com", "x");
    const read = async (f: string) =>
      breakGlassInputSchema.parse(JSON.parse(await readFile(f, "utf8")));
    const [ja, jb] = [await read(a), await read(b)];
    expect(ja.password).not.toBe(jb.password);
    expect(ja.totpSecret).not.toBe(jb.totpSecret);
  });
});
