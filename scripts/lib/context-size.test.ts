import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { band, contextTokens, logPath } from "./context-size.mjs";

const entry = (tokens: number) =>
  JSON.stringify({
    type: "assistant",
    message: {
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: 998,
        cache_read_input_tokens: tokens - 1000,
      },
    },
  });

describe("context-size: the warning for a session that has grown too long", () => {
  let dir: string;
  let log: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "moz-ctx-"));
    log = path.join(dir, "session-1.jsonl");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const hook = (input: unknown) =>
    spawnSync("node", ["scripts/lib/context-size.mjs"], {
      input: typeof input === "string" ? input : JSON.stringify(input),
      encoding: "utf8",
      env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir },
    });

  it("[P0-14] reads the newest request, past a cut-off first line and other entries", () => {
    const text = [`"usage": cut off`, entry(90_000), entry(160_000), `{"type":"user"}`].join("\n");
    expect(contextTokens(text)).toBe(160_000);
    expect(contextTokens("")).toBe(0);
  });

  it("[P0-14] warns from 150k on and again every 25k", () => {
    expect([149_999, 150_000, 174_999, 175_000, 200_000].map(band)).toEqual([0, 1, 1, 2, 3]);
  });

  it("[P0-14] measures a helper's own log, and refuses an odd helper id", () => {
    expect(logPath({ transcript_path: "/x/s.jsonl" })).toBe("/x/s.jsonl");
    expect(logPath({ transcript_path: "/x/s.jsonl", agent_id: "a1" })).toBe(
      path.join("/x/s", "subagents", "agent-a1.jsonl"),
    );
    expect(logPath({ transcript_path: "/x/s.jsonl", agent_id: "../../etc" })).toBe("");
  });

  it("[P0-14] says it once per band, is quiet below the limit, and warns again after a compaction", () => {
    const say = (tokens: number) => {
      writeFileSync(log, entry(tokens));
      return hook({ transcript_path: log }).stdout;
    };
    expect(say(100_000)).toBe("");
    expect(say(152_000)).toContain("152k tokens");
    expect(say(153_000)).toBe("");
    expect(say(180_000)).toContain("180k tokens");
    expect(say(40_000)).toBe("");
    expect(say(151_000)).toContain("151k tokens");
  });

  it("[P0-14] a helper is told to report back, not to checkpoint", () => {
    mkdirSync(path.join(dir, "session-1", "subagents"), { recursive: true });
    writeFileSync(path.join(dir, "session-1", "subagents", "agent-a1.jsonl"), entry(155_000));
    writeFileSync(log, entry(20_000));
    const out = hook({ transcript_path: log, agent_id: "a1" }).stdout;
    expect(out).toContain("short report");
    expect(out).not.toContain("/checkpoint");
  });

  it("[P0-14] never fails a tool call: bad input or a missing log ends quietly with 0", () => {
    for (const input of ["", "not json", {}, { transcript_path: path.join(dir, "none.jsonl") }]) {
      const r = hook(input);
      expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    }
  });
});
