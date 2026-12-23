import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { mkdirSync } from "node:fs";
import { readFileSync } from "node:fs";

export type Row = Record<string, any>;
export interface Sql {
  query<T extends Row = Row>(sql: string, args?: any[]): Promise<{ rows: T[] }>;
}
const schema = `
CREATE TABLE IF NOT EXISTS users (
 id text PRIMARY KEY, email text UNIQUE, password text, profile jsonb NOT NULL,
 cart jsonb NOT NULL DEFAULT '[]', revision integer NOT NULL DEFAULT 0, budget_override integer
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS order_budget_cap integer;
CREATE TABLE IF NOT EXISTS budget_approvals (
 id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 revision integer NOT NULL, cart_hash text NOT NULL, total integer NOT NULL,
 expires_at timestamptz NOT NULL, used boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS budget_approvals_owner ON budget_approvals(user_id);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash text PRIMARY KEY, user_id text REFERENCES users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS restaurants (id text PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS dishes (id text PRIMARY KEY, restaurant_id text REFERENCES restaurants(id), data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS confirmations (
 id text PRIMARY KEY, user_id text REFERENCES users(id), revision integer NOT NULL, total integer NOT NULL,
 expires_at timestamptz NOT NULL, stage integer NOT NULL, used boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS orders (
 id text PRIMARY KEY, user_id text REFERENCES users(id), data jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), cancelled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS group_invites (
 token_hash text PRIMARY KEY, owner_id text REFERENCES users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL, revoked boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS group_owner ON group_invites(owner_id);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, created_at);
`;
export const restaurants = JSON.parse(
  readFileSync(new URL("../data/restaurants.json", import.meta.url), "utf8"),
) as Row[];
export const dishes = JSON.parse(
  readFileSync(new URL("../data/dishes.json", import.meta.url), "utf8"),
) as Row[];
let pool: pg.Pool | undefined;
let local: PGlite | undefined;
export let db: Sql;
export async function initDb() {
  if (process.env.DATABASE_URL) {
    pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 15000,
    });
    db = pool as Sql;
    const migrationPool = process.env.DATABASE_URL_UNPOOLED
      ? new pg.Pool({
          connectionString: process.env.DATABASE_URL_UNPOOLED,
          connectionTimeoutMillis: 15000,
        })
      : pool;
    try {
      await migrationPool.query(schema);
    } finally {
      if (migrationPool !== pool) await migrationPool.end();
    }
  } else {
    mkdirSync(".local", { recursive: true });
    local = new PGlite(process.env.DB_PATH || ".local/db");
    db = local as Sql;
    await local.exec(schema);
  }
  await transaction(async (tx) => {
    await tx.query(
      "INSERT INTO restaurants (id,data) SELECT item->>'id',item FROM jsonb_array_elements($1::jsonb) AS item ON CONFLICT (id) DO UPDATE SET data=excluded.data",
      [JSON.stringify(restaurants)],
    );
    await tx.query(
      "INSERT INTO dishes (id,restaurant_id,data) SELECT item->>'id',item->>'restaurant_id',item FROM jsonb_array_elements($1::jsonb) AS item ON CONFLICT (id) DO UPDATE SET data=excluded.data",
      [JSON.stringify(dishes)],
    );
  });
}
export async function transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
  if (local) return local.transaction((tx) => fn(tx as Sql));
  const client = await pool!.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client as Sql);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
