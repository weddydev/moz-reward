/**
 * `pnpm email:preview` (P2-11 Verify): sends one sample of every registry template to Mailpit, so each can be
 * opened there (HTML and plain text) and checked at mobile width. Local and test only, through SMTP (Mailpit):
 * it refuses any other environment or provider, so it can never mail a real address or spend the email budget.
 */
import "./load-env";
import { EMAIL_TEMPLATE_IDS } from "@/server/emails/registry";
import { emailSamples } from "@/server/emails/samples";
import { sendTemplate } from "@/server/emails/send";
import { env } from "@/server/env";
import { emailProvider } from "@/server/integrations/email";

async function main(): Promise<void> {
  const e = env();
  if ((e.APP_ENV !== "local" && e.APP_ENV !== "test") || e.EMAIL_PROVIDER !== "smtp") {
    throw new Error("email:preview runs only locally, with EMAIL_PROVIDER=smtp (Mailpit)");
  }
  const smtp = emailProvider("smtp");
  const samples = emailSamples(e.APP_URL);
  for (const id of EMAIL_TEMPLATE_IDS) {
    const out = await sendTemplate(id, `preview+${id}@test.moz.invalid`, samples[id] as never, {
      // Straight to Mailpit, outside the day's counter: a preview is not real mail.
      counts: () => Promise.resolve({ sentToday: 0, weeklyToday: 0 }),
      deliver: async (m) => {
        await smtp.send(m);
        return { via: "smtp" };
      },
    });
    process.stdout.write(`${id}: ${out.status}\n`);
  }
  process.exit(0);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
