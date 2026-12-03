import { useState, type ReactNode } from "react";
import { CHAINS, txUrl, type ChainKey } from "../lib/chain";
import { histogram, LEGACY_EXTRA_S, runs, stats, type Run } from "../lib/stats";

/* ------------------------------------------------------------ icons */

const P: Record<string, ReactNode> = {
  grid: <path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" />,
  markets: <path d="M5 20V10M10 20V4M15 20v-7M20 20V8" />,
  bolt: <path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  proof: <path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6zM9 12l2 2 4-4" />,
  search: <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />,
  wallet: <path d="M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1zM4 7l11-3v3M16 13.5h1" />,
  ne: <path d="M7 17 17 7M8.5 7H17v8.5" />,
  left: <path d="M19 12H5M11 6l-6 6 6 6" />,
  right: <path d="M5 12h14M13 6l6 6-6 6" />,
  clock: <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2" />,
  copy: <path d="M9 9h10v10H9zM5 15V5h10" />,
  fuel: <path d="M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h14M15 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-3-3M8 8h4" />,
  home: <path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z" />,
  check: <path d="M5 12.5 10 17l9-10" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  layers: <path d="M12 3 3 8l9 5 9-5zM3 13l9 5 9-5" />,
  target: <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01" />,
  drop: <path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z" />,
  timer: <path d="M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 9v4M10 2h4" />,
  pilot: <path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.2h-4.2M5.5 21v-4.2h4.2" />,
  radar: <path d="M12 21a9 9 0 1 0-9-9M12 16a4 4 0 1 0-4-4M12 12 4.5 4.5M12 12h.01" />,
  bag: <path d="M4 8h16v12H4zM9 8V6a3 3 0 0 1 6 0v2M4 13h16" />,
  pulse: <path d="M3 12h4l3-7 4 14 3-7h4" />,
  undo: <path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />,
  play: <path d="M7 4.5v15l12-7.5z" />,
  book: <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5zM5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3M9 7h6" />,
  pause: <path d="M8 5v14M16 5v14" />,
};
export function I({ n, s = 18, className }: { n: keyof typeof P | string; s?: number; className?: string }) {
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" className={`ico ${className ?? ""}`} aria-hidden>
      {P[n]}
    </svg>
  );
}

export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="mark">
      <path d="M10 7v18h13" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="22.5" cy="10.5" r="3.4" fill="var(--accent)" />
    </svg>
  );
}

export function ChainDot({ k, label }: { k: ChainKey; label?: boolean }) {
  return (
    <span className="cdot-sm" style={{ ["--c" as string]: CHAINS[k].color }}>
      <i />
      {label && CHAINS[k].short}
    </span>
  );
}

/* ------------------------------------------------------------ loop trail */

const STEPS: { k: ChainKey; title: string }[] = [
  { k: "base", title: "Answer lands" },
  { k: "lasna", title: "react() decides" },
  { k: "uni", title: "Market closes" },
];
const leg = (x?: number) => (x === undefined || !Number.isFinite(x) ? "…" : x <= 0 ? "≤1 s" : `+${x} s`);

