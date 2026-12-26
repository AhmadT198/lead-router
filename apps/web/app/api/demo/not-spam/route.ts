// Thin wrapper: the handler lives in @lr/service (demo-api.ts), where it is tested.
export { demoNotSpamPost as POST } from "@lr/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
