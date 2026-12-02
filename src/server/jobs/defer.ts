import "server-only";

/**
 * Thrown by a job handler that must wait until a set time on purpose (P2-11: an email over the day's budget
 * waits for the next UK day). The worker parks the job (BullMQ delayed, same job id, no attempt used), marks
 * its outbox row `deferred_until` so the lost-job sweep leaves it alone, and runs it again at `until`.
 */
export class JobDeferral extends Error {
  constructor(
    readonly until: Date,
    readonly reason: string,
  ) {
    super(`deferred until ${until.toISOString()}: ${reason}`);
    this.name = "JobDeferral";
  }
}
