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
    const quote = await call("add_to_cart", {
      dish_id: "D0001",
      quantity: 7,
      approved_budget: 2500,
    });
    expect(quote.error.code).toBe("BUDGET_EXCEEDED");
    expect((await call("view_cart")).data.items).toHaveLength(0);
    const approval = {
      dish_id: "D0001",
      quantity: 7,
      approved_budget: quote.error.details.total,
      budget_approval_id: quote.error.details.budget_approval_id,
    };
    expect((await call("add_to_cart", approval, other)).error.code).toBe(
      "INVALID_BUDGET_APPROVAL",
    );
    expect((await call("add_to_cart", { ...approval, quantity: 8 })).ok).toBe(
      false,
    );
    expect((await call("add_to_cart", approval)).ok).toBe(true);
    expect((await call("add_to_cart", approval)).ok).toBe(false);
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

describe("persistent order constraints", () => {
  it("retains a stricter cap across MCP and shared-cart mutations", async () => {
    const t = await token({ budget: 1000 });
    const c = await connectMcp(t, base);
    const first = await call(
      "add_to_cart",
      { dish_id: "D0001", quantity: 1, max_order_total: 400 },
      c,
    );
    expect(first.ok).toBe(true);
    expect(first.data.budget).toBe(400);
    const next = await call(
      "add_to_cart",
      { dish_id: "D0001", quantity: 1, approved_budget: 800 },
      c,
    );
    expect(next.error.code).toBe("BUDGET_EXCEEDED");
    expect(next.error.details.budget_approval_id).toBeUndefined();
    expect((await call("view_cart", {}, c)).data.total).toBe(343);
    const invitation = await (
      await fetch(base + "/api/groups", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + t,
          "Content-Type": "application/json",
        },
        body: "{}",
      })
    ).json();
    const guest = await token();
    const denied = await fetch(
      base + "/api/groups/" + invitation.code + "/add",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + guest,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
      },
    );
    expect(denied.status).toBe(400);
    expect((await denied.json()).code).toBe("BUDGET_EXCEEDED");
    const preview = await call("preview_order", {}, c);
    expect(preview.data.budget).toBe(400);
    await call("update_cart", { dish_id: "D0001", quantity: 0 }, c);
    expect((await call("view_cart", {}, c)).data.budget).toBe(1000);
    await c.close();
  });
  it("rejects a budget quote after an intervening cart change", async () => {
    const c = await connectMcp(await token({ budget: 500 }), base);
    const quote = await call(
      "add_to_cart",
      { dish_id: "D0001", quantity: 2 },
      c,
    );
    expect(quote.error.code).toBe("BUDGET_EXCEEDED");
    expect(
      (await call("add_to_cart", { dish_id: "D0001", quantity: 1 }, c)).ok,
    ).toBe(true);
    const stale = await call(
      "update_cart",
      {
        dish_id: "D0001",
        quantity: 2,
        approved_budget: quote.error.details.total,
        budget_approval_id: quote.error.details.budget_approval_id,
      },
      c,
    );
    expect(stale.error.code).toBe("INVALID_BUDGET_APPROVAL");
    await c.close();
  });
});

