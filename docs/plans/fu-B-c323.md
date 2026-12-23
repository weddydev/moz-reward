# fu-B-c323: closing the moved shops' team sign-ins on staging (C-323)

_Security design check 23 Dec 2026: PASS with 4 MUST (M) and 7 SHOULD (S) points; re-check: 1 MUST (`--accept`) and 5
SHOULD. All taken below. Decided by H-138 (8).
Temporary with the shop-move tool (T-34)._

**Goal.** After the UK demo shops have moved to production (P6-01), `close-sign-in --commit` leaves no owner or staff
account of those shops open on staging without a human's recorded yes, and only then exits 0. Platform admins stay
refused. `admin_block_user` keeps refusing every team account (0131, P4-09).

## Database (one migration, 0152 or the next free number)

`admin_block_moved_team(p_id uuid, p_user uuid) RETURNS text`: SECURITY DEFINER, fixed `search_path`, `lock_timeout` set
in the migration, owned by the NOLOGIN `moz_account_block`, EXECUTE revoked from PUBLIC and granted to `moz_app` only.

1. The caller is an admin owner or support, as in `admin_block_user` (both can already suspend, restore and block).
2. The `invite_accept:` advisory lock, then the user row `FOR UPDATE`: the order of 0131. `missing`, `erased`, then
   `admin` (any `admin_members` row, active or not, before the team is looked at).
3. No `shop_staff` row → `not_team`: the normal block is for them.
4. No team row may exist whose shop fails this check, else `other_shop` and nothing is written (M2). The shop
   - is `suspended`, with an open `shop_suspensions` row (`restored_at IS NULL`), and
   - has an audit row of the tool's own export (`action = 'shop.export'`, `entity = 'shop'`, `actor_role = 'system'`,
     `actor_id IS NULL`) with `at >= suspended_at` of that open suspension. An export from before a restore doesn't count.
5. Already blocked → `already`. Else an `account_blocks` row, `users.blocked_at`, sessions deleted → `blocked`.

The reason is fixed in the function, word for word `MOVED_BLOCK_REASON`, because `reconcile` knows the tool's blocks by
it; a test compares the two (S1).

**No row lock on `shops` (M1).** Suspend, restore and close lock the shop first and then need a key-share lock on the
user row for their notices, so a shop lock after the user lock can deadlock. It would also need a write right. A restore
just after the block ends in the same state as one during it, and the unblock mends both.

**New rights of `moz_account_block`,** read only, by column, each with its own SELECT policy: `shop_staff (shop_id)`;
`shops (id, status)`; `shop_suspensions (shop_id, suspended_at, restored_at)`, policy `restored_at IS NULL`;
`audit_logs (action, entity, entity_id, actor_role, actor_id, at)`, policy limited to the export rows of point 4 (M4).
Never `meta` or `ip_hash`.

**What this doesn't prove (M4).** SQL running as `moz_app` with no user set could still write such an audit row. The gate
narrows misuse; the admin check, the open suspension and the audit row of each block are the other controls.

**Ownership (S3).** `GRANT CREATE ON SCHEMA public` to the role, `ALTER FUNCTION … OWNER TO`, then `REVOKE CREATE` (the 0071
pattern, KI-120). The function joins the definer list in `tests/integration/rls.test.ts`; `db:release-check` runs.

## The tool

- **A new service function,** not a flag on `blockCustomer` (S2): exhaustive over the outcomes, one transaction with its
  `customer.block` audit row (`meta: { blockId, team: true }`), then `bumpMarketFeed()`. A test shows that nothing in
  `src/app` or `src/features` imports it. The start and end rows `shop.move_sign_in_closed` gain team counts.
- **Who is closed (M3).** The listed people, and also every account on the team of a moved shop, active or former, that
  isn't on the list: former staff who were never members, and anyone who accepted an invite after the export. They are
  closed through the same function.
  One of these who is a customer today of a shop that didn't move stays open as `other_shop` (full review, M1): they have
  no account on production.
- **Who said no to the move** (`--exclude-user`) is never closed by the tool: the export writes their ids into the sealed
  list as `excluded`. The database would close such a team account, so the tool sorts them out first. Only those on a
  moved shop's team affect the exit code; the other objectors are a count. The list's `format` becomes 2, so a list
  without `excluded` is refused, never read as "nobody objected" (no real list exists yet).
- **What stays open is a human's call (S4):** `other_shop`, `excluded` and `admin` accounts are listed by id, and
  `--accept <id,…>` records a human's yes for them:
  - only with `--commit`, checked against a fresh read before the start row and the first block; a wrong id exits 2 with
    nothing written;
  - only for those three states. An `open` or `team` id is refused, so it can never stop an account being closed;
  - the accepted ids and their states are in the end audit row. An account found open during the run that wasn't accepted
    still gives exit 1;
  - the host script checks the ids' form, shows them in its question and keeps `--admin <id>` first.
- **Exit codes (S5).** `--commit`: 0 when nobody is open, or each one who is has been accepted; else 1. A dry run writes
  nothing, prints how many it would close and who would stay open and why, and exits 1 while anyone is open.
- `reconcile --sign-ins`, and so `finish`, counts the same people, not only the listed ones (M3).
  `finish` shows a count, so accepted accounts still appear there as open; the runbook text says so.
- The admin screens don't get this path.

## Failure modes

- Cut off halfway: a second run takes up the rest; blocked accounts answer `already`.
- An invite accepted at the same moment: waits on the advisory lock, then sees the block. One accepted later by someone
  else: found by the next run and by `finish`.
- **Undo (S6):** `admin_unblock_user` on the admin's customer page, for staff who aren't customers too. It clears the
  block; the person signs in again and has their old team rights at once. So lift the team blocks **before** restoring a
  shop, or it reopens with its owner locked out.
- On production the function is there but inert: `export` and `close-sign-in` are refused outside staging, and an import
  writes `shop.import`, never `shop.export`. A dry-run export writes no `shop.export` row either.
- The row proves a committed export, not a finished import. The host script refuses to close before the import.

## Tests

- **Integration, the function:** owner, staff, former staff, two moved shops, one moved and one trading shop, suspended
  but not exported, exported but restored, exported then restored then suspended again (`other_shop`), a forged audit row
  with an actor, an admin who is also on a team, support role, plain customer, erased, blocked before.
- **Integration, races:** a restore at the same time (either order, no deadlock), an invite accepted at the same time.
- **Integration, the tool:** former-only member, invite accepted after the export, excluded owner stays open, `--accept` of an
  `other_shop`, `excluded` and `admin` account, of a `team` id (refused, nothing written), its ids in the audit row, a
  format 1 list refused, second run, dry run writes nothing, audit counts, unblock then sign in.
- **Authz:** refused without the admin scope; EXECUTE list; the role's new columns and nothing more.
- **Rehearsal:** `close-sign-in` ends with exit 0 and no team account open; `finish` agrees.

## Removal (S7)

After P6-01 a migration drops the function, its policies and the column rights added here; `progress/TEMPORARY.md` T-34
names them. `shop_staff (user_id)` and its 0131 policy stay, because `admin_block_user` needs them. Blocks made by then
stay and can still be lifted.

## Steps

- **A.** Migration, definer list, function tests. **B.** List format, service, CLI, host script. **C.** Rehearsal, runbook
  text, T-34; full diff review by `security-reviewer`; `gate:task`; landing.