/** Base → Lasna → Unichain. `live` = how many steps are lit (0..3). */
export function LoopTrail({
  legs,
  txs,
  live = 3,
  vertical,
}: {
  legs: [number | undefined, number | undefined];
  txs?: { origin?: string; reactive?: string; callback?: string };
  live?: number;
  vertical?: boolean;
}) {
  const tx = [txs?.origin, txs?.reactive, txs?.callback];
  return (
    <div className={`trail ${vertical ? "v" : ""}`}>
      {STEPS.map((s, i) => (
        <div key={s.k} className={`trail-step ${i < live ? "on" : ""} ${i === live ? "next" : ""}`} style={{ ["--c" as string]: CHAINS[s.k].color }}>
          <span className="trail-node">
            <i />
          </span>
          <div className="trail-txt">
            <b>{s.title}</b>
            <span>
              {CHAINS[s.k].short}
              {tx[i] && (
                <a href={txUrl(s.k, tx[i])} target="_blank" rel="noreferrer" className="mono">
                  {tx[i]!.slice(0, 6)}…{tx[i]!.slice(-4)}
                </a>
              )}
            </span>
          </div>
          {i < 2 && (
            <span className={`trail-gap ${i + 1 < live ? "on" : ""}`}>
              <em>{leg(legs[i])}</em>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------ charts */

export function Sparkline({ values, w = 120, h = 36 }: { values: number[]; w?: number; h?: number }) {
  if (!values.length) return null;
  const max = Math.max(...values, 1),
    min = Math.min(...values, 0);
  const pts = values.map((v, i) => [(i / Math.max(1, values.length - 1)) * w, h - 3 - ((v - min) / (max - min || 1)) * (h - 6)]);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="spark" aria-hidden>
      <path d={`${d}L${w},${h}L0,${h}Z`} className="spark-fill" />
      <path d={d} className="spark-line" />
    </svg>
  );
}

type Filter = "all" | "instant" | "guarded";
/** Every benchmark round as a stacked bar: Base→Lasna + Lasna→Unichain. */
export function LoopBars() {
  const [f, setF] = useState<Filter>("all");
  const [hover, setHover] = useState<number | null>(null);
  const list = runs.filter((r) => f === "all" || (f === "instant" ? r.delay === 0 : r.delay > 0));
  const max = Math.max(4, ...list.map((r) => r.latency!.chainLoopS)) + 1;
  const h = hover !== null ? list[hover] : undefined;
  return (
    <div className="lbars">
      <div className="card-head">
        <div>
          <h3>Close time, every round</h3>
          <div className="card-big">
            {stats.p50} s <span>median · p99 {stats.p99} s</span>
          </div>
        </div>
        <div className="seg sm">
          {(
            [
              ["all", "All"],
              ["instant", "Instant"],
              ["guarded", "Lastcall"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} className={f === k ? "on" : ""} onClick={() => setF(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <div className="lbars-plot" onMouseLeave={() => setHover(null)}>
        <div className="lbars-grid">
          {Array.from({ length: max + 1 }, (_, s) => (
            <span key={s} style={{ bottom: `${(s / max) * 100}%` }}>
              {s}s
            </span>
          ))}
        </div>
        <div className="lbars-cols">
          {list.map((r, i) => {
            const a = Math.max(0, r.latency!.chainOriginToReactiveS);
            const b = Math.max(0, r.latency!.chainReactiveToCallbackS);
            const tot = Math.max(r.latency!.chainLoopS, 0.15);
            return (
              <a
                key={i}
                href={txUrl("uni", r.txs?.callback)}
                target="_blank"
                rel="noreferrer"
                className={`lcol ${hover === i ? "on" : ""}`}
                onMouseEnter={() => setHover(i)}
                style={{ ["--d" as string]: `${i * 18}ms` }}
              >
                <span className="lstack" style={{ height: `${(tot / max) * 100}%` }}>
                  <i className="b" style={{ flexGrow: b || 0.001 }} />
                  <i className="a" style={{ flexGrow: a || 0.12 }} />
                </span>
              </a>
            );
          })}
        </div>
        {h && hover !== null && (
          <div className="tip" style={{ left: `${((hover + 0.5) / list.length) * 100}%` }}>
            <b>Market {h.marketId}</b>
            <span>
              <ChainDot k="lasna" /> Base → Lasna {leg(h.latency!.chainOriginToReactiveS)}
            </span>
            <span>
              <ChainDot k="uni" /> Lasna → Unichain {leg(h.latency!.chainReactiveToCallbackS)}
            </span>
            <span className="tip-sum">
              Closed in {h.latency!.chainLoopS} s · {h.delay ? "refunded" : "sniped"}
            </span>
          </div>
        )}
      </div>
      <div className="legend">
        <span>
          <i style={{ background: "var(--c-reactive)" }} /> Base → Lasna
        </span>
        <span>
          <i style={{ background: "var(--accent)" }} /> Lasna → Unichain
        </span>
      </div>
    </div>
  );
}

/** Sniper result per round: instant markets vs Lastcall markets. */
export function OutcomeGrid() {
  const rows: [string, Run[]][] = [
    ["Instant", runs.filter((r) => r.delay === 0)],
    ["Lastcall", runs.filter((r) => r.delay > 0)],
  ];
  return (
    <div className="ogrid">
      {rows.map(([name, rs]) => (
        <div key={name} className="ogrid-row">
          <span className="ogrid-name">{name}</span>
          <div className="ogrid-cells">
            {rs.map((r, i) => (
              <a
                key={i}
                href={txUrl("uni", r.snipe?.tx)}
                target="_blank"
                rel="noreferrer"
                className={`ocell ${r.snipe?.outcome ?? ""}`}
                title={`Market ${r.marketId}: ${r.snipe?.outcome}${r.snipe?.lpLoss ? `, −${(r.snipe.lpLoss / 1e6).toFixed(2)} tUSD` : ""}`}
                style={{ ["--d" as string]: `${i * 25}ms` }}
              />
            ))}
          </div>
        </div>
      ))}
      <div className="legend">
        <span>
          <i className="ocell filled" /> Sniper filled
        </span>
        <span>
          <i className="ocell refunded" /> Refunded
        </span>
      </div>
    </div>
  );
}

export function Ring({ value, total, color, label, size = 112 }: { value: number; total: number; color: string; label: string; size?: number }) {
  const r = 42,
    c = 2 * Math.PI * r,
    f = total ? Math.min(1, value / total) : 0;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className="dring">
      <circle cx="50" cy="50" r={r} fill="none" stroke="var(--k-raise-2)" strokeWidth="8" />
      <circle cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="8" strokeDasharray={`${f * c} ${c}`} strokeLinecap="round" transform="rotate(-90 50 50)" className="dring-arc" />
      <text x="50" y="50" textAnchor="middle" fontSize="19" fontWeight="500" fill="var(--k-ink)">
        {total ? `${value}/${total}` : "–"}
      </text>
      <text x="50" y="65" textAnchor="middle" fontSize="8.5" fill="var(--k-ink-3)">
        {label}
      </text>
    </svg>
  );
}

export function LatencyHistogram() {
  const h = histogram();
  const max = Math.max(1, ...h.map((b) => b.n));
  if (!stats.n) return <Empty icon="markets" text="Rounds appear after the first live loop." />;
  return (
    <div className="hist">
      {h.map((b) => (
        <div key={b.s} className="hist-col">
          <span className="hist-n">{b.n || ""}</span>
          <span className={`hist-bar ${b.s === stats.p50 ? "hot" : ""}`} style={{ height: `${(b.n / max) * 100}%` }} />
          <span className="hist-s">{b.s}s</span>
        </div>
      ))}
    </div>
  );
}

/** Instant market vs Lastcall market, same sniper. */
export function SniperCompare() {
  const a = stats.instant,
    b = stats.guarded;
  if (!stats.n) return <Empty icon="target" text="Run the benchmark to race a sniper against both market types." />;
  return (
    <div className="compare">
      <div className="compare-col">
        <span className="vpill no">Instant</span>
        <Ring value={a.filled} total={a.rounds} color="var(--no)" label="snipes filled" />
        <b className="neg">−{a.lpLoss.toFixed(2)}</b>
        <span className="muted">tUSD from LPs</span>
      </div>
      <span className="compare-vs">vs</span>
      <div className="compare-col">
        <span className="vpill hot">Lastcall · 5 s</span>
        <Ring value={b.refunded} total={b.rounds} color="var(--accent)" label="refunded" />
        <b>{b.lpLoss.toFixed(2)}</b>
        <span className="muted">tUSD from LPs</span>
      </div>
    </div>
  );
}

/** The order delay a market needs = the slowest loop it must outlast. */
export function DelayNeeded() {
  const omni = Number.isFinite(stats.p99) ? stats.p99 : 3;
  const legacy = omni + LEGACY_EXTRA_S;
  const rows = [
    { label: "Reactive Omni", sub: "measured p99", s: omni, cls: "hot" },
    { label: "Old ~7 s blocks", sub: "estimate", s: legacy, cls: "" },
    { label: "Optimistic oracle", sub: "dispute window", s: 7200, cls: "dim", note: "2 h+" },
  ];
  const max = legacy * 1.5;
  return (
    <div className="hbars">
      {rows.map((r) => (
        <div key={r.label} className={`hbar ${r.cls}`}>
          <div className="hbar-label">
            <b>{r.label}</b>
            <span>{r.sub}</span>
          </div>
          <div className="hbar-track">
            <span style={{ width: `${Math.min(100, (r.s / max) * 100)}%` }} />
          </div>
          <div className="hbar-val mono">{r.note ?? `${r.s} s`}</div>
        </div>
      ))}
    </div>
  );
}

export function Empty({ text, icon = "layers", action }: { text: string; icon?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-ico">
        <I n={icon} s={20} />
      </span>
      <span>{text}</span>
      {action}
    </div>
  );
}

export function Skeleton({ h = 120, n = 1 }: { h?: number; n?: number }) {
  return (
    <div className="skel-wrap">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="skel" style={{ height: h }} />
      ))}
    </div>
  );
}
