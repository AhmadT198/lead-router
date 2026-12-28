"""The 90-second video: its own script and voice (script-90s.json), cut from the same take as the full video.

    python3 video/build_short.py             ->  video/out/lead-router-90s.mp4 and its poster (the full video is left alone)
    python3 video/build_short.py --publish   ->  copies both into the site (apps/web)

Needs: capture.mjs's take, the clips of script-90s.json in work/short-voice/clips (voiced like voice.py's), and the
three close-ups assets/channel-*.png. Every line has its own piece of the take; when the piece is shorter than the
line, its last frame holds. No chapter labels: they would cover the headings.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import wave

import build as b

SHORT = b.WORK / "short"
CLIPS = b.WORK / "short-voice" / "clips"
GAP = 0.45  # between two lines
PAUSE = 0.32  # the longest pause left inside a line
NOTE = "In this demo, nothing is really sent."


def tighten(clip: str) -> float:
    """Trims the clip's edges and long pauses; returns its new length."""
    out = SHORT / f"{clip}.wav"
    b.run("-i", str(CLIPS / f"{clip}.wav"), "-af",
          f"silenceremove=start_periods=1:start_threshold=-38dB:start_silence=0.03:stop_periods=-1:stop_threshold=-38dB:stop_duration={PAUSE}:stop_silence={PAUSE}",
          str(out))
    with wave.open(str(out)) as w:
        return w.getnframes() / w.getframerate()


def sentences(clip: str, text: str, dur: float) -> list[tuple[str, float, float]]:
    """Each sentence with its start and end in the clip: the longest pauses are the sentence ends."""
    parts = re.split(r"(?<=[.?!])\s+", text)
    log = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(SHORT / f"{clip}.wav"), "-af", "silencedetect=n=-38dB:d=0.12", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    gaps = [(float(a), float(z)) for a, z in re.findall(r"silence_start: ([\d.]+).*?silence_end: ([\d.]+)", log, re.S)]
    gaps = [g for g in gaps if g[0] > 0.3 and g[1] < dur - 0.3]
    assert len(gaps) >= len(parts) - 1, f"{clip}: {len(parts)} sentences but {len(gaps)} pauses"
    total = sum(map(len, parts))
    chosen, left = [], sorted(gaps)
    for i in range(1, len(parts)):  # the longer pauses near where the text says the sentence ends
        guess = dur * sum(map(len, parts[:i])) / total
        best = max(left, key=lambda g: (g[1] - g[0]) - 0.35 * abs(g[0] - guess))
        chosen.append(best)
        left = [g for g in left if g[0] > best[0]] or left
    starts = [0.0] + [g[1] for g in chosen]
    return list(zip(parts, starts, [g[0] for g in chosen] + [dur]))


