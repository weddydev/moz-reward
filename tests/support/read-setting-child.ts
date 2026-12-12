/**
 * Child process for tests/integration/content-settings-admin.test.ts (P4-09 plan §6, decision 6): a second process
 * with its own Redis and database connections. Each line on stdin names a content key; the process answers with one
 * line, `VALUE <json>`, read through `readSetting` (the shared redis-cache, then the database).
 */
import { createInterface } from "node:readline";
import type { ContentSettingKey } from "@/lib/content-settings";
import { readSetting } from "@/server/services/content-settings";

async function main(): Promise<void> {
  process.stdout.write("READY\n");
  for await (const line of createInterface({ input: process.stdin })) {
    const key = line.trim();
    if (key === "exit") break;
    const value = await readSetting(key as ContentSettingKey);
    process.stdout.write(`VALUE ${JSON.stringify(value)}\n`);
  }
  process.exit(0);
}

void main();
