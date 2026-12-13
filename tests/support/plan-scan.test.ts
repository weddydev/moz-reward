import { describe, expect, it } from "vitest";
import { unkeyedScans } from "./plan-scan";

/**
 * [P4-08] C-312 (KI-358): `unkeyedScans` is a gate, so it ships with one negative fixture per form it must catch,
 * and positive fixtures for the shapes it must not mistake for one (TESTING §7). Plans are EXPLAIN text as Postgres
 * prints it.
 */
const T = ["ledger_entries", "receipts"] as const;

describe("[P4-08] unkeyedScans (C-312, KI-358)", () => {
  it("[P4-08] flags a Seq Scan of a listed table", () => {
    const plan = [
      "Limit  (cost=0.00..10.00 rows=1 width=4)",
      "  ->  Seq Scan on ledger_entries l  (cost=0.00..460288.00 rows=25435 width=46)",
      "        Filter: (shop_id = (InitPlan 1).col1)",
    ].join("\n");
    expect(unkeyedScans(plan, T)).toEqual([
      "->  Seq Scan on ledger_entries l  (cost=0.00..460288.00 rows=25435 width=46)",
    ]);
  });

  it("[P4-08] flags an Index Scan with only a Filter (a walk over the whole index)", () => {
    const plan = [
      "Nested Loop Left Join  (cost=0.59..3432.17 rows=1 width=124)",
      "  Join Filter: (ledger_entries.idempotency_key = ((point_requests.id)::text || ':earn'::text))",
      "  ->  Index Scan using ledger_entries_idempotency_key_uq on ledger_entries  (cost=0.15..3394.80 rows=187 width=36)",
      "        Filter: ((shop_id = (InitPlan 31).col1) OR (InitPlan 33).col1)",
    ].join("\n");
    expect(unkeyedScans(plan, T)).toHaveLength(1);
  });

  it("[P4-08] flags an Index Only Scan with no Index Cond", () => {
    const plan =
      "  ->  Index Only Scan using receipts_shop_created_idx on receipts r  (cost=0.29..900.00 rows=5000 width=16)";
    expect(unkeyedScans(plan, T)).toHaveLength(1);
  });

  it("[P4-08] flags a Bitmap Heap Scan with no Recheck Cond", () => {
    const plan = [
      "Bitmap Heap Scan on ledger_entries  (cost=10.00..500.00 rows=100 width=8)",
      "  ->  Bitmap Index Scan on ledger_entries_created_idx  (cost=0.00..9.00 rows=100 width=0)",
      "        Index Cond: (created_at > now())",
    ].join("\n");
    // The child's Index Cond isn't credited to the parent heap scan.
    expect(unkeyedScans(plan, T)).toEqual([
      "Bitmap Heap Scan on ledger_entries  (cost=10.00..500.00 rows=100 width=8)",
    ]);
  });

  it("[P4-08] an unkeyed parent isn't saved by a keyed child below it", () => {
    const plan = [
      "Nested Loop  (cost=0.42..800.00 rows=10 width=8)",
      "  ->  Index Scan using receipts_pkey on receipts r  (cost=0.15..700.00 rows=10 width=16)",
      "        Filter: (shop_id = (InitPlan 1).col1)",
      "  ->  Index Scan using ledger_entries_receipt_idx on ledger_entries l  (cost=0.27..8.29 rows=1 width=8)",
      "        Index Cond: (receipt_id = r.id)",
    ].join("\n");
    expect(unkeyedScans(plan, T)).toEqual([
      "->  Index Scan using receipts_pkey on receipts r  (cost=0.15..700.00 rows=10 width=16)",
    ]);
  });

  it("[P4-08] passes keyed lookups: a constant Index Cond, a parameterised inner one, a Bitmap Heap Scan with Recheck Cond", () => {
    const plan = [
      "Limit  (cost=3.90..20.00 rows=1 width=124)",
      "  InitPlan 1",
      "    ->  Result  (cost=0.00..0.26 rows=1 width=16)",
      "  ->  Nested Loop Left Join  (cost=0.59..17.00 rows=1 width=124)",
      "        ->  Index Scan using receipts_pkey on receipts  (cost=0.15..8.17 rows=1 width=48)",
      "              Index Cond: (id = '01a26e26-65eb-74e4-9ebd-3bda3d6ba63a'::uuid)",
      "              Filter: (shop_id = (InitPlan 1).col1)",
      "        ->  Index Scan using ledger_entries_idempotency_key_uq on ledger_entries l  (cost=0.42..10.59 rows=1 width=4)",
      "              Index Cond: (idempotency_key = '01a26e26-6524-7744-b20f-7d2b68d0d151:earn'::text)",
      "        ->  Index Scan using ledger_entries_request_idx on ledger_entries l2  (cost=0.42..8.44 rows=1 width=4)",
      "              Index Cond: (request_id = pr.id)",
      "  ->  Bitmap Heap Scan on ledger_entries l3  (cost=4.30..12.00 rows=3 width=8)",
      "        Recheck Cond: (membership_id = m.id)",
      "        ->  Bitmap Index Scan on ledger_entries_membership_created_idx  (cost=0.00..4.30 rows=3 width=0)",
      "              Index Cond: (membership_id = m.id)",
    ].join("\n");
    expect(unkeyedScans(plan, T)).toEqual([]);
  });

  it("[P4-08] ignores other tables, an index named after a listed table, and InitPlan/SubPlan lines", () => {
    const plan = [
      "Seq Scan on shop_staff  (cost=0.00..1.10 rows=1 width=16)",
      "  SubPlan 2",
      "    ->  Seq Scan on ledger_entries_2026_12  (cost=0.00..1.00 rows=1 width=0)",
      "  ->  Bitmap Index Scan on ledger_entries_request_idx  (cost=0.00..4.30 rows=3 width=0)",
    ].join("\n");
    expect(unkeyedScans(plan, T)).toEqual([]);
  });
});
