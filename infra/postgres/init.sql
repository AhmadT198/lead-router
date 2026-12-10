-- Runs once, when the volume is new. The app's tables live in schema lead_router (as on the shared Supabase project);
-- n8n gets its own database so the two editions never share state.
CREATE DATABASE n8n;
\connect leadrouter
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE SCHEMA IF NOT EXISTS lead_router;
