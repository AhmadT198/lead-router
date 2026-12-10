// Writes prompt/lead.schema.json from the zod schema. The n8n Structured Output Parser uses this file.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { LeadExtraction } from "../src/schema";

const out = fileURLToPath(new URL("../prompt/lead.schema.json", import.meta.url));
writeFileSync(out, JSON.stringify(z.toJSONSchema(LeadExtraction), null, 2) + "\n");
console.log(`wrote ${out}`);
