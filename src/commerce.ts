import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import { promisify } from "node:util";
import {
  db,
  transaction,
  restaurants,
  dishes,
  type Sql,
  type Row,
} from "./db.js";

export const cities = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
} as const;
const allergenNames = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;
const allergenAliases: Record<string, (typeof allergenNames)[number]> = {
  peanuts: "peanut",
  "tree nuts": "tree_nut",
  "tree-nuts": "tree_nut",
  tree_nuts: "tree_nut",
  "tree nut": "tree_nut",
  eggs: "egg",
  milk: "dairy",
  lactose: "dairy",
  wheat: "gluten",
  soya: "soy",
  soybean: "soy",
  prawns: "shellfish",
  shrimp: "shellfish",
};
function normalizeAllergens(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const labels = value.flatMap((item) => {
    if (typeof item !== "string") return [item];
    const normalized = item.trim().toLowerCase();
    if (normalized === "nuts") return ["peanut", "tree_nut"];
    return [allergenAliases[normalized] ?? normalized];
  });
  return [...new Set(labels)];
}
export const profileSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.enum(allergenNames)).default([]),
  city: z.enum(
    Object.keys(cities) as [keyof typeof cities, ...Array<keyof typeof cities>],
  ),
  budget: z.number().int().positive().max(100000).default(500),
  address: z.string().max(500).default("City centre"),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export type Profile = z.infer<typeof profileSchema>;
