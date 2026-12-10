// Trigram similarity computed the way Postgres pg_trgm does, so the database's candidate search
// (`name_norm % $1`) and this final decision agree on what "similar" means.
// pg_trgm: each word is padded with two spaces in front and one behind; similarity = |A∩B| / |A∪B|.

export function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (const word of s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const w = `  ${word} `;
    for (let i = 0; i + 3 <= w.length; i++) out.add(w.slice(i, i + 3));
  }
  return out;
}

export function similarity(a: string, b: string): number {
  const A = trigrams(a), B = trigrams(b);
  if (!A.size && !B.size) return 0;
  let both = 0;
  for (const t of A) if (B.has(t)) both++;
  return both / (A.size + B.size - both);
}
