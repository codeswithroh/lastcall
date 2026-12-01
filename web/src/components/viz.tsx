import { CHAINS, txUrl, type ChainKey } from "../lib/chain";
import { histogram, LEGACY_EXTRA_S, stats } from "../lib/stats";

const fmtS = (s: number) => (Number.isFinite(s) ? `${s.toFixed(s < 10 && s % 1 ? 1 : 0)} s` : "–");

/** Answer on Base → react() on Lasna → market closed on Unichain. */
export function RaceTimeline({
  legs,
  txs,
  live,
}: {
  legs: [number | undefined, number | undefined];
  txs?: { origin?: string; reactive?: string; callback?: string };
  live?: number; // 0..3 how many steps are lit
}) {
  const steps: { k: ChainKey; title: string; tx?: string }[] = [
    { k: "base", title: "Answer lands", tx: txs?.origin },
    { k: "lasna", title: "react() decides", tx: txs?.reactive },
    { k: "uni", title: "Market closes", tx: txs?.callback },
  ];
  const lit = live ?? 3;
  return (
    <div className="race">
      {steps.map((s, i) => (
        <div key={s.k} className="race-step-wrap">
          <div className={`race-step ${i < lit ? "on" : ""}`} style={{ ["--c" as string]: CHAINS[s.k].color }}>
            <div className="race-dot" />
            <div>
              <div className="race-title">{s.title}</div>
              <div className="race-sub">
                {CHAINS[s.k].label}
                {s.tx && (
                  <>
                    {" · "}
                    <a href={txUrl(s.k, s.tx)} target="_blank" rel="noreferrer" className="mono">
                      {s.tx.slice(0, 6)}…{s.tx.slice(-4)}
                    </a>
                  </>
                )}
              </div>
            </div>
          </div>
          {i < 2 && (
            <div className={`race-gap ${i + 1 < lit ? "on" : ""}`}>
              <span>{legs[i] === undefined || !Number.isFinite(legs[i]) ? "…" : (legs[i]! <= 0 ? "≤1 s" : `+${legs[i]} s`)}</span>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function LatencyHistogram() {
  const h = histogram();
  const max = Math.max(1, ...h.map((b) => b.n));
  if (!stats.n) return <Empty text="Benchmark runs appear here after the first live loop." />;
  const W = 360,
    H = 140,
    bw = W / h.length;
  return (
    <svg viewBox={`0 0 ${W} ${H + 22}`} width="100%" role="img" aria-label="Full-loop latency histogram">
      {h.map((b, i) => {
        const bh = (b.n / max) * H;
        return (
          <g key={b.s}>
            <rect x={i * bw + 4} y={H - bh} width={bw - 8} height={bh} rx="5" fill={b.s <= stats.p50 ? "var(--accent)" : "var(--c-reactive)"} opacity={b.n ? 1 : 0.15} />
            {b.n > 0 && (
              <text x={i * bw + bw / 2} y={H - bh - 5} textAnchor="middle" fontSize="11" fill="var(--ink-2)">
                {b.n}
              </text>
            )}
            <text x={i * bw + bw / 2} y={H + 16} textAnchor="middle" fontSize="11" fill="var(--ink-3)">
              {b.s}s
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function Ring({ value, total, color, label }: { value: number; total: number; color: string; label: string }) {
  const r = 42,
    c = 2 * Math.PI * r,
    f = total ? value / total : 0;
  return (
    <div className="ring">
      <svg viewBox="0 0 100 100" width="112" height="112">
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--line)" strokeWidth="10" />
        <circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="10"
          strokeDasharray={`${f * c} ${c}`}
          strokeLinecap="round"
          transform="rotate(-90 50 50)"
        />
        <text x="50" y="49" textAnchor="middle" fontSize="20" fontWeight="800" fill="var(--ink)">
          {total ? `${value}/${total}` : "–"}
        </text>
        <text x="50" y="66" textAnchor="middle" fontSize="9.5" fill="var(--ink-3)">
          {label}
        </text>
      </svg>
    </div>
  );
}

/** Instant market vs Lastcall market, same sniper. */
export function SniperCompare() {
  const a = stats.instant,
    b = stats.guarded;
  if (!stats.n) return <Empty text="Run the benchmark to race a sniper against both market types." />;
  return (
    <div className="compare">
      <div className="compare-col">
        <div className="chip no">Instant market</div>
        <Ring value={a.filled} total={a.rounds} color="var(--no)" label="snipes filled" />
        <div className="big" style={{ color: "var(--no)" }}>
          −{a.lpLoss.toFixed(2)}
        </div>
        <div className="label">tUSD taken from LPs</div>
      </div>
      <div className="compare-vs">vs</div>
      <div className="compare-col">
        <div className="chip yes">Lastcall · {5}s order delay</div>
        <Ring value={b.refunded} total={b.rounds} color="var(--yes)" label="snipes refunded" />
        <div className="big" style={{ color: "var(--yes)" }}>
          −{b.lpLoss.toFixed(2)}
        </div>
        <div className="label">tUSD taken from LPs</div>
      </div>
    </div>
  );
}

/** What one second buys: the order delay a market needs = the slowest loop it must outlast. */
export function DelayNeeded() {
  const omni = Number.isFinite(stats.p99) ? stats.p99 : 3;
  const legacy = omni + LEGACY_EXTRA_S;
  const rows = [
    { label: "Reactive Omni (measured p99)", s: omni, color: "var(--accent)" },
    { label: "Previous ~7 s blocks (estimate)", s: legacy, color: "var(--ink-3)" },
    { label: "Optimistic oracle dispute window", s: 7200, color: "var(--line)", note: "2 h" },
  ];
  const max = legacy * 1.6;
  return (
    <div className="hbars">
      {rows.map((r) => (
        <div key={r.label} className="hbar">
          <div className="hbar-label">{r.label}</div>
          <div className="hbar-track">
            <span style={{ width: `${Math.min(100, (r.s / max) * 100)}%`, background: r.color }} />
          </div>
          <div className="hbar-val mono">{r.note ?? fmtS(r.s)}</div>
        </div>
      ))}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}
