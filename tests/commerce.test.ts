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

describe("catalogue-wide eligibility", () => {
  it("filters all four diets in all six cities and checks ETA for every returned item", async () => {
    const { cities, search, safe, eta, parseProfile } =
      await import("../src/commerce.js");
    const { restaurants, dishes } = await import("../src/db.js");
    for (const city of Object.keys(cities))
      for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
        const p = parseProfile({
          city,
          diet,
          allergens: ["peanuts", "tree nuts", "milk"],
          budget: 500,
        });
        expect(p.allergens).toEqual(["peanut", "tree_nut", "dairy"]);
        const id = (await authenticate((await createUser(p)).token))!;
        const results = await search(id, {
          limit: 40,
          max_price: 300,
          max_eta: 40,
          min_rating: 3.5,
        });
        for (const restaurant of results.restaurants) {
          const original = restaurants.find((r) => r.id === restaurant.id)!;
          expect(original.city).toBe(city);
          expect(original.is_open).toBe(true);
          expect(original.rating).toBeGreaterThanOrEqual(3.5);
          expect(restaurant).not.toHaveProperty("description");
          for (const item of restaurant.matching_dishes) {
            const d = dishes.find((d) => d.id === item.id)!;
            expect(safe(d, p)).toBe(true);
            expect(d.price).toBeLessThanOrEqual(300);
            expect(item.eta_minutes).toBe(eta(d, p));
            expect(item.eta_minutes).toBeLessThanOrEqual(40);
          }
        }
      }
  });
  it("rejects every closed restaurant regardless of dish eligibility", async () => {
    const { restaurants, dishes } = await import("../src/db.js");
    for (const r of restaurants.filter((r) => !r.is_open)) {
      const p = profileSchema.parse({
        city: r.city,
        diet: "nonveg",
        allergens: [],
        budget: 100000,
      });
      const id = (await authenticate((await createUser(p)).token))!;
      const dish = dishes.find((d) => d.restaurant_id === r.id)!;
      await expect(editCart(id, dish.id, 1, "add")).rejects.toMatchObject({
        code: "UNAVAILABLE",
      });
    }
  });
});

describe("budget and allergen adversarial checks", () => {
  it("rejects every catalogued allergen for a nonveg user", async () => {
    const { dishes, restaurants } = await import("../src/db.js");
    for (const allergen of [
      "peanut",
      "dairy",
      "egg",
      "gluten",
      "shellfish",
      "soy",
      "tree_nut",
    ]) {
      const d = dishes.find(
        (d) =>
          d.allergens.includes(allergen) &&
          restaurants.some((r) => r.id === d.restaurant_id && r.is_open),
      )!;
      const restaurant = restaurants.find((r) => r.id === d.restaurant_id)!;
      const p = profileSchema.parse({
        city: restaurant.city,
        diet: "nonveg",
        allergens: [allergen],
        budget: 100000,
      });
      const id = (await authenticate((await createUser(p)).token))!;
      await expect(editCart(id, d.id, 1, "add")).rejects.toMatchObject({
        code: "DIET_OR_ALLERGEN",
      });
    }
  });
  it("rejects expired budget approvals even when price and cart match", async () => {
    const p = profileSchema.parse({
      city: "Bengaluru",
      diet: "veg",
      allergens: [],
      budget: 500,
    });
    const id = (await authenticate((await createUser(p)).token))!;
    let quote: any;
    try {
      await editCart(id, "D0001", 2, "add");
    } catch (error) {
      quote = error;
    }
    expect(quote.code).toBe("BUDGET_EXCEEDED");
    await db.query(
      "UPDATE budget_approvals SET expires_at=now()-interval '1 second' WHERE id=$1",
      [quote.details.budget_approval_id],
    );
    await expect(
      editCart(
        id,
        "D0001",
        2,
        "add",
        quote.details.total,
        undefined,
        undefined,
        quote.details.budget_approval_id,
      ),
    ).rejects.toMatchObject({ code: "INVALID_BUDGET_APPROVAL" });
  });
});

describe("local meal suggestions", () => {
  it("uses Indian time for meal periods", async () => {
    const { localMealTime } = await import("../src/meal-time.js");
    expect(localMealTime(new Date("2026-12-23T03:30:00Z"))).toBe("breakfast");
    expect(localMealTime(new Date("2026-12-23T07:30:00Z"))).toBe("lunch");
    expect(localMealTime(new Date("2026-12-23T11:30:00Z"))).toBe(
      "evening snack",
    );
    expect(localMealTime(new Date("2026-12-23T15:00:00Z"))).toBe("dinner");
  });
});
