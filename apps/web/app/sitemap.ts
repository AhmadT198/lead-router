import type { MetadataRoute } from "next";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://lead-router-lilac.vercel.app";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/scale", "/n8n", "/video"].map((path) => ({ url: `${SITE}${path}` }));
}