export function parseProfile(value: unknown): Profile {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const profile = value as Record<string, unknown>;
    const city =
      typeof profile.city === "string"
        ? (Object.keys(cities).find(
            (c) =>
              c.toLowerCase() === profile.city!.toString().trim().toLowerCase(),
          ) ??
          (profile.city.toLowerCase().trim() === "bangalore"
            ? "Bengaluru"
            : profile.city))
        : profile.city;
    return profileSchema.parse({
      ...profile,
      city,
      allergens: normalizeAllergens(profile.allergens),
    });
  }
  return profileSchema.parse(value);
}
type Item = { dish_id: string; quantity: number };
type User = {
  id: string;
  profile: Profile;
  cart: Item[];
  revision: number;
  budget_override: number | null;
  order_budget_cap: number | null;
};
export class CommerceError extends Error {
  constructor(
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
const fail = (
  code: string,
  message: string,
  details?: Record<string, unknown>,
): never => {
  throw new CommerceError(code, message, details);
};
const derivePassword = promisify(scrypt);
export async function passwordHash(password: string) {
  const salt = randomBytes(16).toString("hex");
  return (
    salt +
    ":" +
    ((await derivePassword(password, salt, 64)) as Buffer).toString("hex")
  );
}
export async function verifyPassword(password: string, hash: string) {
  const [salt, key] = hash.split(":");
  if (!salt || !key || !/^[0-9a-f]{128}$/i.test(key)) return false;
  return timingSafeEqual(
    (await derivePassword(password, salt, 64)) as Buffer,
    Buffer.from(key, "hex"),
  );
}
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export async function issueToken(userId: string, tx = db) {
  const token = randomBytes(32).toString("base64url");
  await tx.query(
    "INSERT INTO sessions VALUES ($1,$2,now()+interval '30 days')",
    [tokenHash(token), userId],
  );
  return { token };
}
export async function createUser(
  profile: Profile,
  email?: string,
  password?: string,
) {
  return transaction(async (tx) => {
    const id = randomUUID();
    await tx.query(
      "INSERT INTO users(id,email,password,profile) VALUES ($1,$2,$3,$4)",
      [
        id,
        email ?? null,
        password ? await passwordHash(password) : null,
        JSON.stringify(profile),
      ],
    );
    return issueToken(id, tx);
  });
}
export async function authenticate(token: string) {
  const { rows } = await db.query(
    "SELECT user_id FROM sessions WHERE token_hash=$1 AND expires_at>now()",
    [tokenHash(token)],
  );
  return rows[0]?.user_id as string | undefined;
}
export async function logout(token: string) {
  await db.query("DELETE FROM sessions WHERE token_hash=$1", [
    tokenHash(token),
  ]);
}
export async function user(id: string, tx = db, lock = false): Promise<User> {
  const { rows } = await tx.query(
    "SELECT * FROM users WHERE id=$1" + (lock ? " FOR UPDATE" : ""),
    [id],
  );
  if (!rows[0]) return fail("UNAUTHORIZED", "User not found");
  return rows[0] as User;
}
export async function changeProfile(id: string, profile: Profile) {
  await db.query(
    "UPDATE users SET profile=$2, revision=revision+1, budget_override=NULL, order_budget_cap=NULL, cart='[]' WHERE id=$1",
    [id, JSON.stringify(profile)],
  );
  return profile;
}
const restaurantById = new Map(restaurants.map((r) => [r.id, r]));
const dishById = new Map(dishes.map((d) => [d.id, d]));
export function eta(d: Row, p: Profile) {
  const r = restaurantById.get(d.restaurant_id)!;
  const [lat, lng] = cities[p.city];
  const rad = Math.PI / 180;
  const a = (p.lat ?? lat) * rad,
    b = r.lat * rad;
  const h =
    Math.sin((b - a) / 2) ** 2 +
    Math.cos(a) *
      Math.cos(b) *
      Math.sin(((r.lng - (p.lng ?? lng)) * rad) / 2) ** 2;
  return (
    d.prep_minutes +
    Math.ceil(((6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)))) / 25) * 60)
  );
}
export function safe(d: Row, p: Profile) {
  return (
    !(d.allergens as string[]).some((a) => p.allergens.includes(a as any)) &&
    (p.diet === "nonveg" ||
      (p.diet === "eggetarian" && d.veg_type !== "nonveg") ||
      (p.diet === "veg" && d.veg_type === "veg") ||
      (p.diet === "jain" && d.veg_type === "veg" && d.jain_friendly))
  );
}
function publicRestaurant(r: Row) {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    is_open: r.is_open,
    lat: r.lat,
    lng: r.lng,
    open_hours: r.open_hours,
    price_band: r.price_band,
  };
}
function dishView(d: Row, p: Profile): Row {
  return {
    id: d.id,
    restaurant_id: d.restaurant_id,
    name: d.name,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    price: d.price,
    prep_minutes: d.prep_minutes,
    rating: d.rating,
    eta_minutes: eta(d, p),
  };
}
export const searchSchema = z.object({
  query: z.string().optional(),
  cuisine: z.string().optional(),
  city: z.string().optional(),
  veg: z
    .boolean()
    .optional()
    .describe("True for vegetarian dishes, false for egg/nonvegetarian dishes"),
  diet: profileSchema.shape.diet.optional(),
  max_price: z.number().positive().optional(),
  min_rating: z
    .number()
    .min(0)
    .max(5)
    .optional()
    .describe("Minimum restaurant rating"),
  min_dish_rating: z.number().min(0).max(5).optional(),
  max_eta: z.number().positive().optional(),
  min_spice: z.number().min(0).max(5).optional(),
  max_spice: z.number().min(0).max(5).optional(),
  exclude_allergens: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(40).default(12),
});
export async function search(id: string, f: z.infer<typeof searchSchema>) {
  const p = (await user(id)).profile;
  const q = f.query?.toLowerCase().trim();
  const excluded = z
    .array(z.enum(allergenNames))
    .parse(normalizeAllergens(f.exclude_allergens ?? []));
  const matches = restaurants
    .filter(
      (r) =>
        r.city === p.city &&
        r.is_open &&
        (!f.city || r.city.toLowerCase() === f.city.toLowerCase()) &&
        (!f.cuisine ||
          r.cuisine.toLowerCase().includes(f.cuisine.toLowerCase())) &&
        (!f.min_rating || r.rating >= f.min_rating),
    )
    .map((r) => {
      const matching = dishes
        .filter(
          (d) =>
            d.restaurant_id === r.id &&
            safe(d, p) &&
            (!f.diet || safe(d, { ...p, diet: f.diet })) &&
            (f.veg === undefined ||
              (f.veg ? d.veg_type === "veg" : d.veg_type !== "veg")) &&
            (f.min_dish_rating === undefined ||
              d.rating >= f.min_dish_rating) &&
            (!q ||
              [r.name, r.cuisine, d.name].some((s) =>
                s.toLowerCase().includes(q),
              )) &&
            (!f.max_price || d.price <= f.max_price) &&
            (!f.max_eta || eta(d, p) <= f.max_eta) &&
            (f.min_spice === undefined || d.spice_level >= f.min_spice) &&
            (f.max_spice === undefined || d.spice_level <= f.max_spice) &&
            !excluded.some((a) => d.allergens.includes(a)),
        )
        .sort((a, b) => b.rating - a.rating || a.price - b.price)
        .map((d) => dishView(d, p));
      return {
        ...publicRestaurant(r),
        matching_dishes: matching.slice(0, 8),
        match_count: matching.length,
      };
    })
    .filter((r) => r.match_count)
    .sort((a, b) => b.matching_dishes[0].rating - a.matching_dishes[0].rating);
  return { restaurants: matches.slice(0, f.limit), count: matches.length };
}
export async function menu(id: string, restaurantId: string) {
  const p = (await user(id)).profile;
  const r = restaurantById.get(restaurantId);
  if (!r || r.city !== p.city)
    return fail("NOT_FOUND", "Restaurant unavailable in your city");
  return {
    restaurant: publicRestaurant(r),
    dishes: dishes
      .filter((d) => d.restaurant_id === r.id && safe(d, p))
      .map((d) => dishView(d, p)),
  };
}
function effectiveBudget(u: User) {
  return Math.min(
    u.budget_override ?? u.profile.budget,
    u.order_budget_cap ?? Infinity,
  );
}
function cartSignature(items: Item[]) {
  return createHash("sha256")
    .update(
      JSON.stringify(
        [...items].sort((a, b) => a.dish_id.localeCompare(b.dish_id)),
      ),
    )
    .digest("hex");
}
function cartView(u: User, items = u.cart) {
  const lines: Row[] = items.map((i) => {
    const d = dishById.get(i.dish_id)!;
    return {
      ...dishView(d, u.profile),
      quantity: i.quantity,
      subtotal: d.price * i.quantity,
      restaurant_name: restaurantById.get(d.restaurant_id)!.name,
    };
  });
  return {
    items: lines,
    total: lines.reduce((n, i) => n + i.subtotal, 0),
    eta_minutes: Math.max(0, ...lines.map((i) => i.eta_minutes)),
    budget: effectiveBudget(u),
    revision: u.revision,
  };
}
function validateCart(u: User, items: Item[], budget: number) {
  for (const item of items) {
    const d = dishById.get(item.dish_id);
    if (!d) return fail("NOT_FOUND", "Dish not found");
    const r = restaurantById.get(d.restaurant_id)!;
    if (!r.is_open || r.city !== u.profile.city)
      return fail("UNAVAILABLE", "Restaurant closed or outside your city");
    if (!safe(d, u.profile))
      return fail(
        "DIET_OR_ALLERGEN",
        "Dish conflicts with your diet or allergens",
      );
  }
  const view = cartView(u, items);
  if (view.total > budget)
    return fail("BUDGET_EXCEEDED", "Explicit budget approval is required", {
      total: view.total,
      budget,
    });
  return view;
}
export async function cart(id: string) {
  return cartView(await user(id));
}
export async function editCart(
  id: string,
  dishId: string,
  quantity: number,
  mode: "add" | "set",
  budgetOverride?: number,
  replaceId?: string,
  maxOrderTotal?: number,
  approvalId?: string,
) {
  const result = await transaction(async (tx) => {
    const u = await user(id, tx, true);
    const existing = u.cart.find((i) => i.dish_id === dishId)?.quantity ?? 0;
    if (!dishById.has(dishId)) return fail("NOT_FOUND", "Dish not found");
    if (replaceId && !u.cart.some((i) => i.dish_id === replaceId))
      return fail("NOT_FOUND", "Dish to replace is not in the cart");
    const amount =
      mode === "add" || (replaceId && replaceId !== dishId)
        ? existing + quantity
        : quantity;
    if (!Number.isInteger(amount) || amount < 0 || amount > 100)
      return fail("QUANTITY", "Quantity must be between 0 and 100");
    const items = u.cart.filter(
      (i) => i.dish_id !== dishId && i.dish_id !== replaceId,
    );
    if (amount) items.push({ dish_id: dishId, quantity: amount });
    const cap = Math.min(
      u.order_budget_cap ?? Infinity,
      maxOrderTotal ?? Infinity,
    );
    const view = validateCart(u, items, Number.MAX_SAFE_INTEGER);
    if (view.total > cap)
      return fail(
        "BUDGET_EXCEEDED",
        "The cart exceeds the maximum requested order total",
        { total: view.total, budget: cap },
      );
    let budget = u.budget_override ?? u.profile.budget;
    if (view.total > budget) {
      const hash = cartSignature(items);
      if (approvalId) {
        const {
          rows: [approval],
        } = await tx.query(
          "SELECT * FROM budget_approvals WHERE id=$1 AND user_id=$2 AND revision=$3 AND cart_hash=$4 AND total=$5 AND expires_at>now() AND used=false FOR UPDATE",
          [approvalId, id, u.revision, hash, view.total],
        );
        if (!approval || budgetOverride !== view.total)
          return fail(
            "INVALID_BUDGET_APPROVAL",
            "Request a new budget quote and obtain user approval",
          );
        await tx.query("UPDATE budget_approvals SET used=true WHERE id=$1", [
          approvalId,
        ]);
        budget = view.total;
      } else {
        const budget_approval_id = randomBytes(24).toString("base64url");
        await tx.query(
          "INSERT INTO budget_approvals(id,user_id,revision,cart_hash,total,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '5 minutes')",
          [budget_approval_id, id, u.revision, hash, view.total],
        );
        return new CommerceError(
          "BUDGET_EXCEEDED",
          "Ask the user to approve the exact quoted total, then retry with budget_approval_id and approved_budget",
          {
            total: view.total,
            budget,
            budget_approval_id,
            expires_in_seconds: 300,
          },
        );
      }
    } else if (approvalId) {
      return fail(
        "INVALID_BUDGET_APPROVAL",
        "This budget approval is no longer required or valid",
      );
    }
    const nextOverride =
      items.length && budget > u.profile.budget ? budget : null;
    const nextCap = items.length && Number.isFinite(cap) ? cap : null;
    await tx.query(
      "UPDATE users SET cart=$2,revision=revision+1,budget_override=$3,order_budget_cap=$4 WHERE id=$1",
      [id, JSON.stringify(items), nextOverride, nextCap],
    );
    return {
      ...view,
      budget: Math.min(nextOverride ?? u.profile.budget, nextCap ?? Infinity),
      revision: u.revision + 1,
    };
  });
  if (result instanceof CommerceError) throw result;
  return result;
}
export async function preview(id: string) {
  return transaction(async (tx) => {
    const u = await user(id, tx, true);
    if (!u.cart.length) return fail("EMPTY_CART", "Cart is empty");
    const view = validateCart(u, u.cart, effectiveBudget(u));
    const confirmation_id = randomBytes(24).toString("base64url");
    await tx.query(
      "INSERT INTO confirmations(id,user_id,revision,total,expires_at,stage) VALUES ($1,$2,$3,$4,now()+interval '5 minutes',1)",
      [confirmation_id, id, u.revision, view.total],
    );
    return {
      ...view,
      confirmation_id,
      expires_in_seconds: 300,
      requires_extra_confirmation: view.total > 2000,
    };
  });
}
export async function place(id: string, confirmationId: string) {
  return transaction(async (tx) => {
    const u = await user(id, tx, true);
    const {
      rows: [c],
    } = await tx.query(
      "SELECT * FROM confirmations WHERE id=$1 AND user_id=$2 AND expires_at>now() AND used=false FOR UPDATE",
      [confirmationId, id],
    );
    if (!c || c.revision !== u.revision || !u.cart.length)
      return fail("INVALID_CONFIRMATION", "Request a fresh order preview");
    const view = validateCart(u, u.cart, effectiveBudget(u));
    if (view.total !== c.total)
      return fail("INVALID_CONFIRMATION", "Cart price changed");
    await tx.query("UPDATE confirmations SET used=true WHERE id=$1", [
      confirmationId,
    ]);
    if (view.total > 2000 && c.stage === 1) {
      const next = randomBytes(24).toString("base64url");
      await tx.query(
        "INSERT INTO confirmations(id,user_id,revision,total,expires_at,stage) VALUES ($1,$2,$3,$4,now()+interval '5 minutes',2)",
        [next, id, u.revision, view.total],
      );
      return {
        status: "ADDITIONAL_CONFIRMATION_REQUIRED",
        confirmation_id: next,
        total: view.total,
      };
    }
    const order_id = randomUUID();
    await tx.query("INSERT INTO orders(id,user_id,data) VALUES ($1,$2,$3)", [
      order_id,
      id,
      JSON.stringify({ ...view, address: u.profile.address }),
    ]);
    await tx.query(
      "UPDATE users SET cart='[]',revision=revision+1,budget_override=NULL,order_budget_cap=NULL WHERE id=$1",
      [id],
    );
    await tx.query("UPDATE group_invites SET revoked=true WHERE owner_id=$1", [
      id,
    ]);
    return { order_id, status: "PLACED", ...view };
  });
}
const statuses = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];
function orderView(r: Row) {
  const seconds = (Date.now() - new Date(r.created_at).getTime()) / 1000;
  return {
    order_id: r.id,
    ...r.data,
    created_at: new Date(r.created_at).toISOString(),
    status: r.cancelled
      ? "CANCELLED"
      : statuses[Math.min(4, Math.max(0, Math.floor(seconds / 15)))],
  };
}
export async function orders(id: string) {
  const { rows } = await db.query(
    "SELECT * FROM orders WHERE user_id=$1 ORDER BY created_at DESC",
    [id],
  );
  return rows.map(orderView);
}
export async function track(id: string, orderId: string) {
  const {
    rows: [r],
  } = await db.query("SELECT * FROM orders WHERE id=$1 AND user_id=$2", [
    orderId,
    id,
  ]);
  if (!r) return fail("NOT_FOUND", "Order not found");
  return orderView(r);
}
export async function cancel(id: string, orderId: string) {
  return transaction(async (tx) => {
    const {
      rows: [r],
    } = await tx.query(
      "SELECT * FROM orders WHERE id=$1 AND user_id=$2 FOR UPDATE",
      [orderId, id],
    );
    if (!r) return fail("NOT_FOUND", "Order not found");
    const view = orderView(r);
    if (!["PLACED", "ACCEPTED", "PREPARING", "CANCELLED"].includes(view.status))
      return fail("CANNOT_CANCEL", "Order has departed");
    await tx.query("UPDATE orders SET cancelled=true WHERE id=$1", [orderId]);
    return { ...view, status: "CANCELLED" };
  });
}

