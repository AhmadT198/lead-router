// Thin wrapper: the handlers live in @lr/service (http.ts), where they are tested.
export { whatsappGet as GET, whatsappPost as POST } from "@lr/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
