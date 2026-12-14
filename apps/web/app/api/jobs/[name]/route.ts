import { jobPost } from "@lr/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // two models at up to 30 s each, then the other steps

export async function POST(req: Request, ctx: { params: Promise<{ name: string }> }) {
  return jobPost(req, (await ctx.params).name);
}
