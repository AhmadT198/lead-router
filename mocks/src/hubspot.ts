// An in-memory HubSpot CRM that answers the endpoints both editions call, in HubSpot's request/response shapes.
// It enforces HubSpot's private-app limit (100 requests per rolling 10 s) and records the busiest 10 s it ever saw,
// so a load test can prove the limit was never crossed. It also counts creates per key, which exposes duplicates.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

type Obj = { id: string; properties: Record<string, string | null>; createdAt: string; updatedAt: string; archived: false };
type Kind = "contacts" | "deals";

export const LIMIT_PER_10S = 100;
/** The unique properties an upsert or search can match on, per object type. */
// Deals: the production edition keys them by lr_deal_key (one per request), the n8n edition by lr_contact_key (one per person).
/** Like a new HubSpot account: one company currency. Real HubSpot answers 400 INVALID_OPTION for any other. */
const MOCK_CURRENCIES = (process.env.HUBSPOT_CURRENCIES ?? "USD").split(",").map((x) => x.trim().toUpperCase());
const UNIQUE: Record<Kind, string[]> = { contacts: ["lr_key", "email"], deals: ["lr_deal_key", "lr_contact_key"] };

export function hubspotState() {
  return {
    seq: 1000,
    objects: { contacts: new Map<string, Obj>(), deals: new Map<string, Obj>() } as Record<Kind, Map<string, Obj>>,
    associations: new Set<string>(), // "contactId->dealId"
    createdPerKey: { contacts: {} as Record<string, number>, deals: {} as Record<string, number> },
    requestTimes: [] as number[],
    requests: 0,
    rejected429: 0,
    maxPer10s: 0,
    /** Fault injection: answer the next N requests with 429, whatever the load. */
    force429: 0,
    /** Deals created with no pipeline stage: real HubSpot drops them in a default stage or refuses them. */
    dealsWithoutStage: 0,
  };
}
export type HubspotState = ReturnType<typeof hubspotState>;

