// The demo has one business (Demo Studio, made up). Multi-tenant tables, one seeded tenant.
import { DEFAULT_SCORING_RULES } from "@lr/core"; // the default rule list as text
import { db } from "@lr/db";
import { config } from "./config";

export type TenantInfo = { id: string; slug: string; name: string; scoringRules: string; defaultRegion: string; slackChannel: string };

let cached: Promise<TenantInfo> | undefined;
/** The default tenant, created on first use. */
export function defaultTenant(): Promise<TenantInfo> {
  return (cached ??= db().tenant.upsert({
    where: { slug: config().DEFAULT_TENANT_SLUG },
    update: {},
    create: { slug: config().DEFAULT_TENANT_SLUG, name: "Demo Studio", scoringRules: DEFAULT_SCORING_RULES },
  }).catch((e) => { cached = undefined; throw e; }));
}

const tenants = new Map<string, Promise<TenantInfo | null>>();
export function tenantById(id: string): Promise<TenantInfo | null> {
  let t = tenants.get(id);
  if (!t) tenants.set(id, (t = db().tenant.findUnique({ where: { id } })));
  return t;
}
