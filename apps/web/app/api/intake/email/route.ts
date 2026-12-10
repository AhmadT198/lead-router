// Thin wrapper: the handler lives in @lr/service (http.ts), where it is tested.
export { emailPost as POST } from "@lr/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
