// Creates the demo spreadsheet ("Lead Router – leads", tab "Leads", header row in SHEET_COLUMNS order) in the
// connected Google account and saves its id to .env as SHEET_ID. Run after pnpm google:auth.
import { SHEET_COLUMNS } from "@lr/core";
import { googleAccessToken } from "@lr/service";
import { setEnv } from "./env-file";

const token = await googleAccessToken();
const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const r = await fetch("https://sheets.googleapis.com/v4/spreadsheets", {
  method: "POST", headers: auth,
  body: JSON.stringify({ properties: { title: "Lead Router – leads (demo, fake data)" }, sheets: [{ properties: { title: "Leads", gridProperties: { frozenRowCount: 1 } } }] }),
});
const s = (await r.json()) as { spreadsheetId?: string; spreadsheetUrl?: string; error?: { message: string } };
if (!s.spreadsheetId) throw new Error(`Sheets answered ${r.status}: ${s.error?.message ?? ""}`);
const h = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${s.spreadsheetId}/values/Leads!A1:append?valueInputOption=RAW`, {
  method: "POST", headers: auth, body: JSON.stringify({ values: [[...SHEET_COLUMNS]] }),
});
if (!h.ok) throw new Error(`header row: Sheets answered ${h.status}`);
setEnv("SHEET_ID", s.spreadsheetId);
console.log(`created: ${s.spreadsheetUrl}`);
