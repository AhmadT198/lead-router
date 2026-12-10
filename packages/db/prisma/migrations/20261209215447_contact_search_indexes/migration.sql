-- Trigram search on contact names needs pg_trgm. Locally it lives in schema public; Supabase keeps extensions in
-- schema "extensions". IF NOT EXISTS makes this a no-op wherever it is already installed.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
SET search_path TO "lead_router", public, extensions;

-- CreateIndex
CREATE INDEX "Contact_nameNorm_idx" ON "Contact" USING GIN ("nameNorm" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Contact_tenantId_sandboxId_companyNorm_idx" ON "Contact"("tenantId", "sandboxId", "companyNorm");
