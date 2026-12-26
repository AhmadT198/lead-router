"""Picks the test and tuning messages for the A/B/C comparison. Reads and writes only load/out/ai-compare (git-ignored).
No message text is stored in this file. Same seed, same picks."""
import csv, json, random, re, sys
csv.field_size_limit(10**9)
D = sys.argv[1]
EM = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"); PH = re.compile(r"(?<!\d)\+?\d[\d ()-]{8,}\d"); UR = re.compile(r"(?:https?://|www\.)\S+")
BARE = re.compile(r"\b[\w-]+\.(?:com|net|org|io|in|co|ai|app|me)\b", re.I); TOOLS = {"make.com", "systeme.io", "monday.com", "cal.com", "copy.ai"}
def fake(t):  # same shape, so the spam check sees what it would have seen
    n = [0]
    def c(f):
        def g(m): n[0] += 1; return f(n[0])
        return g
    t = EM.sub(c(lambda i: f"person{i}@mail.example"), t); t = UR.sub(c(lambda i: f"https://site{i}.example/page"), t)
    t = BARE.sub(lambda m: m[0] if m[0].lower() in TOOLS else c(lambda i: f"site{i}.example")(m), t)
    return PH.sub(c(lambda i: f"+1 555 010 {1000+i}"), t)
norm = lambda t: re.sub(r"\W+", " ", t.lower()).strip()
def uniq(rows, key):
    seen, out = set(), []
    for r in rows:
        k = norm(key(r))
        if k and k not in seen: seen.add(k); out.append(r)
    return out
rnd = random.Random(20261226)

U = uniq(csv.DictReader(open(f"{D}/upwork/files/upwork_jobs_6_2025.csv", encoding="utf-8")), lambda r: r["description"])
U = [r for r in U if 60 <= len(r["description"]) <= 1500]; rnd.shuffle(U)
U.sort(key=lambda r: len(r["description"]) > 800)  # short ones first; the tuning set may get longer ones
OURS = re.compile(r"\b(website|web ?site|landing page|web developer|booking|chat ?bot|automat\w+|wordpress|shopify|zapier|n8n)\b", re.I)
MONEY = re.compile(r"[$€£]\s?\d|\d\s?(?:usd|eur|gbp|k\b)|\bbudget\b", re.I); WHEN = re.compile(r"\b(asap|urgent\w*|deadline|today|tomorrow|this week|next week|within \w+ (?:days?|weeks?|months?)|by (?:monday|friday|the end)|immediately)\b", re.I)
used = set()
def take(n, f):
    got = [r for r in U if r["id"] not in used and f(r)][:n]
    assert len(got) == n, (n, len(got)); used.update(r["id"] for r in got); return got
ours = lambda r: bool(OURS.search(r["title"])); money = lambda r: bool(MONEY.search(r["description"])); when = lambda r: bool(WHEN.search(r["description"]))
test_u = take(9, lambda r: ours(r) and money(r)) + take(4, lambda r: ours(r) and when(r) and not money(r)) + take(4, lambda r: ours(r) and not money(r) and not when(r)) \
    + take(5, lambda r: not ours(r) and money(r)) + take(4, lambda r: not ours(r) and not money(r)) + take(4, lambda r: len(r["description"]) < 160)
tune_u = take(7, lambda r: ours(r) and money(r)) + take(6, lambda r: ours(r) and not money(r)) + take(7, lambda r: not ours(r))

SIGNED = re.compile(r"[.!,]\s*(?!Thank)[A-Z][a-z]+ [A-Z][a-z]+\.?$")  # ends with a name
N = uniq([r for r in csv.DictReader(open(f"{D}/leads/files/SampleData.csv", encoding="utf-8", errors="replace")) if (r["Notes"] or "").strip()], lambda r: r["Notes"])
ASK = re.compile(r"\b(i|i'm|im|my|me)\b|\?|\b(please|pls|want|know|interested|looking)\b", re.I)
PERSONAL = re.compile(r"my name|this is|myself|\bself\b|roll no|\bid\b|\d{4}\s*id|regards|thanks,|sincerely|called|call back|rnr|he is|she is|spoke|@|\d{7,}|\b(mr|mrs|ms|dr)\b", re.I)
N = [r["Notes"].strip() for r in N if 20 <= len(r["Notes"].strip()) <= 700 and ASK.search(r["Notes"]) and not PERSONAL.search(r["Notes"]) and not SIGNED.search(r["Notes"].strip())]
N = [re.sub(r"we ?linn?ga?kar\w*|welinkar|weschool", "SomeSchool", t, flags=re.I) for t in N]
rnd.shuffle(N); longer = [t for t in N if len(t) >= 100]; short = [t for t in N if len(t) < 100]
test_n = longer[:15] + short[:20]; tune_n = longer[15:19] + short[20:26]

S = uniq(csv.DictReader(open(f"{D}/spam/files/spam.csv", encoding="utf-8")), lambda r: r["message"])
# Sexual and drug spam is left out entirely.
BAD = re.compile(r"porn|xxx|sex|nude|naked|intimate|escort|viagra|cialis|slut|teen|girls|kiddie|порн|секс|мефедрон|кокаин|наркот|darknet|даркнет", re.I)
S = [r for r in S if not BAD.search(r["message"] + " " + (r["name"] or ""))]
S = [r["message"].strip() for r in S if 80 <= len(r["message"].strip()) <= 1500]; rnd.shuffle(S)
FOREIGN = re.compile(r"[\u0400-\u04ff\u4e00-\u9fff\uac00-\ud7af\u3040-\u30ff\u0600-\u06ff]")
test_s = [t for t in S if not FOREIGN.search(t)][:11] + [t for t in S if FOREIGN.search(t)][:4]

def msgs(p, rows, rules): return [{"id": f"{p}{i+1:02d}", "source": p, "rules": rules, "channel": "form", "from": {}, "body": fake(t)} for i, t in enumerate(rows)]
up = lambda rs: [f"{r['title']}\n\n{r['description']}" for r in rs]
json.dump({"test": msgs("U", up(test_u), "agency") + msgs("N", test_n, "school") + msgs("S", test_s, "agency"),
           "tune": msgs("TU", up(tune_u), "agency") + msgs("TN", tune_n, "school")}, open(f"{D}/picked.json", "w"), ensure_ascii=False, indent=1)
print(len(test_u), len(test_n), len(test_s), len(tune_u), len(tune_n), "pool notes", len(N))
