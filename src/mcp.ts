import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import type { Request, Response } from "express";
import * as c from "./commerce.js";

const dish = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  rating: z.number(),
  eta_minutes: z.number(),
});
const restaurant = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  is_open: z.boolean(),
  lat: z.number(),
  lng: z.number(),
  open_hours: z.string(),
  price_band: z.number(),
});
const line = dish.extend({
  quantity: z.number(),
  subtotal: z.number(),
  restaurant_name: z.string(),
});
const cart = z.object({
  items: z.array(line),
  total: z.number(),
  eta_minutes: z.number(),
  budget: z.number(),
  revision: z.number(),
});
const preview = cart.extend({
  confirmation_id: z.string(),
  expires_in_seconds: z.number(),
  requires_extra_confirmation: z.boolean(),
});
const order = cart.extend({
  order_id: z.string(),
  status: z.enum([
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
  ]),
  created_at: z.string().optional(),
  address: z.string().optional(),
});
const error = z.object({
  code: z.string(),
  message: z.string(),
  details: z.object({
    total: z.number().optional(),
    budget: z.number().optional(),
    budget_approval_id: z.string().optional(),
    expires_in_seconds: z.number().optional(),
  }),
});
const budget = z
  .number()
  .int()
  .positive()
  .max(100000)
  .optional()
  .describe(
    "Exact quoted total explicitly approved by the user, accompanied by budget_approval_id",
  );
const maxTotal = z
  .number()
  .int()
  .positive()
  .max(100000)
  .optional()
  .describe("Explicit maximum total for the current order");
const qty = z.number().int().min(1).max(100);
export const definitions = {
  search_restaurants: {
    description:
      "Search open restaurants and matching safe dishes in your city. Use dish name or cuisine as query.",
    input: c.searchSchema,
    output: z.object({
      restaurants: z.array(
        restaurant.extend({
          matching_dishes: z.array(dish),
          match_count: z.number(),
        }),
      ),
      count: z.number(),
    }),
    run: c.search,
  },
  get_menu: {
    description: "Get safe menu dishes for a restaurant ID",
    input: z.object({ restaurant_id: z.string() }),
    output: z.object({ restaurant, dishes: z.array(dish) }),
    run: (id: string, a: any) => c.menu(id, a.restaurant_id),
  },
  add_to_cart: {
    description:
      "Add quantity to cart. If BUDGET_EXCEEDED returns a budget_approval_id, ask the user to approve the exact total and retry with the ID and approved_budget.",
    input: z.object({
      dish_id: z.string(),
      quantity: qty.default(1),
      approved_budget: budget,
      budget_approval_id: z
        .string()
        .optional()
        .describe(
          "One-time approval ID from BUDGET_EXCEEDED; use only after explicit user approval",
        ),
      max_order_total: maxTotal,
    }),
    output: cart,
    run: (id: string, a: any) =>
      c.editCart(
        id,
        a.dish_id,
        a.quantity,
        "add",
        a.approved_budget,
        undefined,
        a.max_order_total,
        a.budget_approval_id,
      ),
  },
  update_cart: {
    description:
      "Set quantity (zero removes), or atomically replace a dish using replace_dish_id.",
    input: z.object({
      dish_id: z.string(),
      quantity: z.number().int().min(0).max(100),
      replace_dish_id: z.string().optional(),
      approved_budget: budget,
      budget_approval_id: z
        .string()
        .optional()
        .describe(
          "One-time approval ID from BUDGET_EXCEEDED; use only after explicit user approval",
        ),
      max_order_total: maxTotal,
    }),
    output: cart,
    run: (id: string, a: any) =>
      c.editCart(
        id,
        a.dish_id,
        a.quantity,
        "set",
        a.approved_budget,
        a.replace_dish_id,
        a.max_order_total,
        a.budget_approval_id,
      ),
  },
  view_cart: {
    description: "Read current cart and total",
    input: z.object({}),
    output: cart,
    run: c.cart,
  },
  preview_order: {
    description:
      "Generate checkout preview and confirmation ID. Present it and wait for affirmative user consent.",
    input: z.object({}),
    output: preview,
    run: c.preview,
  },
  place_order: {
    description:
      "Place only after explicit user consent to the current preview. A high-value order requires a second distinct consent and the new confirmation ID returned by this tool.",
    input: z.object({ confirmation_id: z.string() }),
    output: z.union([
      order,
      z.object({
        status: z.literal("ADDITIONAL_CONFIRMATION_REQUIRED"),
        confirmation_id: z.string(),
        total: z.number(),
      }),
    ]),
    run: (id: string, a: any) => c.place(id, a.confirmation_id),
  },
  track_order: {
    description: "Get order status by ID",
    input: z.object({ order_id: z.string() }),
    output: order,
    run: (id: string, a: any) => c.track(id, a.order_id),
  },
  cancel_order: {
    description: "Cancel an order before dispatch",
    input: z.object({ order_id: z.string() }),
    output: order,
    run: (id: string, a: any) => c.cancel(id, a.order_id),
  },
  get_profile: {
    description: "Read current user dietary preferences and budget",
    input: z.object({}),
    output: c.profileSchema,
    run: async (id: string) => (await c.user(id)).profile,
  },
  list_orders: {
    description: "Read past and current orders for preference memory",
    input: z.object({}),
    output: z.object({ orders: z.array(order) }),
    run: async (id: string) => ({ orders: await c.orders(id) }),
  },
};
export type ToolName = keyof typeof definitions;
export async function invoke(id: string, name: ToolName, args: unknown) {
  const def = definitions[name];
  if (!def) throw new c.CommerceError("UNKNOWN_TOOL", "Unknown tool");
  return def.run(id, def.input.parse(args) as never);
}
export async function mcpHandler(req: Request, res: Response, userId: string) {
  const server = new McpServer({ name: "Twiggy Genie", version: "1.0.0" });
  for (const [name, def] of Object.entries(definitions)) {
    server.registerTool(
      name,
      {
        description: def.description,
        annotations: {
          readOnlyHint: [
            "search_restaurants",
            "get_menu",
            "view_cart",
            "track_order",
            "get_profile",
            "list_orders",
          ].includes(name),
          destructiveHint: [
            "update_cart",
            "cancel_order",
            "place_order",
          ].includes(name),
          idempotentHint: [
            "search_restaurants",
            "get_menu",
            "view_cart",
            "track_order",
            "get_profile",
            "list_orders",
            "cancel_order",
          ].includes(name),
          openWorldHint: false,
        },
        inputSchema: def.input as z.ZodObject<any>,
        outputSchema: z.object({
          ok: z.boolean(),
          data: def.output.optional(),
          error: error.optional(),
        }),
      },
      async (args) => {
        let result;
        try {
          result = {
            ok: true,
            data: await invoke(userId, name as ToolName, args),
          };
        } catch (e) {
          result = {
            ok: false,
            error: {
              code:
                e instanceof c.CommerceError
                  ? e.code
                  : e instanceof z.ZodError
                    ? "INVALID_REQUEST"
                    : "INTERNAL_ERROR",
              message:
                e instanceof c.CommerceError
                  ? e.message
                  : e instanceof z.ZodError
                    ? "Invalid tool arguments"
                    : "Tool failed. Please retry.",
              details: e instanceof c.CommerceError ? e.details : {},
            },
          };
        }
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
          isError: !result.ok,
        };
      },
    );
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
export async function connectMcp(token: string, base: string) {
  const client = new Client({ name: "Genie", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", base), {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    }),
  );
  return client;
}
