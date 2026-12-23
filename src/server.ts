import dotenv from "dotenv";
import express from "express";
import { z } from "zod";
import path from "node:path";
import { existsSync } from "node:fs";
import { initDb, db } from "./db.js";
import * as c from "./commerce.js";
import { mcpHandler, invoke, definitions, type ToolName } from "./mcp.js";
import { chat, activeChats, resetChatState } from "./agent.js";

dotenv.config({
  path: ["/etc/secrets/twiggy.env", ".env.local", ".env"],
  quiet: true,
});
await initDb();
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY === "1" ? 1 : false);
const limits = new Map<string, { count: number; until: number }>();
function rateLimit(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) {
  if (
    !["/api/login", "/api/signup", "/api/eval/token", "/api/chat"].includes(
      req.path,
    )
  ) {
    next();
    return;
  }
  const key = req.ip + ":" + req.path;
  const now = Date.now();
  const limit = limits.get(key);
  if (!limit || limit.until <= now)
    limits.set(key, { count: 1, until: now + 60000 });
  else if (
    ++limit.count >
    (req.path === "/api/eval/token" ? 100 : req.path === "/api/chat" ? 100 : 15)
  ) {
    res
      .status(429)
      .json({ error: "Too many requests. Try again in a minute." });
    return;
  }
  next();
}
setInterval(() => {
  for (const [key, value] of limits)
    if (value.until < Date.now()) limits.delete(key);
}, 60000).unref();
app.use(rateLimit);
app.use(express.json({ limit: "128kb" }));
const port = Number(process.env.PORT || 3000);
const authBody = z.object({
  email: z.email().toLowerCase(),
  password: z.string().min(8).max(128),
});
app.get("/health", (_req, res) =>
  res.json({
    ok: true,
    agent: process.env.GOOGLE_GENERATIVE_AI_API_KEY ? "gemini" : "offline",
  }),
);
app.post("/api/eval/token", async (req, res) =>
  res.status(201).json(await c.createUser(c.parseProfile(req.body))),
);
app.post("/api/signup", async (req, res) => {
  const { email, password } = authBody.parse(req.body);
  res
    .status(201)
    .json(
      await c.createUser(c.parseProfile(req.body.profile), email, password),
    );
});
app.post("/api/login", async (req, res) => {
  const { email, password } = authBody.parse(req.body);
  const {
    rows: [u],
  } = await db.query("SELECT * FROM users WHERE email=$1", [email]);
  if (!u?.password || !(await c.verifyPassword(password, u.password))) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }
  res.json(await c.issueToken(u.id));
});
app.use(["/api", "/mcp"], async (req, res, next) => {
  const token = req.header("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  const id = token && (await c.authenticate(token));
  if (!id) {
    res
      .status(401)
      .set("WWW-Authenticate", "Bearer")
      .json({ error: "Valid bearer token required" });
    return;
  }
  res.locals.userId = id;
  res.locals.token = token;
  next();
});
app.post("/api/logout", async (_req, res) => {
  await c.logout(res.locals.token);
  resetChatState(res.locals.userId);
  res.json({ ok: true });
});
app.get("/api/profile", async (_req, res) =>
  res.json((await c.user(res.locals.userId)).profile),
);
app.put("/api/profile", async (req, res) => {
  const profile = await c.changeProfile(
    res.locals.userId,
    c.parseProfile(req.body),
  );
  resetChatState(res.locals.userId);
  res.json(profile);
});
app.get("/api/restaurants", async (req, res) => {
  const filters = { ...req.query };
  for (const key of [
    "max_price",
    "max_eta",
    "min_rating",
    "min_spice",
    "max_spice",
    "limit",
  ])
    if (filters[key] !== undefined)
      (filters as any)[key] = Number(filters[key]);
  if (filters.veg !== undefined) (filters as any).veg = filters.veg === "true";
  res.json(await c.search(res.locals.userId, c.searchSchema.parse(filters)));
});
app.get("/api/restaurants/:id/menu", async (req, res) =>
  res.json(await c.menu(res.locals.userId, req.params.id)),
);
app.post("/api/groups", async (_req, res) =>
  res.status(201).json(await c.createGroup(res.locals.userId)),
);
app.get("/api/groups/:code", async (req, res) =>
  res.json(
    await c.groupView(
      res.locals.userId,
      req.params.code,
      typeof req.query.query === "string" ? req.query.query : undefined,
    ),
  ),
);
app.post("/api/groups/:code/add", async (req, res) => {
  const { dish_id, quantity } = z
    .object({ dish_id: z.string(), quantity: z.number().int().min(1).max(100) })
    .parse(req.body);
  res.json(
    await c.groupAdd(res.locals.userId, req.params.code, dish_id, quantity),
  );
});
app.get("/api/cart", async (_req, res) =>
  res.json(await c.cart(res.locals.userId)),
);
app.post("/api/cart/items", async (req, res) =>
  res.json(await invoke(res.locals.userId, "add_to_cart", req.body)),
);
app.patch("/api/cart/items/:id", async (req, res) =>
  res.json(
    await invoke(res.locals.userId, "update_cart", {
      ...req.body,
      dish_id: req.params.id,
    }),
  ),
);
app.delete("/api/cart/items/:id", async (req, res) =>
  res.json(
    await invoke(res.locals.userId, "update_cart", {
      dish_id: req.params.id,
      quantity: 0,
    }),
  ),
);
app.post("/api/orders/preview", async (_req, res) =>
  res.json(await c.preview(res.locals.userId)),
);
app.post("/api/orders", async (req, res) =>
  res.json(await invoke(res.locals.userId, "place_order", req.body)),
);
app.get("/api/orders", async (_req, res) =>
  res.json(await c.orders(res.locals.userId)),
);
app.get("/api/orders/stream", async (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();
  const send = async () => {
    try {
      if (!(await c.authenticate(res.locals.token))) {
        res.end();
        return;
      }
      res.write(
        "data: " +
          JSON.stringify({
            orders: await c.orders(res.locals.userId),
            cart: await c.cart(res.locals.userId),
          }) +
          "\n\n",
      );
    } catch {
      res.end();
    }
  };
  await send();
  const timer = setInterval(send, 3000);
  res.on("close", () => clearInterval(timer));
});
app.get("/api/orders/:id", async (req, res) =>
  res.json(await c.track(res.locals.userId, req.params.id)),
);
app.post("/api/orders/:id/cancel", async (req, res) =>
  res.json(await c.cancel(res.locals.userId, req.params.id)),
);
app.post("/api/tools/:name", async (req, res) => {
  if (!Object.hasOwn(definitions, req.params.name)) {
    res.status(404).json({ error: "Unknown tool" });
    return;
  }
  res.json(
    await invoke(res.locals.userId, req.params.name as ToolName, req.body),
  );
});
app.all("/mcp", async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).set("Allow", "POST").end();
    return;
  }
  const origin = req.header("origin");
  if (
    origin &&
    !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) &&
    origin !== process.env.PUBLIC_ORIGIN
  ) {
    res.status(403).end();
    return;
  }
  await mcpHandler(req, res, res.locals.userId);
});
const messageSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(10000),
      }),
    )
    .min(1)
    .max(60),
});
app.post("/api/chat", async (req, res) => {
  const { messages } = messageSchema.parse(req.body);
  if (messages.at(-1)?.role !== "user") {
    res.status(400).json({ error: "Expected a user message" });
    return;
  }
  const id = res.locals.userId;
  const key = "chat-user:" + id;
  const now = Date.now();
  const limit = limits.get(key);
  if (!limit || limit.until <= now)
    limits.set(key, { count: 1, until: now + 60000 });
  else if (++limit.count > 20) {
    res
      .set("Retry-After", String(Math.ceil((limit.until - now) / 1000)))
      .status(429)
      .json({ error: "Too many chat requests. Try again shortly." });
    return;
  }
  if (activeChats.has(id) || activeChats.size >= 20) {
    res.status(409).json({ error: "A response is already running" });
    return;
  }
  activeChats.add(id);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  const emit = (event: string, data: any) => {
    if (!res.destroyed)
      res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
  };
  try {
    await chat(
      id,
      res.locals.token,
      "http://127.0.0.1:" + port,
      messages,
      emit,
    );
  } catch (e) {
    emit("error", { message: e instanceof Error ? e.message : "Chat failed" });
  } finally {
    activeChats.delete(id);
    res.end();
  }
});
app.use("/api", (_req, res) =>
  res.status(404).json({ error: "API endpoint not found" }),
);
if (existsSync("dist")) {
  app.use(express.static("dist"));
  app.get(/.*/, (_req, res) => res.sendFile(path.resolve("dist/index.html")));
} else if (process.env.NODE_ENV !== "production") {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: "spa",
  });
  app.use(vite.middlewares);
}
app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: "Invalid input", issues: err.issues });
      return;
    }
    if (err instanceof c.CommerceError) {
      res
        .status(400)
        .json({ error: err.message, code: err.code, details: err.details });
      return;
    }
    if (err.code === "23505") {
      res.status(409).json({ error: "Account already exists" });
      return;
    }
    console.error("Request failed:", err?.code ?? err?.name ?? "unknown");
    res.status(500).json({ error: "Internal server error" });
  },
);
app.listen(port, "0.0.0.0", () =>
  console.log("Twiggy Genie listening on " + port),
);