export async function createGroup(id: string) {
  return transaction(async (tx) => {
    await user(id, tx, true);
    await tx.query("UPDATE group_invites SET revoked=true WHERE owner_id=$1", [
      id,
    ]);
    const code = randomBytes(24).toString("base64url");
    await tx.query(
      "INSERT INTO group_invites(token_hash,owner_id,expires_at) VALUES ($1,$2,now()+interval '24 hours')",
      [tokenHash(code), id],
    );
    return { code, expires_in_seconds: 86400 };
  });
}
async function groupOwner(code: string, tx = db) {
  const {
    rows: [invite],
  } = await tx.query(
    "SELECT owner_id FROM group_invites WHERE token_hash=$1 AND revoked=false AND expires_at>now()",
    [tokenHash(code)],
  );
  if (!invite)
    return fail(
      "INVALID_GROUP",
      "The group invitation has expired or been revoked",
    );
  return invite.owner_id as string;
}
export async function groupView(id: string, code: string, query?: string) {
  const ownerId = await groupOwner(code);
  const [owner, guest] = await Promise.all([user(ownerId), user(id)]);
  if (owner.profile.city !== guest.profile.city)
    return fail(
      "CITY_MISMATCH",
      "Your profile city must match the group delivery city",
    );
  const found = await search(
    ownerId,
    searchSchema.parse({
      query,
      limit: 40,
      max_price: effectiveBudget(owner),
    }),
  );
  const available = found.restaurants.flatMap((r) =>
    r.matching_dishes
      .filter((d) => safe(d, guest.profile))
      .map((d) => ({
        ...d,
        restaurant_name: restaurantById.get(d.restaurant_id)!.name,
      })),
  );
  return {
    cart: cartView(owner),
    dishes: available.slice(0, 60),
    is_owner: ownerId === id,
  };
}
export async function groupAdd(
  id: string,
  code: string,
  dishId: string,
  quantity: number,
) {
  return transaction(async (tx) => {
    const ownerId = await groupOwner(code, tx);
    // Lock both profiles in a stable order to protect cross-user edits.
    for (const userId of [...new Set([ownerId, id])].sort())
      await user(userId, tx, true);
    const owner = await user(ownerId, tx);
    const guest = await user(id, tx);
    if ((await groupOwner(code, tx)) !== ownerId)
      return fail("INVALID_GROUP", "The group invitation has expired");
    if (owner.profile.city !== guest.profile.city)
      return fail(
        "CITY_MISMATCH",
        "Your profile city must match the group delivery city",
      );
    const dish = dishById.get(dishId);
    if (!dish || !safe(dish, guest.profile))
      return fail(
        "DIET_OR_ALLERGEN",
        "Dish conflicts with your diet or allergens",
      );
    const amount =
      (owner.cart.find((i) => i.dish_id === dishId)?.quantity ?? 0) + quantity;
    if (amount > 100) return fail("QUANTITY", "Maximum quantity is 100");
    const items = [
      ...owner.cart.filter((i) => i.dish_id !== dishId),
      { dish_id: dishId, quantity: amount },
    ];
    const view = validateCart(owner, items, effectiveBudget(owner));
    await tx.query("UPDATE users SET cart=$2,revision=revision+1 WHERE id=$1", [
      ownerId,
      JSON.stringify(items),
    ]);
    return { ...view, revision: owner.revision + 1 };
  });
}
