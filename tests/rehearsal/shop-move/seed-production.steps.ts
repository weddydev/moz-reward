import { beforeAll, it } from "vitest";
import { approvedVisit } from "@/server/testing/visits";
import { openDatabase } from "./facts";
import { makeMembership } from "../../fixtures/factories";
import { addPhotos, movable, person } from "../../support/shop-move-fixtures";

beforeAll(openDatabase);

it("[P6-01] rehearsal: production has two shops of its own", async () => {
  const own = await movable({ trading: true });
  await addPhotos(own.shop.id);
  const other = await movable({ trading: true, member: own.member });
  for (let i = 0; i < 4; i++) {
    const p = await person(`here${String(i)}`, `+44791112${String(5_000 + i)}`);
    const m = await makeMembership(p.id, i % 2 ? own.shop.id : other.shop.id);
    for (let v = 0; v < 6; v++) await approvedVisit(m, { amountPence: 250 });
  }
});