const now = () => new Date().toISOString();
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function registerHubspot(app: FastifyInstance, s: () => HubspotState) {
  const keyOf = (kind: Kind, p: Record<string, string | null>) => (kind === "contacts" ? p.lr_key ?? p.email : p.lr_deal_key ?? p.lr_contact_key) ?? "?";

  function find(kind: Kind, prop: string, value: string): Obj | undefined {
    for (const o of s().objects[kind].values()) if (o.properties[prop] === value) return o;
  }
  function create(kind: Kind, props: Record<string, unknown>): Obj {
    const st = s();
    const properties = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, str(v)]));
    for (const u of UNIQUE[kind]) {
      const v = properties[u];
      if (v && find(kind, u, v)) throw Object.assign(new Error(`A ${kind.slice(0, -1)} with ${u}=${v} already exists`), { status: 409 });
    }
    const o: Obj = { id: String(++st.seq), properties, createdAt: now(), updatedAt: now(), archived: false };
    st.objects[kind].set(o.id, o);
    const k = keyOf(kind, properties);
    st.createdPerKey[kind][k] = (st.createdPerKey[kind][k] ?? 0) + 1;
    if (kind === "deals" && !properties.dealstage) st.dealsWithoutStage++;
    return o;
  }
  function update(o: Obj, props: Record<string, unknown>) {
    for (const [k, v] of Object.entries(props)) o.properties[k] = str(v);
    o.updatedAt = now();
    return o;
  }

  // Rate limit + auth on every /hubspot request, before the handler runs.
  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith("/hubspot/")) return;
    const st = s();
    if (!/^Bearer \S+/.test(req.headers.authorization ?? "")) {
      return reply.code(401).send({ status: "error", category: "INVALID_AUTHENTICATION", message: "Authentication credentials not found." });
    }
    const t = Date.now();
    st.requestTimes = st.requestTimes.filter((x) => x > t - 10_000);
    st.requestTimes.push(t);
    st.requests++;
    st.maxPer10s = Math.max(st.maxPer10s, st.requestTimes.length);
    if (st.force429 > 0 || st.requestTimes.length > LIMIT_PER_10S) {
      if (st.force429 > 0) st.force429--;
      st.rejected429++;
      return reply.code(429).header("Retry-After", "1").send({
        status: "error", message: "You have reached your ten_secondly_rolling limit.", errorType: "RATE_LIMIT", policyName: "TEN_SECONDLY_ROLLING",
      });
    }
  });

  for (const kind of ["contacts", "deals"] as Kind[]) {
    const base = `/hubspot/crm/v3/objects/${kind}`;

    // Batch upsert: inputs[{ id, idProperty, properties }]. Creates when no object has that unique value.
    app.post(`${base}/batch/upsert`, async (req, reply) => {
      const { inputs } = req.body as { inputs: { id: string; idProperty: string; properties: Record<string, unknown> }[] };
      if (kind === "contacts") {
        // Like HubSpot: a reserved domain (.example) fails its email check, and the whole batch is refused.
        const bad = inputs.filter((i) => /\.example$/i.test(String(i.properties.email ?? "")));
        if (bad.length) return reply.code(400).send({ status: "error", category: "VALIDATION_ERROR",
          message: `Property values were not valid: ${JSON.stringify(bad.map((i) => ({ isValid: false, message: `Email address ${i.properties.email} is invalid`, error: "INVALID_EMAIL", name: "email" })))}`,
          errors: bad.map((i) => ({ message: `Email address ${i.properties.email} is invalid`, code: "INVALID_EMAIL", context: { propertyName: ["email"] } })) });
      }
      if (kind === "deals") {
        const bad = inputs.find((i) => i.properties.deal_currency_code && !MOCK_CURRENCIES.includes(String(i.properties.deal_currency_code)));
        if (bad) return reply.code(400).send({ status: "error", category: "VALIDATION_ERROR",
          message: `Property values were not valid: "${bad.properties.deal_currency_code}" is not a part of the current effective currency codes`,
          errors: [{ code: "INVALID_OPTION", context: { propertyName: ["deal_currency_code"] } }] });
      }
      const results = inputs.map((i) => {
        const existing = find(kind, i.idProperty, i.id);
        // Like HubSpot: an update echoes only the properties the request sent (not the idProperty, unless sent).
        if (existing) { const u = update(existing, i.properties); return { ...u, properties: { hs_object_id: u.id, ...Object.fromEntries(Object.keys(i.properties).map((k) => [k, u.properties[k] ?? null])) }, new: false }; }
        return { ...create(kind, { ...i.properties, [i.idProperty]: i.id }), new: true };
      });
      return { status: "COMPLETE", results, startedAt: now(), completedAt: now() };
    });

    app.post(base, async (req, reply) => {
      try { return reply.code(201).send(create(kind, (req.body as { properties: Record<string, unknown> }).properties)); }
      catch (e) { return reply.code((e as { status?: number }).status ?? 400).send({ status: "error", category: "CONFLICT", message: (e as Error).message }); }
    });

    app.get(`${base}/:id`, async (req, reply) => {
      const { id } = req.params as { id: string };
      const q = req.query as { idProperty?: string };
      const o = q.idProperty ? find(kind, q.idProperty, id) : s().objects[kind].get(id);
      return o ?? reply.code(404).send({ status: "error", category: "OBJECT_NOT_FOUND", message: "resource not found" });
    });

    app.patch(`${base}/:id`, async (req, reply) => {
      const o = s().objects[kind].get((req.params as { id: string }).id);
      return o ? update(o, (req.body as { properties: Record<string, unknown> }).properties) : reply.code(404).send({ status: "error", category: "OBJECT_NOT_FOUND" });
    });

    // Search: filterGroups are ORed, filters inside a group are ANDed. EQ only (all we use).
    app.post(`${base}/search`, async (req) => {
      const { filterGroups = [] } = req.body as { filterGroups?: { filters: { propertyName: string; operator: string; value: string }[] }[] };
      const hits = [...s().objects[kind].values()].filter((o) =>
        filterGroups.some((g) => g.filters.every((f) => f.operator === "EQ" && (o.properties[f.propertyName] ?? "").toLowerCase() === String(f.value).toLowerCase())),
      );
      return { total: hits.length, results: hits };
    });
  }

  app.post("/hubspot/crm/v4/associations/contacts/deals/batch/create", async (req) => {
    const { inputs } = req.body as { inputs: { from: { id: string }; to: { id: string } }[] };
    for (const i of inputs) s().associations.add(`${i.from.id}->${i.to.id}`);
    return { status: "COMPLETE", results: inputs.map((i) => ({ fromObjectId: i.from.id, toObjectId: i.to.id })) };
  });
  app.put("/hubspot/crm/v4/objects/contacts/:from/associations/default/deals/:to", async (req) => {
    const { from, to } = req.params as { from: string; to: string };
    s().associations.add(`${from}->${to}`);
    return { status: "COMPLETE" };
  });

  // Keep-alive / account check, as a real token would be tested.
  app.get("/hubspot/account-info/v3/details", async () => ({ portalId: 0, accountType: "DEVELOPER_TEST", timeZone: "UTC" }));
}

export function hubspotStats(st: HubspotState) {
  const dupes = (m: Record<string, number>) => Object.entries(m).filter(([, n]) => n > 1).map(([k, n]) => ({ key: k, created: n }));
  return {
    requests: st.requests,
    rejected429: st.rejected429,
    maxPer10s: st.maxPer10s,
    limitPer10s: LIMIT_PER_10S,
    contacts: [...st.objects.contacts.values()].map((o) => ({ id: o.id, ...o.properties })),
    deals: [...st.objects.deals.values()].map((o) => ({ id: o.id, ...o.properties })),
    associations: st.associations.size,
    links: [...st.associations],
    dealsWithoutStage: st.dealsWithoutStage,
    duplicateCreates: { contacts: dupes(st.createdPerKey.contacts), deals: dupes(st.createdPerKey.deals) },
  };
}
