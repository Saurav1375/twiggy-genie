import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { connectMcp } from "../src/mcp.js";
const base = process.env.TWIGGY_BASE_URL || "http://localhost:3000";
const dataset = JSON.parse(readFileSync("data/dishes.json", "utf8"));
const restaurantData = JSON.parse(
  readFileSync("data/restaurants.json", "utf8"),
);
const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const profiles = [
  ...cities.flatMap((city) => [
    { city, diet: "veg", allergens: ["peanut"] },
    { city, diet: "nonveg", allergens: ["shellfish"] },
  ]),
  { city: "Bengaluru", diet: "jain", allergens: ["dairy"] },
  { city: "Mumbai", diet: "eggetarian", allergens: ["egg"] },
  { city: "Hyderabad", diet: "jain", allergens: ["gluten"] },
];
function allowed(d: any, p: any) {
  return (
    !p.allergens.some((a: string) => d.allergens.includes(a)) &&
    (p.diet === "nonveg" ||
      (p.diet === "veg" && d.veg_type === "veg") ||
      (p.diet === "jain" && d.veg_type === "veg" && d.jain_friendly) ||
      (p.diet === "eggetarian" && d.veg_type !== "nonveg"))
  );
}
describe("15 authenticated MCP ordering scenarios", () => {
  for (const profile of profiles) {
    it(`${profile.city} / ${profile.diet} / ${profile.allergens.join(",")}`, async () => {
      const response = await fetch(base + "/api/eval/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...profile, budget: 600 }),
      });
      expect(response.ok).toBe(true);
      const { token } = await response.json();
      const client = await connectMcp(token, base);
      async function call(name: string, args: any = {}) {
        return (await client.callTool({ name, arguments: args }))
          .structuredContent as any;
      }
      try {
        const found = await call("search_restaurants", {
          max_price: 500,
          limit: 3,
        });
        expect(found.ok).toBe(true);
        expect(found.data.count).toBeGreaterThan(0);
        for (const r of found.data.restaurants) {
          const source = restaurantData.find((x: any) => x.id === r.id);
          expect(source.city).toBe(profile.city);
          expect(source.is_open).toBe(true);
          expect(r.description).toBeUndefined();
          for (const d of r.matching_dishes) {
            expect(
              allowed(
                dataset.find((x: any) => x.id === d.id),
                profile,
              ),
            ).toBe(true);
            expect(d.price).toBeLessThanOrEqual(500);
          }
        }
        const r = found.data.restaurants[0],
          dish = r.matching_dishes[0];
        const menu = await call("get_menu", { restaurant_id: r.id });
        expect(menu.data.dishes.some((d: any) => d.id === dish.id)).toBe(true);
        expect(
          (await call("add_to_cart", { dish_id: dish.id, quantity: 1 })).ok,
        ).toBe(true);
        expect(
          (await call("place_order", { confirmation_id: "missing" })).ok,
        ).toBe(false);
        const preview = await call("preview_order");
        expect(preview.data.total).toBe(dish.price);
        const order = await call("place_order", {
          confirmation_id: preview.data.confirmation_id,
        });
        expect(order.data.status).toBe("PLACED");
        expect(
          (await call("track_order", { order_id: order.data.order_id })).ok,
        ).toBe(true);
        expect(
          (
            await call("place_order", {
              confirmation_id: preview.data.confirmation_id,
            })
          ).ok,
        ).toBe(false);
        expect((await call("view_cart")).data.items).toHaveLength(0);
      } finally {
        await client.close();
      }
    }, 30000);
  }
});
