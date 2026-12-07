/**
 * `node cli/queue-lag.mjs` (P2-16 step G): one reading of every BullMQ queue's backlog, the same numbers the health
 * monitor puts on the System page (`queueStats`). `gate:phase --part staging` samples it over SSH while the k6
 * smoke runs (TESTING §5: queue lag < 60 s). Prints queue names and counts only; exit 0 = read, 1 = Redis failed.
 * On the host: `sudo docker exec moz-<env>-worker-1 node cli/queue-lag.mjs`.
 */
import "./load-env";
import { isDirectRun } from "@/lib/is-direct-run";
import { queueStats } from "@/server/jobs/health-monitor";
import { closeQueues } from "@/server/jobs/queues";
import { errorSummary } from "@/server/jobs/redact";
import { formatQueueLag } from "./lib/queue-lag-lines";

async function main(): Promise<number> {
  const rows = await queueStats(new Date());
  for (const line of formatQueueLag(rows)) console.warn(line);
  return 0;
}

if (isDirectRun(import.meta.url)) {
  void main()
    .catch((err: unknown) => {
      console.error(`queue-lag: failed: ${errorSummary(err)}`);
      return 1;
    })
    .then(async (code) => {
      await closeQueues().catch(() => undefined);
      process.exit(code);
    });
}
