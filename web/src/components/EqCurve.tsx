/** The ten bands as Radio Stills draws them: dots on standing lines, joined by
 * one smooth curve, hanging on springs (port of still/app.py). */
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { BANDS, pullBands } from "../soundLogic";

const HEIGHT = 214;
const TOP = 30; // where the +12 dB end of the lines is
const TALL = 150;
const STEP = 10; // ms per spring step; Radio Stills uses 25

const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);
const height = (db: number) => TOP + (TALL * (12 - db)) / 24;

/** One step of the dots on their springs, each also tugged by the two beside it. */
function swing(target: number[], dots: number[], speed: number[]) {
  const off = target.map((t, i) => t - dots[i]);
  const next = off.map((o, i) => {
    const near = [off[i - 1], off[i + 1]].filter((v) => v !== undefined);
    const mean = near.reduce((a, b) => a + b, 0) / near.length;
    return (speed[i] + 0.2 * o + 0.09 * (o - mean)) * 0.7;
  });
  return { dots: dots.map((d, i) => d + next[i]), speed: next };
}

/** Moves the springs in fixed steps, so the motion is the same on any screen,
 * and draws every frame between the last two steps. */
function useSprings(target: number[], held: number | null) {
  const [dots, setDots] = useState(target);
  const state = useRef({ dots: target, speed: target.map(() => 0) });
  const key = target.join();
  useEffect(() => {
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const goal = key.split(",").map(Number);
    let last = performance.now();
    let owed = STEP; // move on the first frame
    let before = state.current.dots;
    let frame = requestAnimationFrame(function draw(time) {
      // After a pause (hidden window) carry on, without racing to catch up.
      owed += Math.min(Math.max(time - last, 0), 100);
      last = time;
      let done = still;
      while (!done && owed >= STEP) {
        owed -= STEP;
        before = state.current.dots;
        const step = swing(goal, before, state.current.speed);
        // The dot in the hand does not lag.
        if (held !== null) {
          step.dots[held] = goal[held];
          step.speed[held] = 0;
        }
        state.current = step;
        done =
          step.speed.every((v) => Math.abs(v) < 0.02) &&
          step.dots.every((d, i) => Math.abs(goal[i] - d) < 0.05);
      }
      if (done) {
        state.current = { dots: goal, speed: goal.map(() => 0) };
        setDots(goal);
        return;
      }
      const part = owed / STEP;
      setDots(state.current.dots.map((d, i) => (i === held ? d : before[i] + (d - before[i]) * part)));
      frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, [key, held]);
  return dots;
}

export function EqCurve({
  bands,
  on,
  set,
}: {
  bands: number[];
  on: boolean;
  set: (values: Record<string, number>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [held, setHeld] = useState<number | null>(null);
  // The bands as they were when a dot was taken, so neighbours follow it.
  const grab = useRef<number[] | null>(null);
  const dots = useSprings(bands, held);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const step = width / BANDS.length;
  const points = dots.map((db, i) => [step * (i + 0.5), height(db)]);
  const p = [points[0], ...points, points[points.length - 1]];
  const line =
    `M${points[0]}` +
    points
      .slice(1)
      .map((_, q) => {
        const [a, b, c, d] = p.slice(q, q + 4);
        const one = [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6];
        const two = [c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6];
        return `C${one} ${two} ${c}`;
      })
      .join("");
  const ink = on ? "var(--color-lime)" : "#737373";

  const drag = (i: number, e: PointerEvent<SVGGElement>) => {
    const y = e.clientY - box.current!.getBoundingClientRect().top;
    const db = Math.round(Math.min(12, Math.max(-12, 12 - ((y - TOP) / TALL) * 24)) * 2) / 2;
    set(pullBands(grab.current ?? bands, i, db));
  };
  const release = () => {
    grab.current = null;
    setHeld(null);
  };
  const press = (i: number, e: KeyboardEvent) => {
    const move = { ArrowUp: 0.5, ArrowDown: -0.5, PageUp: 3, PageDown: -3 }[e.key];
    if (move === undefined) return;
    e.preventDefault();
    set(pullBands(bands, i, Math.min(12, Math.max(-12, bands[i] + move))));
  };

  return (
    <div ref={box} className="w-full" style={{ height: HEIGHT }}>
      {width > 0 && (
        <svg width={width} height={HEIGHT} className="block overflow-visible text-[10px] sm:text-xs">
          <rect x="0" y={height(0)} width={width} height="1" fill="#ffffff1a" />
          {points.map(([x], i) => (
            <line key={i} x1={x} x2={x} y1={TOP} y2={TOP + TALL} stroke="#ffffff1a" strokeWidth="2" strokeLinecap="round" />
          ))}
          <path d={`${line}L${points[9][0]},${height(0)}L${points[0][0]},${height(0)}Z`} fill={ink} fillOpacity="0.16" />
          <path d={line} fill="none" stroke={ink} strokeWidth="3" strokeLinecap="round" />
          {BANDS.map((frequency, i) => {
            const label = frequency >= 1000 ? `${Math.floor(frequency / 1000)}k` : `${frequency}`;
            const [x, y] = points[i];
            return (
              <g
                key={frequency}
                role="slider"
                tabIndex={0}
                aria-label={`${label} Hz`}
                aria-orientation="vertical"
                aria-valuemin={-12}
                aria-valuemax={12}
                aria-valuenow={bands[i]}
                aria-valuetext={`${signed(bands[i])} dB`}
                className="group cursor-pointer touch-none outline-none"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  grab.current = [...bands];
                  setHeld(i);
                  drag(i, e);
                }}
                onPointerMove={(e) => held === i && drag(i, e)}
                onPointerUp={release}
                onPointerCancel={release}
                onKeyDown={(e) => press(i, e)}
              >
                <rect x={x - step / 2} y={TOP - 8} width={step} height={TALL + 16} fill="transparent" />
                <circle
                  cx={x}
                  cy={y}
                  r={held === i ? 9 : 7}
                  fill="#fff"
                  className="group-hover:[r:9px] group-focus-visible:stroke-lime group-focus-visible:stroke-[3px]"
                />
                <text x={x} y="12" textAnchor="middle" fill="#ffffffe6" className="tabular-nums">
                  {signed(bands[i])}
                </text>
                <text x={x} y={TOP + TALL + 24} textAnchor="middle" fill="#ffffff8c">
                  {label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