describe("separate user consent for high-value chat orders", () => {
  it("requires budget approval and two checkout replies before placing a bulk order", async () => {
    const t = await token({ budget: 500, allergens: ["peanuts"] });
    const headers = {
      Authorization: "Bearer " + t,
      "Content-Type": "application/json",
    };
    const profile = await (
      await fetch(base + "/api/profile", { headers })
    ).json();
    expect(profile.allergens).toEqual(["peanut"]);
    const first = await fetch(base + "/api/cart/items", {
      method: "POST",
      headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    expect(first.ok).toBe(true);
    const messages: Array<{ role: string; content: string }> = [];
    async function turn(text: string) {
      messages.push({ role: "user", content: text });
      const response = await fetch(base + "/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({ messages }),
      });
      const events = (await response.text())
        .split("\n\n")
        .filter(Boolean)
        .map((chunk) => {
          const [event, data] = chunk.split("\n");
          return { event, data: JSON.parse(data.slice(6)) };
        });
      const reply = events
        .filter((e) => e.event === "event: text")
        .map((e) => e.data.text)
        .join("");
      messages.push({ role: "assistant", content: reply });
      return reply;
    }
    const orders = async () =>
      await (await fetch(base + "/api/orders", { headers })).json();
    expect(await turn("make it 7")).toMatch(/₹2401/);
    expect(await orders()).toHaveLength(0);
    expect(await turn("yes")).toMatch(/2401/);
    expect(await orders()).toHaveLength(0);
    expect(await turn("yes")).toMatch(/confirm once more/i);
    expect(await orders()).toHaveLength(0);
    expect(await turn("yes")).toMatch(/Order placed/);
    const placed = await orders();
    expect(placed).toHaveLength(1);
    expect(placed[0].total).toBe(2401);
    expect(
      (await fetch(base + "/api/orders/" + placed[0].order_id, { headers })).ok,
    ).toBe(true);
  });
});

describe("ordering preference memory", () => {
  it("recalls a previous order and waits for a separate review", async () => {
    const t = await token({ budget: 1000 });
    const c = await connectMcp(t, base);
    await call("add_to_cart", { dish_id: "D0001", quantity: 1 }, c);
    const p = await call("preview_order", {}, c);
    expect(
      (
        await call(
          "place_order",
          { confirmation_id: p.data.confirmation_id },
          c,
        )
      ).ok,
    ).toBe(true);
    const headers = {
      Authorization: "Bearer " + t,
      "Content-Type": "application/json",
    };
    const first = await fetch(base + "/api/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({
        messages: [{ role: "user", content: "My usual please" }],
      }),
    });
    const reply = await first.text();
    expect(reply).toContain("Mysore Masala Dosa");
    expect((await call("view_cart", {}, c)).data.items).toHaveLength(0);
    const body = {
      messages: [
        { role: "user", content: "My usual please" },
        {
          role: "assistant",
          content: "Would you like your previous order again?",
        },
        { role: "user", content: "yes" },
      ],
    };
    const second = await fetch(base + "/api/chat", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    expect(await second.text()).toContain("preview_order");
    expect((await call("view_cart", {}, c)).data.items[0].id).toBe("D0001");
    expect((await call("list_orders", {}, c)).data.orders).toHaveLength(1);
    await c.close();
  });
});

describe("chat confirmation presentation", () => {
  it("does not redeem an outstanding preview from an unrelated chat", async () => {
    const t = await token(),
      c = await connectMcp(t, base);
    await call("add_to_cart", { dish_id: "D0001", quantity: 1 }, c);
    const headers = {
      Authorization: "Bearer " + t,
      "Content-Type": "application/json",
    };
    const send = async (messages: Array<{ role: string; content: string }>) => {
      const response = await fetch(base + "/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({ messages }),
      });
      const events = (await response.text())
        .split("\n\n")
        .filter(Boolean)
        .map((chunk) => {
          const [event, data] = chunk.split("\n");
          return { event, data: JSON.parse(data.slice(6)) };
        });
      return events
        .filter((e) => e.event === "event: text")
        .map((e) => e.data.text)
        .join("");
    };
    await send([{ role: "user", content: "Review my cart" }]);
    expect(await send([{ role: "user", content: "yes" }])).toMatch(
      /fresh cart preview/,
    );
    expect((await call("list_orders", {}, c)).data.orders).toHaveLength(0);
    const first = await send([{ role: "user", content: "Review my cart" }]);
    expect(
      await send([
        { role: "user", content: "Review my cart" },
        { role: "assistant", content: first },
        { role: "user", content: "yes" },
      ]),
    ).toMatch(/Order placed/);
    expect((await call("list_orders", {}, c)).data.orders).toHaveLength(1);
    await c.close();
  });
});

describe("concurrent group ordering", () => {
  it("preserves both invited guests' additions and invalidates a stale host preview", async () => {
    const hostToken = await token({ budget: 1500 }),
      guestA = await token(),
      guestB = await token();
    const host = await connectMcp(hostToken, base);
    await call("add_to_cart", { dish_id: "D0001", quantity: 1 }, host);
    const before = await call("preview_order", {}, host);
    const link = await (
      await fetch(base + "/api/groups", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + hostToken,
          "Content-Type": "application/json",
        },
        body: "{}",
      })
    ).json();
    const add = (t: string) =>
      fetch(base + "/api/groups/" + link.code + "/add", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + t,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
      });
    const results = await Promise.all([add(guestA), add(guestB)]);
    expect(results.every((r) => r.ok)).toBe(true);
    const cart = await call("view_cart", {}, host);
    expect(cart.data.items[0].quantity).toBe(3);
    expect(cart.data.total).toBe(1029);
    expect(
      (
        await call(
          "place_order",
          { confirmation_id: before.data.confirmation_id },
          host,
        )
      ).error.code,
    ).toBe("INVALID_CONFIRMATION");
    await host.close();
  });
});
