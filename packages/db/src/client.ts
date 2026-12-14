// One Prisma client per process, on the node-postgres driver (works with Supabase's transaction pooler).
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client";
import { pgConfig } from "./tls";

export * from "./generated/client";

function schemaOf(url: string): string {
  return new URL(url).searchParams.get("schema") ?? "lead_router";
}

let client: PrismaClient | undefined;
export function db(): PrismaClient {
  if (client) return client;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Bad configuration: DATABASE_URL is not set");
  const schema = schemaOf(url);
  // pg_trgm (similarity, the % operator) lives in public locally and in "extensions" on Supabase: both on the path.
  const adapter = new PrismaPg(
    { ...pgConfig(url), max: Number(process.env.DB_POOL_MAX ?? 10), options: `-c search_path=${schema},public,extensions` },
    { schema },
  );
  return (client = new PrismaClient({ adapter }));
}
export async function closeDb() {
  await client?.$disconnect();
  client = undefined;
}
