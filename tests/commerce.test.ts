import { beforeAll, describe, expect, it } from "vitest";
import { initDb, db } from "../src/db.js";
import {
  createUser,
  authenticate,
  profileSchema,
  editCart,
  preview,
  place,
  changeProfile,
  track,
} from "../src/commerce.js";
let id: string;
const profile = profileSchema.parse({
  city: "Bengaluru",
  diet: "jain",
  allergens: ["peanut"],
  budget: 1000,
});
beforeAll(async () => {
  delete process.env.DATABASE_URL;
  process.env.DB_PATH = "memory://";
  await initDb();
  id = (await authenticate((await createUser(profile)).token))!;
});
describe("commerce invariant checks", () => {
  it("rejects closed restaurants and non-Jain food", async () => {
    await expect(editCart(id, "D0305", 1, "add")).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    await expect(editCart(id, "D0001", 1, "add")).rejects.toMatchObject({
      code: "DIET_OR_ALLERGEN",
    });
  });
  it("rejects expired and profile-invalidated confirmations", async () => {
    await editCart(id, "D0003", 1, "add");
    const old = await preview(id);
    await db.query(
      "UPDATE confirmations SET expires_at=now()-interval '1 second' WHERE id=$1",
      [old.confirmation_id],
    );
    await expect(place(id, old.confirmation_id)).rejects.toMatchObject({
      code: "INVALID_CONFIRMATION",
    });
    const previous = await preview(id);
    await changeProfile(id, { ...profile, allergens: ["peanut", "tree_nut"] });
    await expect(place(id, previous.confirmation_id)).rejects.toMatchObject({
      code: "INVALID_CONFIRMATION",
    });
    await expect(editCart(id, "D0003", 1, "add")).rejects.toMatchObject({
      code: "DIET_OR_ALLERGEN",
    });
  });
  it("derives the complete order lifecycle from persisted time", async () => {
    await changeProfile(id, profile);
    await editCart(id, "D0003", 1, "add");
    const p = await preview(id);
    const result = await place(id, p.confirmation_id);
    if (!("order_id" in result)) throw new Error("Expected placed order");
    const orderId = result.order_id;
    expect((await track(id, orderId)).status).toBe("PLACED");
    for (const [elapsed, status] of [
      [16, "ACCEPTED"],
      [31, "PREPARING"],
      [46, "OUT_FOR_DELIVERY"],
      [61, "DELIVERED"],
    ] as const) {
      await db.query(
        "UPDATE orders SET created_at=now()-($2::integer * interval '1 second') WHERE id=$1",
        [orderId, elapsed],
      );
      expect((await track(id, orderId)).status).toBe(status);
    }
  });
});
