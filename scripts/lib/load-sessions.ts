import "server-only";
import { generateRandomString, makeSignature } from "better-auth/crypto";
import { sql } from "drizzle-orm";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { dbAs } from "@/server/db/client";
import {
  LOAD_EMAIL_DOMAIN,
  LOAD_ID_PREFIX,
  LOAD_SCAN_SHOP_INDEX,
  LOAD_SIZES,
  loadId,
} from "@/server/db/load-seed";
import { recordAudit } from "@/server/services/audit";

/**
 * Session minting for the load test (P2-16 step H; binding design check DECISIONS "P2-16 H"). CLI-only: nothing
 * under `src/` imports this file (a unit test proves it), so no request path can reach it.
 *
 * - Every run first deletes all load sessions, then mints new ones: earlier tokens stop working.
 * - **Staff:** inserted as moz_auth (Better Auth's own role) after repeating the session hook's checks in the same
 *   transaction (refused: blocked or erased, not a load email or id, a team row outside the load shops, an admin
 *   row, any password, TOTP or passkey). `mfaVerified` true, created now (the 12 h staff limit counts from here),
 *   expiring in {@link LOAD_SESSION_HOURS} hours. Better Auth's `createSession` would refuse them: its hook allows
 *   staff sessions only from the password + second factor endpoints.
 * - **Customers:** Better Auth's own `internalAdapter.createSession`, which runs our session hooks.
 * - Cookies are signed exactly as better-call's `setSignedCookie` does: `encodeURIComponent(token + "." + HMAC)`.
 * - Nothing here logs a token, cookie or email.
 *
 * **Refresh gap (KNOWN_ISSUES):** the first `getSession` on a session older than a day before its expiry moves
 * `expiresAt` to now + 30 days, so the 4-hour expiry is only the starting point; the runner removes every load
 * session when k6 exits (`--remove` in a trap) and checks none is left.
 */

export const LOAD_SESSION_HOURS = 4;
const MAX_CUSTOMERS = 5_000;

export type LoadTokens = {
  cookieName: string;
  expiresAt: string;
  staff: { shopId: string; role: "owner" | "staff"; cookie: string }[];
  /** The load customer's user id (k6 maps it to the shop via the seed's fixed pattern). */
  customers: { userId: string; cookie: string }[];
};

const like = `${LOAD_ID_PREFIX}%`;
const emailLike = `%@${LOAD_EMAIL_DOMAIN}`;

/** Deletes every load account's session; returns how many were left before. */
export async function deleteLoadSessions(): Promise<number> {
  const rows = await dbAs("auth").execute<{ id: string }>(sql`
    DELETE FROM sessions s USING users u
     WHERE s.user_id = u.id AND u.id::text LIKE ${like} AND u.email LIKE ${emailLike}
    RETURNING s.id`);
  return [...rows].length;
}

export async function countLoadSessions(): Promise<number> {
  const rows = await dbAs("auth").execute<{ n: string }>(sql`
    SELECT count(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE u.id::text LIKE ${like} AND u.email LIKE ${emailLike}`);
  return Number([...rows][0]?.n ?? 0);
}

/** The users among `userIds` that must never get a minted staff session (design check point 2). */
export async function staffRefusals(
  q: Pick<ReturnType<typeof dbAs>, "execute">,
  userIds: readonly string[],
): Promise<string[]> {
  const rows = await q.execute<{ id: string }>(sql`
    SELECT u.id FROM users u
     WHERE u.id = ANY(${textArray(userIds)}::uuid[])
       AND (u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL
            OR u.id::text NOT LIKE ${like} OR u.email NOT LIKE ${emailLike}
            OR EXISTS (SELECT 1 FROM shop_staff t WHERE t.user_id = u.id AND t.shop_id::text NOT LIKE ${like})
            OR EXISTS (SELECT 1 FROM admin_members a WHERE a.user_id = u.id)
            OR EXISTS (SELECT 1 FROM accounts c WHERE c.user_id = u.id)
            OR EXISTS (SELECT 1 FROM two_factors f WHERE f.user_id = u.id)
            OR EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = u.id))`);
  return [...rows].map((r) => r.id);
}

const textArray = (values: readonly string[]) =>
  sql`ARRAY[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]`;

async function signedCookie(token: string, secret: string): Promise<string> {
  return encodeURIComponent(`${token}.${await makeSignature(token, secret)}`);
}

type AuthContext = Awaited<ReturnType<typeof getAuth>["$context"]>;

/**
 * `customers` load customers, the scan shop's members first, then by id, through Better Auth's own
 * `createSession` (our hooks run). The launch test's probes, scans and approvals all need scan-shop members, and
 * each member may ask for points only 5 times a day (DAILY_REQUEST_CAP), so they come first. Membership is read
 * from the seed's fixed id pattern (customer g is in shop g % shops): moz_auth has no access to memberships.
 */
