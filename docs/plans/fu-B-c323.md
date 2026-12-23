# fu-B-c323: closing the moved shops' team sign-ins on staging (C-323)

_DRAFT, before the security design check. Decided by H-138 (8), 23 Dec 2026. Temporary with the shop-move tool (T-34)._

**Goal.** After the UK demo shops have moved to production (P6-01), `close-sign-in --commit` leaves no owner or staff
account of those shops open on staging and exits 0. Platform admins stay refused. `admin_block_user` keeps refusing
every team account (0131, P4-09).

## Database (one migration, 0152 or the next free number)

`admin_block_moved_team(p_id uuid, p_user uuid, p_reason text) RETURNS text`: SECURITY DEFINER, fixed `search_path`,
owned by the NOLOGIN `moz_account_block`, EXECUTE revoked from PUBLIC and granted to `moz_app` only.

1. Same guards, in the same order, as `admin_block_user`: caller is an admin owner or support; reason 10–500
   characters; the `invite_accept:` advisory lock; the user row `FOR UPDATE`; `missing`, `erased`, `admin`.
2. Nobody on a team → `not-team` (the normal block is for them).
3. Every shop the account is on, as active or former staff, must be frozen AND exported: status `suspended`, and an audit
   row `shop.export` for that shop. One shop that isn't → `other-shop`; nothing is written, a human decides.
   The shop rows are read `FOR SHARE`, so none is restored between the check and the block.
4. Already blocked → `already`. Else as today: an `account_blocks` row, `users.blocked_at`, sessions deleted → `blocked`.

New rights for `moz_account_block`, read only, by column, each with its policy: `shop_staff (shop_id)`,
`shops (id, status)` (plus what `FOR SHARE` needs), `audit_logs (action, entity, entity_id)` limited by policy to
`shop.export` rows.

## The tool

- `closeSignIn` blocks `open` accounts as now, then `team` accounts through the new function, each in one transaction
  with its own `customer.block` audit row that names the account as a team member.
- `SignInState` gains `other-shop` for the report. Exit 0 only when nobody on the list is left open.
- The admin screens and `blockCustomer` don't get this path.

## Failure modes

- Cut off halfway: a second run takes up the rest; blocked accounts answer `already`.
- A member of a moved team who also works in a shop that didn't move: refused and listed.
- An invite accepted at the same moment: waits on the advisory lock, then sees the block.
- A mistaken block: `admin_unblock_user`, as for any account.
- On production the function exists but answers `other-shop`: no shop there has a `shop.export` row.

## Tests

Integration: owner, staff, former staff, two moved shops, one moved and one trading shop, suspended but not exported,
exported but restored, admin who is also on a team, support role, plain customer, erased, second run, a restore running
at the same time, an invite accepted at the same time. Authz: refused without the admin scope; EXECUTE list; the owner
role's new columns and nothing more. Rehearsal: `close-sign-in` ends with exit 0 and no open team account.

## Removal

After P6-01 (T-34) a migration drops the function, its policies and the added column rights.

## Questions for the design check

1. Is reading `audit_logs` from this role acceptable, or is there a better proof that a shop was exported?
2. Should a support admin be allowed, or the admin owner only?
3. Does `admin_unblock_user` undo a team block safely (sessions, staff rights, invites)?
4. Does a dry-run export also write `shop.export`? Then that row would not prove a real export.
