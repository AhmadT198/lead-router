"use client";
import { useRef } from "react";
import chapters from "./chapters.json";

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** The video, with its chapters as buttons that jump to them. */
export function Player() {
  const ref = useRef<HTMLVideoElement>(null);
  const jump = (t: number) => {
    const v = ref.current;
    if (!v) return;
    v.currentTime = t;
    void v.play().catch(() => {}); // a browser may refuse to start sound without a gesture: the jump still happens
  };
  return (
    <>
      <video ref={ref} className="h-auto w-full rounded-panel border border-line" src="/lead-router-demo.mp4" poster="/video-poster.jpg"
        width={1920} height={1080} controls playsInline preload="metadata" />
      <h2 className="mt-8 text-lg font-semibold">Chapters</h2>
      <ol className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-2" aria-label="Video chapters">
        {chapters.map((c) => (
          <li key={c.t}>
            <button type="button" onClick={() => jump(c.t)} className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left hover:bg-surface-2">
              <span className="num w-10 text-sm text-muted">{clock(c.t)}</span>
              <span>{c.title}</span>
            </button>
          </li>
        ))}
      </ol>
    </>
  );
}