def main() -> None:
    lines_in = json.loads((b.HERE / "script-90s.json").read_text())["lines"]
    text = {s["id"]: s.get("caption", s["say"]) for s in lines_in}
    tl = json.loads((b.WORK / "timeline.json").read_text())
    at = {s["id"]: s["start"] for s in tl["scenes"]}
    ev = tl["events"]
    times = lambda kind: [x["t"] for x in ev if x["kind"] == kind]
    after = lambda kind, t: next(x for x in times(kind) if x > t)
    shutil.rmtree(SHORT, ignore_errors=True)
    shutil.rmtree(b.PARTS, ignore_errors=True)
    SHORT.mkdir(parents=True)
    b.PARTS.mkdir(parents=True)
    dur = {c: tighten(c) for c in text}
    e = b.Edit(b.WORK / "raw.webm", tl["warmup"])
    voice: list[tuple[str, float]] = []
    played: list[tuple[float, float, float]] = []  # (take start, take end, output start), to place the clicks

    def seg(a: float, z: float) -> None:
        if z - a >= 0.04:
            played.append((a, z, e.length))
            e.seg(a, z)

    def line(clip: str, *pieces: tuple[float, float], focus: dict | None = None) -> None:
        """One line over its pieces of the take: the last piece is cut to fit, or its last frame holds."""
        start = e.length
        voice.append((clip, start + 0.05))
        end = start + 0.05 + dur[clip] + GAP
        for a, z in pieces:
            z = min(z, a + max(0.0, end - e.length))
            seg(a, z)
        if end - e.length > 0.04:
            cx, cy = (focus["x"] + focus["w"] / 2, focus["y"] + focus["h"] / 2) if focus else (0.5, 0.5)
            e.push(e.frame(z - 0.04), end - e.length, cx, cy, zoom=0.03 if focus else 0.012, back=bool(focus))

    # the problem: one close-up per channel, then all three with the last one fading out of sight
    d = dur["p_problem"]
    voice.append(("p_problem", 0.05))
    img = lambda c: b.HERE / "assets" / f"channel-{c}.png"
    ends = [t - 0.1 for _, t, _ in sentences("p_problem", text["p_problem"], d)[1:]] + [d + GAP]
    for c, until in zip(("whatsapp", "form", "email"), ends):
        e.push(b.card(img(c), b.PARTS / f"ch-{c}.png", 860), until + 0.05 - e.length, zoom=0.06)
    three = b.PARTS / "three.png"
    b.run("-i", str(img("whatsapp")), "-i", str(img("form")), "-i", str(img("email")), "-filter_complex",
          f"color={b.INK}:s=1920x1080[bg];[0]scale=560:-1[a];[1]scale=560:-1[b];[2]scale=560:-1,format=rgba,colorchannelmixer=aa=0.22[c];"
          "[bg][a]overlay=60:(H-h)/2[x];[x][b]overlay=680:(H-h)/2[y];[y][c]overlay=1300:(H-h)/2", "-frames:v", "1", str(three))
    e.push(three, ends[3] + 0.05 - e.length, zoom=0.03)

    lit = sorted((x for x in ev if x["kind"] == "station"), key=lambda x: x["i"])
    done = [x["t"] + 0.25 for x in lit]  # each station, finished lighting
    clicks = times("click")
    send_from = done[0] - (dur["p_send"] + GAP + 0.05)
    line("p_catch", (send_from - (dur["p_catch"] + GAP + 0.05), send_from))
    line("p_send", (send_from, done[0]))
    line("p_read", (done[0], done[0] + 0.1), focus=lit[0]["box"])
    slack = max(done[2], done[3])
    seg(done[0] + 0.1, slack - 0.3)
    note_from = e.length
    line("p_slack", (slack - 0.3, slack), focus=lit[3]["box"])
    line("p_hubspot", (slack, done[5] + 0.2))
    note_to = e.length

    # the glide to the card, its drafts, and Approve
    approve = next(t for t in clicks if t > at["card"])
    line("p_drafts", (done[5] + 0.2, approve - 1.6))
    line("p_approve", (approve - dur["p_approve"] + 0.1, approve + 1.0))
    skip, approve2, reply = [t for t in clicks if at["reply"] < t][:3]
    line("p_skip", (skip - 0.4, reply - 0.25))
    line("p_reply", (reply - 0.25, after("punch", reply) - 0.05))

    submit = [t for t in clicks if at["merge"] < t < at["real"]][-1]
    joined = next(x["t"] for x in ev if x["kind"] == "hook" and x["name"] == "merged")
    line("p_merge", (submit - 2.2, submit + 1.0), (joined - 0.1, at["real"] - 0.7))

    # the load test: the counts, then the times with "What went wrong" under them for the AI's mistake
    loaded = after("loaded", at["scale"])
    first, second = [t for t in times("punch") if t > at["scale"]][:2]
    line("p_busy", (loaded + 0.3, first + 7.0))
    counted = played[-1][1]
    line("p_result", (counted, first + 7.2))
    line("p_mistake", (second - 1.2, second + 0.75 + 4.4))
    loaded = after("loaded", at["end"])
    line("p_end", (loaded + 0.3, loaded + 7))
    seg(played[-1][1], played[-1][1] + 1.2)

    lst = b.PARTS / "list.txt"
    lst.write_text("".join(f"file '{p.name}'\n" for p in e.parts))
    picture = SHORT / "picture.mp4"
    b.run("-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(picture))

    # captions, in the full video's styles
    route = {"p_read", "p_slack", "p_hubspot"}
    subs = []
    for clip, t in voice:
        for words, a, z in sentences(clip, text[clip], dur[clip]):
            pieces, at_ = b.chunks(words), t + a
            for p in pieces:
                n = (z - a) * len(p) / sum(map(len, pieces))
                subs.append(f"Dialogue: 0,{b.ts(at_)},{b.ts(at_ + n)},{'CapRoute' if clip in route else 'Cap'},,0,0,0,,{p}")
                at_ += n
    subs.append(f"Dialogue: 1,{b.ts(note_from)},{b.ts(note_to)},CapRoute,,226,1190,84,,{{\\fs28\\1c&HC9D9D3&\\fad(250,200)}}{NOTE}")
    full = (b.WORK / "captions.ass").read_text()
    ass = SHORT / "captions.ass"
    ass.write_text(full[: full.index("Dialogue:")] + "\n".join(subs) + "\n")

    sfx = b.WORK / "sfx"
    sounds = [(SHORT / f"{c}.wav", t, 1.0) for c, t in voice]
    sounds += [(sfx / "click.wav", o + t - a, 0.20) for t in clicks for a, z, o in played if a <= t < z]
    sounds += [(sfx / "tick.wav", t, 0.12) for t in (0, ends[0], ends[1])]
    inputs, filters = ["-i", str(picture)], []
    for n, (f, t, g) in enumerate(sounds, 1):
        inputs += ["-i", str(f)]
        filters.append(f"[{n}:a]aresample=48000,aformat=channel_layouts=mono,volume={g},adelay={int(max(t, 0) * 1000)}[a{n}]")
    filters.append("".join(f"[a{n}]" for n in range(1, len(sounds) + 1)) + f"amix=inputs={len(sounds)}:normalize=0,loudnorm=I=-16:TP=-2:LRA=11[aout]")
    filters.append(f"[0:v]ass={ass}[vout]")
    final = b.OUT / "lead-router-90s.mp4"
    b.run(*inputs, "-filter_complex", ";".join(filters), "-map", "[vout]", "-map", "[aout]", "-c:v", "libx264", "-preset", "slow", "-crf", "23",
          "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart", "-t", f"{e.length:.2f}", str(final))
    poster(picture)
    print(f"✓ {final} ({e.length:.1f}s)")
    print(" | ".join(f"{c[2:]} {t:.1f}-{t + dur[c]:.1f}" for c, t in voice))


def poster(picture) -> None:
    """The lead on its route, every station lit, without captions."""
    b.run("-ss", "31.9", "-i", str(picture), "-frames:v", "1", "-q:v", "3", str(b.OUT / "video-short-poster.jpg"))


def publish() -> None:
    public = b.HERE.parent / "apps" / "web" / "public"
    for f in ("lead-router-90s.mp4", "video-short-poster.jpg"):
        shutil.copy(b.OUT / f, public / f)
    print("✓ copied into apps/web")


if __name__ == "__main__":
    publish() if "--publish" in sys.argv else main()