async function mintCustomers(
  customers: number,
  shops: number,
  expiresAt: Date,
  ctx: AuthContext,
): Promise<LoadTokens["customers"]> {
  const picked = [
    ...(await dbAs("auth").execute<{ id: string }>(sql`
      SELECT id FROM users
       WHERE id::text LIKE ${`${LOAD_ID_PREFIX}0001-%`} AND email LIKE ${emailLike}
         AND blocked_at IS NULL AND erased_at IS NULL
       ORDER BY ((('x' || right(id::text, 12))::bit(48)::bigint) % ${shops}) = ${LOAD_SCAN_SHOP_INDEX} DESC, id
       LIMIT ${customers}`)),
  ];
  if (picked.length < customers) {
    throw new Error(
      `load sessions: only ${String(picked.length)} load customer(s); run the seed first`,
    );
  }
  const out: LoadTokens["customers"] = [];
  for (const { id } of picked) {
    const session = await ctx.internalAdapter.createSession(id, false, { expiresAt }, true);
    out.push({ userId: id, cookie: await signedCookie(session.token, ctx.secret) });
  }
  return out;
}

/**
 * Re-mints every load session: deletes the old ones, then the scan shop's whole team and the first `customers`
 * load customers. Run after every seed write (a team-row change revokes sessions by trigger).
 */
export async function mintLoadSessions(
  customers: number,
  now = new Date(),
  opts: { shops?: number } = {},
): Promise<LoadTokens> {
  if (!Number.isSafeInteger(customers) || customers < 1 || customers > MAX_CUSTOMERS) {
    throw new Error(`load sessions: customers must be 1 to ${String(MAX_CUSTOMERS)}`);
  }
  const ctx = await getAuth().$context;
  const expiresAt = new Date(now.getTime() + LOAD_SESSION_HOURS * 3_600_000);
  await deleteLoadSessions();

  const scanShop = loadId("shop", LOAD_SCAN_SHOP_INDEX);
  const staff = await dbAs("auth").transaction(async (tx) => {
    // The whole active team of the scan shop: a non-load account planted in it is refused, never skipped.
    const team = [
      ...(await tx.execute<{ user_id: string; role: "owner" | "staff" }>(sql`
        SELECT user_id, role FROM shop_staff WHERE shop_id = ${scanShop}::uuid AND active ORDER BY user_id`)),
    ];
    if (team.length === 0) throw new Error("load sessions: no load team; run the seed first");
    // Lock the team's user rows first: a privilege write (team row, admin row, password, 2FA, passkey) takes a
    // KEY SHARE lock on its user, so none can commit between the checks below and the insert.
    await tx.execute(sql`
      SELECT id FROM users WHERE id = ANY(${textArray(team.map((t) => t.user_id))}::uuid[]) ORDER BY id FOR UPDATE`);
    const refused = await staffRefusals(
      tx,
      team.map((t) => t.user_id),
    );
    if (refused.length > 0) {
      throw new Error(
        `load sessions: ${String(refused.length)} staff account(s) refused; nothing minted`,
      );
    }
    const minted = team.map((t) => ({
      ...t,
      id: newId(),
      token: generateRandomString(32, "a-z", "A-Z", "0-9"),
    }));
    await tx.execute(sql`
      INSERT INTO sessions (id, token, user_id, expires_at, mfa_verified, created_at, updated_at)
      SELECT t.id, t.token, t.user_id, ${expiresAt.toISOString()}::timestamptz, true,
             ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz
        FROM unnest(${textArray(minted.map((m) => m.id))}::uuid[], ${textArray(minted.map((m) => m.token))}::text[],
                    ${textArray(minted.map((m) => m.user_id))}::uuid[])
             AS t(id, token, user_id)`);
    // One audit row per run, counts only (design check point 6): these sessions skip the sign-in audit hook.
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "load_seed.run",
      entity: "load_seed",
      // `customers` is the number asked for: if minting them fails, every load session is deleted (below).
      meta: { mode: "sessions", staff: minted.length, customers, hours: LOAD_SESSION_HOURS },
    });
    return minted;
  });

  // A failure from here on leaves no half-minted run: every load session goes, the staff ones included.
  let customerTokens: LoadTokens["customers"];
  try {
    customerTokens = await mintCustomers(customers, opts.shops ?? LOAD_SIZES.shops, expiresAt, ctx);
  } catch (err) {
    await deleteLoadSessions();
    throw err;
  }

  return {
    cookieName: ctx.authCookies.sessionToken.name,
    expiresAt: expiresAt.toISOString(),
    staff: await Promise.all(
      staff.map(async (s) => ({
        shopId: scanShop,
        role: s.role,
        cookie: await signedCookie(s.token, ctx.secret),
      })),
    ),
    customers: customerTokens,
  };
}
