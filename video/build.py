"""Edit the raw take into the final video.

    python3 video/build.py             ->  video/out/lead-router-demo.mp4 (1920x1080, H.264 + AAC), a poster and chapters
    python3 video/build.py --publish   ->  copies those three into the site (apps/web)

The edit, as a list of pieces joined end to end:
  1. an opening montage: six quick cuts (frames from the take and the integration screenshots), each with a push-in;
  2. the take itself, played at real speed, except on the route: when a station lights, the frame holds (with a slow
     push towards that station) for as long as its line runs, then the take carries on to the next station. Nothing
     is faked: the order and the moves are the real run's, only held.
Voice clips go where their scene or station starts, captions follow them, a chapter label opens each act, and soft
UI sounds sit on clicks and page changes, well under the voice.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import wave
from pathlib import Path

HERE = Path(__file__).parent
WORK = HERE / "work"
OUT = HERE / "out"
PARTS = WORK / "parts"
IMG = HERE.parent / "apps" / "web" / "public" / "img"
FPS = 30
LEAD = 0.35  # a scene's line starts shortly after the scene does
INK = "0x0F3B35"
HOOK_CUT = 0.7


def run(*args: str) -> None:
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args], check=True)


def enc() -> list[str]:
    return ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS), "-an"]


def chunks(text: str, max_chars: int = 78) -> list[str]:
    """Caption-sized pieces, split at sentence then clause boundaries."""
    out: list[str] = []
    for p in re.split(r"(?<=[.!?:])\s+", text):
        while len(p) > max_chars:
            # prefer a clause break (a comma, then " and ") in the second half of the line; else the last space
            cut = next((c for c in (p.rfind(", ", 0, max_chars), p.rfind(" and ", 0, max_chars)) if c > max_chars * 0.4), p.rfind(" ", 0, max_chars))
            out.append(p[: cut + (1 if p[cut] == "," else 0)].strip())
            p = p[cut + 1 :].strip()
        if p:
            out.append(p)
    return out


def ts(t: float) -> str:
    h, rem = divmod(max(t, 0), 3600)
    m, s = divmod(rem, 60)
    return f"{int(h)}:{int(m):02d}:{s:05.2f}"


class Edit:
    def __init__(self, raw: Path, warmup: float):
        self.raw, self.warmup = raw, warmup
        self.parts: list[Path] = []
        self.length = 0.0

    def _part(self) -> Path:
        return PARTS / f"{len(self.parts):03d}.mp4"

    def seg(self, a: float, b: float) -> None:
        """The take from a to b (take seconds), at real speed."""
        if b - a < 0.04:
            return
        p = self._part()
        run("-ss", f"{self.warmup + a:.3f}", "-i", str(self.raw), "-t", f"{b - a:.3f}",
            "-vf", f"scale=1920:1080:flags=lanczos,fps={FPS}", *enc(), str(p))
        self.parts.append(p)
        self.length += b - a

    def frame(self, t: float) -> Path:
        png = PARTS / f"f{t:08.3f}.png"
        run("-ss", f"{self.warmup + t:.3f}", "-i", str(self.raw), "-frames:v", "1", "-vf", "scale=1920:1080:flags=lanczos", str(png))
        return png

    def push(self, png: Path, dur: float, cx: float = 0.5, cy: float = 0.5, zoom: float = 0.05, back: bool = False) -> None:
        """A still held for dur seconds with an eased push-in towards (cx, cy). Upscaled first so the move doesn't jitter.
        back=True eases in and out again, so the take carries on from the held frame without a jump."""
        n = max(1, round(dur * FPS))
        z = f"1+{zoom}*(0.5-0.5*cos(2*PI*on/{n}))" if back else f"1+{zoom}*(1-pow(1-on/{n},3))"
        p = self._part()
        run("-loop", "1", "-i", str(png), "-vf",
            f"scale=7680:4320:flags=lanczos,zoompan=z='{z}':x='(iw-iw/zoom)*{cx}':y='(ih-ih/zoom)*{cy}':d={n}:s=1920x1080:fps={FPS}",
            "-frames:v", str(n), *enc(), str(p))
        self.parts.append(p)
        self.length += n / FPS


def card(img: Path, out: Path, width: int = 1700, crop: str = "") -> Path:
    """A screenshot on the ink background, as the still scenes show them (crop: ffmpeg crop=w:h:x:y, before scaling)."""
    run("-i", str(img), "-vf", f"{crop + ',' if crop else ''}scale='min({width},iw*2)':-1:flags=lanczos,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color={INK}", "-frames:v", "1", str(out))
    return out


def main() -> None:
    scenes = json.loads((HERE / "script.json").read_text())["scenes"]
    script = {s["id"]: s for s in scenes}
    durations = json.loads((WORK / "durations.json").read_text())
    tl = json.loads((WORK / "timeline.json").read_text())
    starts = {s["id"]: s["start"] for s in tl["scenes"]}
    ev = tl["events"]
    shutil.rmtree(PARTS, ignore_errors=True)
    PARTS.mkdir(parents=True)
    OUT.mkdir(exist_ok=True)
    e = Edit(WORK / "raw.webm", tl["warmup"])

    # ---------- 1. opening montage ----------
    hooks = {x["name"]: x for x in ev if x["kind"] == "hook"}
    centre = lambda b: (min(1, max(0, b["x"] + b["w"] / 2)), min(1, max(0, b["y"] + b["h"] / 2))) if b else (0.5, 0.5)
    for name in ("tabs", "hot", "merged"):
        h = hooks[name]
        e.push(e.frame(h["t"] + 0.15), HOOK_CUT, *centre(h.get("box")), zoom=0.12)
    # the Sheet: from "name" to "tier", large enough to read on a phone
    for f, w, crop in (("hubspot-deals-board.png", 1500, ""), ("slack-alert.png", 1700, ""), ("sheets-rows.png", 1800, "crop=1150:152:410:0")):
        e.push(card(IMG / f, PARTS / f"card-{f}", w, crop), HOOK_CUT, zoom=0.10)
    hook_len = e.length

    # ---------- 2. the take, with holds on the route ----------
    # A page change fades to ink; while the next page loads the frame is just ink: cut that, keep the quick dip.
    whooshes = [x["t"] for x in ev if x["kind"] == "whoosh"]
    loads = [x["t"] for x in ev if x["kind"] == "loaded"]
    cuts = [(w + 0.15, next(l for l in loads if l > w)) for w in whooshes]
    cuts = [(a, b) for a, b in cuts if b - a > 0.05]
    lit = sorted((x for x in ev if x["kind"] == "station"), key=lambda x: x["i"])
    ready = next(x["t"] for x in ev if x["kind"] == "route_ready")
    route_end = starts["card"]
    keys = [f"r_{k}" for k in ("read", "match", "hubspot", "slack", "follow", "sheet")]
    # Stations that light in the same frame (HubSpot and Slack: Slack branches off HubSpot) share one hold: their
    # lines play one after the other on it, and the push heads for the last of them.
    groups: list[dict] = []
    for st in lit:
        at = max(st["t"] + 0.25, ready + 0.15)  # the station has finished lighting
        if groups and at - groups[-1]["at"] < 0.15:
            groups[-1]["st"].append(st)
        else:
            groups.append({"at": max(at, groups[-1]["at"] + 0.05) if groups else at, "st": [st]})
    holds: list[tuple[float, float]] = []  # (take time, held seconds)
    for gi, g in enumerate(groups):
        nxt = groups[gi + 1]["at"] if gi + 1 < len(groups) else route_end
        need = sum(durations[keys[s["i"]]] + 0.35 for s in g["st"]) + (0.55 if gi + 1 == len(groups) else 0)
        holds.append((g["at"], max(0.0, need - (nxt - g["at"]))))

    def out(t: float) -> float:
        """Take time -> output time."""
        return hook_len + t + sum(d for at, d in holds if at <= t) - sum(max(0.0, min(b, t) - a) for a, b in cuts)

    def take(a: float, b: float) -> None:
        """The take from a to b, minus the cuts."""
        for ca, cb in cuts:
            if ca < b and cb > a:
                e.seg(a, ca)
                a = cb
        e.seg(a, b)

    voice: list[tuple[str, float]] = []  # (clip, output start)
    cursor = 0.0
    for (at, d), g in zip(holds, groups):
        take(cursor, at)
        t = e.length + 0.05
        for st in g["st"]:
            voice.append((keys[st["i"]], t))
            t += durations[keys[st["i"]]] + 0.35
        if d > 0.04:
            e.push(e.frame(at), d, *centre(g["st"][-1]["box"]), zoom=0.04, back=True)
        cursor = at
    take(cursor, tl["total"])
    for s in scenes:
        if s["id"] in starts:
            voice.append((s["id"], out(starts[s["id"]]) + LEAD))
    voice.sort(key=lambda v: v[1])

    # join the pieces
    lst = PARTS / "list.txt"
    lst.write_text("".join(f"file '{p.name}'\n" for p in e.parts))
    picture = WORK / "picture.mp4"
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(picture)], check=True)

    # ---------- captions and chapter labels ----------
    lines = []
    for clip, t in voice:
        s = script[clip]
        pieces = chunks(s.get("caption", s["say"]))
        total = sum(len(p) for p in pieces)
        for p in pieces:
            d = durations[clip] * len(p) / total
            # on the route the bottom of the station list needs the space: its lines sit in the empty left column
            lines.append(f"Dialogue: 0,{ts(t)},{ts(t + d)},{'CapRoute' if clip.startswith('r_') else 'Cap'},,0,0,0,,{p}")
            t += d
    chapters = [(0.0, "What Lead Router is")]
    for s in scenes:
        if s.get("chapter") and s["id"] != "title":
            t = out(starts[s["id"]])
            chapters.append((t, s["chapter"]))
            # one text move for every label: rise 12 px and fade in (300 ms), fade out (200 ms)
            lines.append(f"Dialogue: 1,{ts(t + 0.2)},{ts(t + 2.2)},Chap,,0,0,0,,{{\\fad(300,200)\\move(96,84,96,72,0,300)}}{s['chapter']}")
    ass = WORK / "captions.ass"
    ass.write_text(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n"
        "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
        "Alignment, MarginL, MarginR, MarginV, Encoding\n"
        "Style: Cap,Roboto,40,&H00FFFFFF,&H00FFFFFF,&H00353B0F,&H00353B0F,0,0,0,0,100,100,0,0,3,14,0,2,160,160,56,1\n"
        "Style: CapRoute,Roboto,38,&H00FFFFFF,&H00FFFFFF,&H00353B0F,&H00353B0F,0,0,0,0,100,100,0,0,3,12,0,1,226,1190,150,1\n"
        "Style: Chap,Roboto,32,&H00353B0F,&H00353B0F,&H0044B5F2,&H0044B5F2,1,0,0,0,100,100,0,0,3,12,0,7,0,0,0,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" + "\n".join(lines) + "\n"
    )

    # ---------- sound: voice + soft UI sounds ----------
    sfx = WORK / "sfx"
    # gains keep each sound's peak about 8-11 dB under the voice's (measured: voice peaks near -5 dBFS, the sounds near -1)
    cues: list[tuple[Path, float, float]] = []  # (file, output time, gain)
    if (sfx / "click.wav").exists():
        cues += [(sfx / "click.wav", out(x["t"]), 0.20) for x in ev if x["kind"] == "click"]
    if (sfx / "whoosh.wav").exists():
        cues += [(sfx / "whoosh.wav", out(x["t"]) - 0.12, 0.12) for x in ev if x["kind"] == "whoosh"]
        cues += [(sfx / "whoosh.wav", out(x["t"]) + 0.05, 0.08) for x in ev if x["kind"] == "punch"]
    if (sfx / "tick.wav").exists():
        cues += [(sfx / "tick.wav", i * HOOK_CUT, 0.18) for i in range(6)]
    inputs, filters, labels = ["-i", str(picture)], [], []
    n = 1
    for clip, t in voice:
        inputs += ["-i", str(WORK / "audio" / f"{clip}.wav")]
        ms = int(t * 1000)
        filters.append(f"[{n}:a]aresample=48000,aformat=channel_layouts=mono,adelay={ms}[v{n}]")
        labels.append(f"[v{n}]")
        n += 1
    vmix = f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0[voice]"
    filters.append(vmix)
    slabels = []
    for f, t, g in cues:
        inputs += ["-i", str(f)]
        ms = int(max(t, 0) * 1000)
        filters.append(f"[{n}:a]aresample=48000,aformat=channel_layouts=mono,volume={g},adelay={ms}[s{n}]")
        slabels.append(f"[s{n}]")
        n += 1
    if slabels:
        filters.append(f"[voice]{''.join(slabels)}amix=inputs={1 + len(slabels)}:normalize=0[mix]")
    else:
        filters.append("[voice]anull[mix]")
    filters.append("[mix]loudnorm=I=-16:TP=-2:LRA=11[aout]")
    filters.append(f"[0:v]ass={ass}[vout]")
    final = OUT / "lead-router-demo.mp4"
    run(*inputs, "-filter_complex", ";".join(filters), "-map", "[vout]", "-map", "[aout]",
        "-c:v", "libx264", "-preset", "slow", "-crf", "23", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart", "-t", f"{e.length:.2f}", str(final))

    # poster: the closing card, without captions
    run("-ss", f"{out(starts['end']) + 3:.2f}", "-i", str(picture), "-frames:v", "1", "-q:v", "3", str(OUT / "video-poster.jpg"))
    # chapters (YouTube's format, and for the /video page) + what the checks need
    (OUT / "chapters.json").write_text(json.dumps([{"t": round(t, 1), "title": c} for t, c in chapters], indent=1))
    (OUT / "chapters.txt").write_text("".join(f"{int(t // 60)}:{int(t % 60):02d} {c}\n" for t, c in chapters))
    (WORK / "edit.json").write_text(json.dumps({
        "hook": hook_len, "length": e.length, "voice": voice,
        "holds": [{"stations": [keys[s["i"]] for s in g["st"]], "out": out(at) - d, "take": at, "held": d} for (at, d), g in zip(holds, groups)],
        "scenes": {k: out(v) for k, v in starts.items()},
    }, indent=1))
    short = [c for (t, c), (t2, _) in zip(chapters, chapters[1:] + [(e.length, "")]) if t2 - t < 10]
    print(f"✓ {final} ({e.length:.1f}s), hook {hook_len:.1f}s, route holds {', '.join(f'{d:.1f}' for _, d in holds)}s")
    print("chapters:", " | ".join(f"{int(t // 60)}:{int(t % 60):02d} {c}" for t, c in chapters), *(["SHORT: " + ", ".join(short)] if short else []))


def publish() -> None:
    """Copy the video, its poster and its chapters into the site."""
    web = HERE.parent / "apps" / "web"
    shutil.copy(OUT / "lead-router-demo.mp4", web / "public" / "lead-router-demo.mp4")
    shutil.copy(OUT / "video-poster.jpg", web / "public" / "video-poster.jpg")
    shutil.copy(OUT / "chapters.json", web / "app" / "video" / "chapters.json")
    print("✓ copied into apps/web")


if __name__ == "__main__":
    import sys
    if "--publish" in sys.argv:
        publish()
    else:
        main()
