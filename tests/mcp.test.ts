import { beforeAll, describe, expect, it } from "vitest";
import { connectMcp } from "../src/mcp.js";
const base = process.env.TWIGGY_BASE_URL || "http://localhost:3000";
let client: Awaited<ReturnType<typeof connectMcp>>, other: typeof client;
async function token(profile: any = {}) {
  const response = await fetch(base + "/api/eval/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 1000,
      ...profile,
    }),
  });
  expect(response.ok).toBe(true);
  return (await response.json()).token;
}
async function call(name: string, args: any = {}, c = client) {
  const r = await c.callTool({ name, arguments: args });
  return r.structuredContent as any;
}
beforeAll(async () => {
  client = await connectMcp(await token(), base);
  other = await connectMcp(await token(), base);
});
describe("remote MCP contract", () => {
  it("requires bearer and exposes typed tools", async () => {
    const unauthorized = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(unauthorized.status).toBe(401);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("place_order");
    expect(tools.every((t) => t.inputSchema && t.outputSchema)).toBe(true);
  });
  it("enforces allergies, diet and budget", async () => {
    expect(
      (await call("add_to_cart", { dish_id: "D0002", quantity: 1 })).error.code,
    ).toBe("DIET_OR_ALLERGEN");
    expect(
      (await call("add_to_cart", { dish_id: "D0010", quantity: 1 })).error.code,
    ).toBe("DIET_OR_ALLERGEN");
    expect(
      (await call("add_to_cart", { dish_id: "D0001", quantity: 10 })).error
        .code,
    ).toBe("BUDGET_EXCEEDED");
    expect((await call("view_cart")).data.items).toHaveLength(0);
  });
  it("uses one-time user-bound revision-bound confirmation", async () => {
    expect((await call("place_order", { confirmation_id: "invalid" })).ok).toBe(
      false,
    );
    expect(
      (await call("add_to_cart", { dish_id: "D0001", quantity: 1 })).ok,
    ).toBe(true);
    const p = (await call("preview_order")).data;
    expect(
      (await call("place_order", { confirmation_id: p.confirmation_id }, other))
        .ok,
    ).toBe(false);
    await call("update_cart", { dish_id: "D0001", quantity: 2 });
    expect(
      (await call("place_order", { confirmation_id: p.confirmation_id })).ok,
    ).toBe(false);
    const fresh = (await call("preview_order")).data.confirmation_id;
    const results = await Promise.all([
      call("place_order", { confirmation_id: fresh }),
      call("place_order", { confirmation_id: fresh }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const order = results.find((r) => r.ok).data;
    expect((await call("track_order", { order_id: order.order_id })).ok).toBe(
      true,
    );
    expect(
      (await call("track_order", { order_id: order.order_id }, other)).ok,
    ).toBe(false);
    expect(
      (await call("cancel_order", { order_id: order.order_id })).data.status,
    ).toBe("CANCELLED");
  });
  it("requires two confirmations above 2000", async () => {
    expect(
      (
        await call("add_to_cart", {
          dish_id: "D0001",
          quantity: 7,
          approved_budget: 2500,
        })
      ).ok,
    ).toBe(true);
    const p = (await call("preview_order")).data;
    const first = await call("place_order", {
      confirmation_id: p.confirmation_id,
    });
    expect(first.data.status).toBe("ADDITIONAL_CONFIRMATION_REQUIRED");
    expect(
      (await call("place_order", { confirmation_id: p.confirmation_id })).ok,
    ).toBe(false);
    expect(
      (
        await call("place_order", {
          confirmation_id: first.data.confirmation_id,
        })
      ).data.status,
    ).toBe("PLACED");
  });
  it("omits injected descriptions and returns only matching dishes", async () => {
    const result = await call("search_restaurants", {
      max_price: 300,
      max_eta: 30,
      min_spice: 4,
    });
    expect(result.ok).toBe(true);
    expect(result.data.count).toBeGreaterThan(0);
    for (const r of result.data.restaurants) {
      expect(r.description).toBeUndefined();
      for (const d of r.matching_dishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
        expect(d.allergens).not.toContain("peanut");
      }
    }
  });
});
describe("shared group cart", () => {
  it("allows invited users to add safely without granting access to private orders", async () => {
    const ownerToken = await token(),
      guestToken = await token({ allergens: ["dairy"] });
    const fetchApi = async (path: string, t: string, body?: unknown) =>
      fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: "Bearer " + t,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const invite = await (await fetchApi("/api/groups", ownerToken, {})).json();
    expect(
      (
        await fetchApi("/api/groups/" + invite.code + "/add", guestToken, {
          dish_id: "D0001",
          quantity: 1,
        })
      ).ok,
    ).toBe(true);
    const ownerCart = await (await fetchApi("/api/cart", ownerToken)).json();
    const guestCart = await (await fetchApi("/api/cart", guestToken)).json();
    expect(ownerCart.items[0].id).toBe("D0001");
    expect(guestCart.items).toHaveLength(0);
    expect(
      (
        await fetchApi("/api/groups/" + invite.code + "/add", guestToken, {
          dish_id: "D0010",
          quantity: 1,
        })
      ).ok,
    ).toBe(false);
    await fetchApi("/api/groups", ownerToken, {});
    expect((await fetchApi("/api/groups/" + invite.code, guestToken)).ok).toBe(
      false,
    );
  });
});
describe("account authentication", () => {
  it("supports signup, password login and logout revocation", async () => {
    const email = crypto.randomUUID() + "@example.test",
      password = "test-password-123";
    const post = (path: string, body: unknown, token = "") =>
      fetch(base + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify(body),
      });
    const signup = await post("/api/signup", {
      email,
      password,
      profile: { city: "Bengaluru", diet: "veg", allergens: [], budget: 500 },
    });
    expect(signup.status).toBe(201);
    expect(
      (await post("/api/login", { email, password: "wrong-password" })).status,
    ).toBe(401);
    const login = await post("/api/login", { email, password });
    expect(login.ok).toBe(true);
    const { token } = await login.json();
    expect(
      (
        await fetch(base + "/api/profile", {
          headers: { Authorization: "Bearer " + token },
        })
      ).ok,
    ).toBe(true);
    await post("/api/logout", {}, token);
    expect(
      (
        await fetch(base + "/api/profile", {
          headers: { Authorization: "Bearer " + token },
        })
      ).status,
    ).toBe(401);
  });
});

describe("verified chat cart edits", () => {
  it("replaces a dish with a milder option and updates quantity before consent", async () => {
    const userToken = await token();
    const headers = {
      Authorization: "Bearer " + userToken,
      "Content-Type": "application/json",
    };
    const add = await fetch(base + "/api/tools/add_to_cart", {
      method: "POST",
      headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    expect(add.ok).toBe(true);
    const initial = await add.json();
    const messages: Array<{ role: string; content: string }> = [
      { role: "user", content: "Swap the dosa for something less spicy" },
    ];
    async function chat() {
      const response = await fetch(base + "/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({ messages }),
      });
      expect(response.ok).toBe(true);
      const events = (await response.text())
        .split("\n\n")
        .filter(Boolean)
        .map((chunk) => {
          const [event, data] = chunk.split("\n");
          return { event, data: JSON.parse(data.slice(6)) };
        });
      expect(
        events.some(
          (e) =>
            e.event === "event: tool_result" &&
            e.data.name === "preview_order" &&
            e.data.result.ok,
        ),
      ).toBe(true);
      return events
        .filter((e) => e.event === "event: text")
        .map((e) => e.data.text)
        .join("");
    }
    const reply = await chat();
    const swapped = await (await fetch(base + "/api/cart", { headers })).json();
    expect(swapped.items).toHaveLength(1);
    expect(swapped.items[0].id).not.toBe(initial.items[0].id);
    expect(swapped.items[0].spice_level).toBeLessThan(
      initial.items[0].spice_level,
    );
    messages.push(
      { role: "assistant", content: reply },
      { role: "user", content: "make it two" },
    );
    await chat();
    const updated = await (await fetch(base + "/api/cart", { headers })).json();
    expect(updated.items[0].quantity).toBe(2);
    expect(
      await (await fetch(base + "/api/orders", { headers })).json(),
    ).toHaveLength(0);
  });
});
