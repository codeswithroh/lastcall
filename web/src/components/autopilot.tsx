import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { Market } from "../lib/markets";
import type { Autopilot, Round } from "../lib/autopilot";

export type RoundView = Round & { status: "Open" | "Closing" | "YES" | "NO"; end: number };

/** Joins Autopilot rounds with the hub's market state. */
export function roundViews(ap: Autopilot, markets: Market[] | null, now: number): RoundView[] {
  const byId = new Map((markets ?? []).map((m) => [m.id, m]));
  return ap.rounds.map((r) => {
    const m = byId.get(r.id);
    if (m?.status === "Resolved") return { ...r, status: m.outcome!, end: m.resolvedAt };
    if (now >= r.deadline) return { ...r, status: "Closing", end: now };
    return { ...r, status: "Open", end: now };
  });
}

const usd0 = (x: number) => "$" + x.toLocaleString("en-US", { maximumFractionDigits: 0 });
const hhmm = (t: number) => new Date(t * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
const COLOR: Record<RoundView["status"], string> = { Open: "var(--accent)", Closing: "var(--warn)", YES: "var(--yes)", NO: "var(--no)" };

type ChartProps = { ap: Autopilot; rounds: RoundView[]; now: number; h?: number };

/** Chainlink ETH/USD prints as a line, every round's threshold as a segment over its lifetime.
 * Drawn at the container's real width so labels stay legible on a phone. */
export function PriceChart(props: ChartProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(760);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref}>
      <PriceSvg {...props} W={w} />
    </div>
  );
}

function PriceSvg({ ap, rounds, now, h = 260, W }: ChartProps & { W: number }) {
  const H = W < 560 ? 200 : h,
    pad = { l: 8, r: 64, t: 14, b: 24 };
  const pts = ap.history;
  if (pts.length < 2) return <div className="ap-chart-empty">Loading Chainlink prints…</div>;
  const t0 = Math.min(pts[0].at, ...rounds.map((r) => r.openedAt).filter((t) => t > pts[0].at - 3600));
  const t1 = Math.max(now, ...rounds.filter((r) => r.status === "Open").map((r) => r.deadline));
  const shown = rounds.filter((r) => r.end >= t0);
  const vals = [...pts.map((p) => p.price), ...shown.map((r) => r.threshold)];
  const lo = Math.min(...vals),
    hi = Math.max(...vals);
  const span = Math.max(hi - lo, lo * 0.004);
  const y0 = lo - span * 0.12,
    y1 = hi + span * 0.12;
  const x = (t: number) => pad.l + ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - y0) / (y1 - y0)) * (H - pad.t - pad.b);
  // Chainlink prices are step functions: hold each print until the next.
  let d = `M${x(pts[0].at)},${y(pts[0].price)}`;
  for (let i = 1; i < pts.length; i++) d += `H${x(pts[i].at)}V${y(pts[i].price)}`;
  d += `H${x(now)}`;
  const last = pts[pts.length - 1];
  const nt = W < 560 ? 3 : 5;
  const ticks = Array.from({ length: nt }, (_, i) => t0 + ((t1 - t0) * i) / (nt - 1));
  const grid = Array.from({ length: 4 }, (_, i) => y0 + ((y1 - y0) * (i + 0.5)) / 4);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="ap-chart" role="img" aria-label="ETH/USD and round thresholds">
      {grid.map((v) => (
        <g key={v}>
          <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="ap-grid" />
          {Math.abs(y(v) - y(last.price)) > 14 && (
            <text x={W - pad.r + 6} y={y(v) + 3} className="ap-axis">
              {usd0(v)}
            </text>
          )}
        </g>
      ))}
      {ticks.map((t, i) => (
        <text key={t} x={x(t)} y={H - 6} className="ap-axis" textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
          {hhmm(t)}
        </text>
      ))}
      <line x1={x(now)} x2={x(now)} y1={pad.t} y2={H - pad.b} className="ap-now" />
      {shown.map((r) => (
        <g key={r.id} style={{ ["--c" as string]: COLOR[r.status] }} className={`ap-seg ${r.status === "Open" ? "live" : ""}`}>
          <rect x={x(Math.max(r.openedAt, t0))} y={r.up ? y(y1) : y(r.threshold)} width={Math.max(1, x(r.status === "Open" ? r.deadline : r.end) - x(Math.max(r.openedAt, t0)))} height={r.up ? y(r.threshold) - y(y1) : y(y0) - y(r.threshold)} className="ap-zone" />
          <line x1={x(Math.max(r.openedAt, t0))} x2={x(r.status === "Open" ? r.deadline : r.end)} y1={y(r.threshold)} y2={y(r.threshold)} className="ap-thr" />
          {r.status !== "Open" && r.status !== "Closing" && <circle cx={x(r.end)} cy={y(r.threshold)} r="4" className="ap-end" />}
        </g>
      ))}
      <path d={d} className="ap-line" />
      <circle cx={x(now)} cy={y(last.price)} r="4.5" className="ap-dot" />
      <text x={W - pad.r + 6} y={y(last.price) + 4} className="ap-last">
        {usd0(last.price)}
      </text>
    </svg>
  );
}

/** One bar per round on a shared time axis. */
export function RoundsTimeline({ rounds, now, hours = 8 }: { rounds: RoundView[]; now: number; hours?: number }) {
  const t1 = Math.max(now, ...rounds.filter((r) => r.status === "Open").map((r) => r.deadline));
  const t0 = t1 - hours * 3600;
  const rows = rounds.filter((r) => (r.status === "Open" ? r.deadline : r.end) > t0).slice(0, 8);
  const pct = (t: number) => Math.max(0, Math.min(100, ((t - t0) / (t1 - t0)) * 100));
  if (!rows.length) return <div className="ap-chart-empty">No rounds in the last {hours} h yet.</div>;
  return (
    <div className="tl">
      <div className="tl-rows">
        {rows.map((r) => {
          const a = pct(r.openedAt),
            b = pct(r.status === "Open" ? r.deadline : r.end),
            n = pct(now);
          return (
            <Link key={r.id} to={`/app/markets/${r.id}`} className="tl-row" style={{ ["--c" as string]: COLOR[r.status] }}>
              <span className="tl-label">
                <b className="mono">#{r.id}</b>
                <em>
                  {r.up ? "≥" : "≤"} {usd0(r.threshold)}
                </em>
              </span>
              <span className="tl-track">
                <i className="tl-bar" style={{ left: `${a}%`, width: `${Math.max(1.5, b - a)}%` }}>
                  {r.status === "Open" && <i className="tl-fill" style={{ width: `${Math.max(0, Math.min(100, ((n - a) / Math.max(0.01, b - a)) * 100))}%` }} />}
                </i>
                <i className="tl-now" style={{ left: `${n}%` }} />
              </span>
              <span className={`chip sm ${r.status === "YES" ? "yes" : r.status === "NO" ? "no" : r.status === "Open" ? "live" : "warn"}`}>
                {r.status === "Open" && <i />}
                {r.status}
              </span>
            </Link>
          );
        })}
      </div>
      <div className="tl-axis mono">
        <span>{hhmm(t0)}</span>
        <span>{hhmm(t0 + (t1 - t0) / 2)}</span>
        <span>{hhmm(t1)}</span>
      </div>
    </div>
  );
}
