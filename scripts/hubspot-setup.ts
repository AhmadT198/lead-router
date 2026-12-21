// `pnpm hubspot:setup`: prepares a real HubSpot account for Lead Router. Safe to run again: it creates only what is
// missing and never changes or deletes an existing field.
//   - a "Lead Router" field group on contacts and on deals
//   - the custom fields the app writes (lr_*), with lr_key and lr_deal_key as unique values (the upserts match on them;
//     lr_contact_key is the n8n edition's deal key)
//   - prints the account's deal pipeline and its first stage, the values for HUBSPOT_PIPELINE and HUBSPOT_DEALSTAGE
// Reads HUBSPOT_TOKEN from .env and never prints it.
export {};
const BASE = "https://api.hubapi.com";
const token = process.env.HUBSPOT_TOKEN;
if (!token) throw new Error("HUBSPOT_TOKEN is empty: paste the key from HubSpot into .env first");

type Field = { name: string; label: string; type: string; fieldType: string; hasUniqueValue?: boolean; options?: { label: string; value: string; displayOrder: number }[] };
const GROUP = "lead_router";
const text = (name: string, label: string, unique = false): Field => ({ name, label, type: "string", fieldType: "text", ...(unique && { hasUniqueValue: true }) });
const FIELDS: Record<"contacts" | "deals", Field[]> = {
  contacts: [
    text("lr_key", "Lead Router contact key", true),
    text("lr_email", "Lead Router email (normalised)"),
    text("lr_phone_e164", "Lead Router phone (E.164)"),
    text("lr_name_norm", "Lead Router name (normalised)"),
    text("lr_company_norm", "Lead Router company (normalised)"),
    text("lr_domain", "Lead Router company domain"),
    { name: "lr_last_inbound_at", label: "Lead Router last message at", type: "datetime", fieldType: "date" },
    { name: "lr_replied_at", label: "Lead Router replied at", type: "datetime", fieldType: "date" },
  ],
  deals: [
    text("lr_deal_key", "Lead Router deal key", true),
    text("lr_contact_key", "Lead Router contact key (n8n edition)", true),
    { name: "lr_tier", label: "Lead Router tier", type: "enumeration", fieldType: "select",
      options: ["hot", "warm", "cold"].map((v, i) => ({ label: v[0]!.toUpperCase() + v.slice(1), value: v, displayOrder: i })) },
    { name: "lr_score", label: "Lead Router score", type: "number", fieldType: "number" },
  ],
};

async function hs(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(`${BASE}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  const json: any = await r.json().catch(() => null);
  if (r.status === 401) throw new Error("HubSpot refused the key (401). Check HUBSPOT_TOKEN in .env.");
  if (r.status === 403) throw new Error(`HubSpot says the key lacks a scope for ${method} ${path} (403): ${json?.message ?? ""}`);
  return { status: r.status, json };
}

let created = 0;
for (const obj of ["contacts", "deals"] as const) {
  if ((await hs("GET", `/crm/v3/properties/${obj}/groups/${GROUP}`)).status === 404) {
    const r = await hs("POST", `/crm/v3/properties/${obj}/groups`, { name: GROUP, label: "Lead Router", displayOrder: -1 });
    if (r.status >= 300) throw new Error(`creating the ${obj} group failed (${r.status}): ${r.json?.message}`);
    console.log(`${obj}: created the "Lead Router" group`); created++;
  }
  for (const f of FIELDS[obj]) {
    const have = await hs("GET", `/crm/v3/properties/${obj}/${f.name}`);
    if (have.status === 200) {
      const warn = f.hasUniqueValue && !have.json.hasUniqueValue ? "  (exists, but NOT unique: upserts on it will fail; delete it in HubSpot and run again)" : "";
      console.log(`${obj}: ${f.name} already there${warn}`);
      continue;
    }
    const r = await hs("POST", `/crm/v3/properties/${obj}`, { ...f, groupName: GROUP });
    if (r.status >= 300) throw new Error(`creating ${obj}.${f.name} failed (${r.status}): ${r.json?.message}`);
    console.log(`${obj}: created ${f.name}${f.hasUniqueValue ? " (unique)" : ""}`); created++;
  }
}

const p = await hs("GET", "/crm/v3/pipelines/deals");
if (p.status >= 300) throw new Error(`reading the deal pipelines failed (${p.status}): ${p.json?.message}`);
const pipes = (p.json.results as { id: string; label: string; displayOrder: number; stages: { id: string; label: string; displayOrder: number }[] }[])
  .sort((a, b) => a.displayOrder - b.displayOrder);
const first = pipes[0];
const stage = first?.stages.sort((a, b) => a.displayOrder - b.displayOrder)[0];
console.log(`\n${created ? `Created ${created} item(s).` : "Nothing to create: the account was already set up."}`);
if (first && stage) {
  console.log(`New deals will start in pipeline "${first.label}", stage "${stage.label}".`);
  console.log(`HUBSPOT_PIPELINE=${first.id}\nHUBSPOT_DEALSTAGE=${stage.id}`);
  if (first.id === "default" && stage.id === "appointmentscheduled") console.log("These are the app's defaults: nothing to add to .env.");
  else console.log("Add those two lines to .env (and to the deploy's settings) so new deals start there.");
}
