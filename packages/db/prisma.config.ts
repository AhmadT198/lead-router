// Prisma 7 reads the connection for migrations from here (not from schema.prisma).
// Locally DATABASE_URL points at the compose Postgres; on Supabase use the session pooler / direct URL for migrations.
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5462/leadrouter?schema=lead_router" },
});
