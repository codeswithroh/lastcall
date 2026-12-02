import { Link } from "react-router-dom";
import { Empty, I, Skeleton, Sparkline } from "../components/viz";
import { CHAINS, DEP, addrUrl, txUrl } from "../lib/chain";
import { ANSWER_UPDATED, useMarkets, type Market } from "../lib/markets";
import { HOURS, quantile, sourcesOf, useLoops, useObservatory, type Loop, type Observatory, type Source } from "../lib/observatory";
import { useAutopilotIds } from "../lib/autopilot";
import { ago, short, useNow } from "../lib/wallet";

const fmtS = (s: number) => (s < 10 ? s.toFixed(1) : s < 120 ? s.toFixed(0) : s < 7200 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`);
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const hm = (t: number) => new Date(t * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });

function sourceName(s: Source) {
  const a = s.source.toLowerCase();
  const b = (DEP?.base ?? {}) as Record<string, string | undefined>;
  if (a === b.demoFeed?.toLowerCase()) return "Demo feed";
  if (a === b.benchFeed?.toLowerCase()) return "Bench feed";
  if (s.topic0 === ANSWER_UPDATED) return "Chainlink ETH/USD";
  return `Event ${short(s.source)}`;
}

export default function ReactivePage() {
  const { markets, error: mErr } = useMarkets();
  const { data: obs, error } = useObservatory();
  const loops = useLoops(markets);
  const auto = useAutopilotIds();
  const now = useNow(5000);

  const yes = loops?.filter((l) => l.kind === "YES") ?? [];
  const no = loops?.filter((l) => l.kind === "NO") ?? [];
  const p50 = quantile(yes.map((l) => l.s), 50);
  const p99 = quantile(yes.map((l) => l.s), 99);
  const acked = obs?.receipts.filter((r) => r.ackAt !== undefined).length ?? 0;
  const retries = obs?.receipts.filter((r) => r.attempts > 1).length ?? 0;
  const gaveUp = obs?.receipts.filter((r) => r.gaveUp).length ?? 0;
  const fuel = obs?.samples.at(-1)?.resolver;
  const burn = obs ? obs.burn.resolverRecent || obs.burn.resolver : 0;
  const runway = fuel !== undefined && burn ? fuel / burn : undefined;

  return (
    <div className="page">
      {(error || mErr) && <div className="notice err">RPC error: {error ?? mErr}</div>}

      <section className="kpis">
        <div className="kpi hot">
          <div className="kpi-head">
            <span>Loops closed</span>
            <span className="kpi-chip">
              {yes.length} YES · {no.length} NO
            </span>
          </div>
          <div className="kpi-num">{loops ? loops.length : "…"}</div>
          <Sparkline values={yes.slice(-40).map((l) => l.s)} w={220} h={34} />
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>YES loop, median</span>
            <span className="kpi-chip">p99 {loops ? fmtS(p99) : "…"} s</span>
          </div>
          <div className="kpi-num">
            {loops ? fmtS(p50) : "…"}
            <small>s</small>
          </div>
          <div className="kpi-cap">Base log to market closed on Unichain</div>
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Resolver fuel</span>
            <span className={`kpi-chip ${runway !== undefined && runway < 2 ? "" : "ok"}`}>{runway !== undefined ? `${runway.toFixed(1)} days left` : "…"}</span>
          </div>
          <div className="kpi-num">
            {fuel !== undefined ? fuel.toFixed(1) : "…"}
            <small>lREACT</small>
          </div>
          <div className="kpi-cap">{burn ? `Burning ${burn.toFixed(1)} a day (last 6 h)` : "Measuring burn"}</div>
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Callback receipts</span>
            <span className="kpi-chip">
              {retries} retried · {gaveUp} gave up
            </span>
          </div>
          <div className="kpi-num">
            {obs ? acked : "…"}
            <small>/ {obs ? obs.receipts.length : "…"}</small>
          </div>
          <div className="kpi-cap">Resolves acknowledged by the hub, last {HOURS} h</div>
        </div>
      </section>

      <section className="grid g-8-4">
        <div className="card">
          <div className="card-head">
            <h3>Every loop, measured</h3>
            <span className="ap-legend">
              <i style={{ ["--c" as string]: "var(--yes)" }} /> YES (answer seen)
              <i style={{ ["--c" as string]: "var(--no)" }} /> NO (deadline, Cron)
            </span>
          </div>
          {!loops ? <Skeleton h={220} /> : loops.length ? <LoopScatter loops={loops} auto={auto} /> : <Empty icon="pulse" text="No closed markets yet." />}
          <div className="foot-note">YES: Base block time to MarketResolved. NO: deadline to MarketResolved. Log scale.</div>
        </div>
        <Health obs={obs} now={now} lastLoop={loops?.at(-1)} runway={runway} />
      </section>

      <section className="grid g-5-7">
        <div className="card">
          <div className="card-head">
            <h3>YES loops by day</h3>
            <span className="ap-legend">
              <i style={{ ["--c" as string]: "var(--accent)" }} /> p50
              <i style={{ ["--c" as string]: "var(--k-ink-4)" }} /> p99
            </span>
          </div>
          {!loops ? <Skeleton h={180} /> : yes.length ? <ByDay loops={yes} /> : <Empty icon="pulse" text="No YES loops yet." />}
        </div>
        <div className="card">
          <div className="card-head">
            <h3>What the resolver listens to</h3>
            <a className="link-sm" href={addrUrl("lasna", DEP?.lasna.resolver)} target="_blank" rel="noreferrer">
              Reactscan <I n="ne" s={12} />
            </a>
          </div>
          {!markets ? <Skeleton h={220} /> : <SubGraph markets={markets} fineOn={obs?.fineOn} />}
        </div>
      </section>

      <section className="grid g-7-5">
        <div className="card">
          <div className="card-head">
            <h3>Cron economy, last {HOURS} h</h3>
            {obs && <span className={`chip ${obs.fineOn ? "live" : "ghost"}`}>{obs.fineOn ? <><i /> 10 s tick on</> : "10 s tick off"}</span>}
          </div>
          {obs ? <CronStrip obs={obs} /> : <Skeleton h={150} />}
        </div>
        <div className="card">
          <div className="card-head">
            <h3>Fuel, last {HOURS} h</h3>
            <span className="ap-legend">
              <i style={{ ["--c" as string]: "var(--c-reactive)" }} /> resolver
              <i style={{ ["--c" as string]: "var(--accent)" }} /> autopilot
            </span>
          </div>
          {obs ? <FuelChart obs={obs} /> : <Skeleton h={150} />}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Resolve requests and receipts</h3>
          <span className="muted hide-sm">Lasna ResolveRequested → Unichain MarketResolved → Lasna ResolveAcknowledged</span>
        </div>
        {!obs ? (
          <Skeleton h={40} n={4} />
        ) : obs.receipts.length ? (
          <div className="tbl rx-tbl">
            <div className="tr th">
              <span>Market</span>
              <span>Sent</span>
              <span>Tries</span>
              <span>Receipt</span>
            </div>
            {obs.receipts.slice(0, 12).map((r) => (
              <div key={r.marketId} className="tr">
                <span className="t-q">
                  <Link to={`/app/markets/${r.marketId}`} className="mono">
                    #{r.marketId}
                  </Link>
                  <span className={`chip ${r.outcome === 0 ? "yes" : "no"}`}>{r.outcome === 0 ? "YES" : "NO"}</span>
                </span>
                <a className="mono ink2" href={txUrl("lasna", r.tx)} target="_blank" rel="noreferrer">
                  {ago(r.firstAt, now)}
                </a>
                <span className={`rx-tries ${r.attempts > 1 ? "warn" : ""}`}>
                  {Array.from({ length: Math.min(4, r.attempts) }, (_, i) => (
                    <i key={i} />
                  ))}
                </span>
                <span>
                  {r.gaveUp ? (
                    <span className="chip no">gave up</span>
                  ) : r.ackAt !== undefined ? (
                    <span className="chip yes">+{fmtS(Math.max(0, r.ackAt - r.firstAt))} s</span>
                  ) : (
                    <span className="chip warn">waiting</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <Empty icon="check" text={`No resolves in the last ${HOURS} h.`} />
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------ charts */

function LoopScatter({ loops, auto }: { loops: Loop[]; auto: Set<number> }) {
  const W = 640,
    H = 220,
    L = 34,
    R = 8,
    T = 10,
    B = 24;
  const t0 = loops[0].at,
    t1 = Math.max(loops.at(-1)!.at, t0 + 3600);
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const ly = (s: number) => Math.log10(Math.max(0.5, Math.min(5000, s)));
  const y = (s: number) => T + (1 - (ly(s) - ly(0.5)) / (ly(5000) - ly(0.5))) * (H - T - B);
  const days: number[] = [];
  for (let d = Math.ceil(t0 / 86400) * 86400; d <= t1; d += 86400) days.push(d);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="obs-svg" role="img" aria-label="Loop latency over time">
      {[1, 10, 100, 1000].map((s) => (
        <g key={s}>
          <line x1={L} x2={W - R} y1={y(s)} y2={y(s)} className="obs-grid" />
          <text x={L - 6} y={y(s) + 3} textAnchor="end" className="obs-tick">
            {s >= 1000 ? "1k" : s}s
          </text>
        </g>
      ))}
      {days.map((d) => (
        <text key={d} x={x(d)} y={H - 6} textAnchor="middle" className="obs-tick">
          {day(d)}
        </text>
      ))}
      {loops.map((l) => (
        <circle key={l.id} cx={x(l.at)} cy={y(l.s)} r={auto.has(l.id) ? 3.2 : 4} className={`obs-dot ${l.kind === "YES" ? "y" : "n"} ${auto.has(l.id) ? "auto" : ""}`}>
          <title>{`#${l.id} ${l.kind} · ${fmtS(l.s)} s · ${day(l.at)} ${hm(l.at)} UTC`}</title>
        </circle>
      ))}
    </svg>
  );
}

function ByDay({ loops }: { loops: Loop[] }) {
  const by = new Map<string, number[]>();
  for (const l of loops) {
    const k = day(l.at);
    by.set(k, [...(by.get(k) ?? []), l.s]);
  }
  const rows = [...by.entries()].slice(-7).map(([d, xs]) => ({ d, n: xs.length, p50: quantile(xs, 50), p99: quantile(xs, 99) }));
  const max = Math.max(...rows.map((r) => r.p99), 1);
  return (
    <div className="byday">
      {rows.map((r) => (
        <div key={r.d} className="byday-col">
          <div className="byday-bars">
            <i className="p99" style={{ height: `${(r.p99 / max) * 100}%` }} title={`p99 ${fmtS(r.p99)} s`} />
            <i className="p50" style={{ height: `${(r.p50 / max) * 100}%` }} title={`p50 ${fmtS(r.p50)} s`} />
          </div>
          <b className="mono">{fmtS(r.p50)}s</b>
          <span>{r.d}</span>
          <em>{r.n} loops</em>
        </div>
      ))}
    </div>
  );
}

function SubGraph({ markets, fineOn }: { markets: Market[]; fineOn?: boolean }) {
  const srcs = sourcesOf(markets).slice(0, 5);
  const W = 640,
    rowH = 44,
    H = Math.max(200, srcs.length * rowH + 40);
  const rx = 330,
    ry = H / 2,
    hx = 560;
  const open = markets.filter((m) => m.status === "Open").length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="obs-svg subg" role="img" aria-label="Sources, resolver and hub">
      {srcs.map((s, i) => {
        const y = 20 + i * rowH + rowH / 2;
        const live = s.markets.filter((m) => m.status === "Open").length;
        return (
          <g key={s.key}>
            <path d={`M190 ${y} C 260 ${y}, 260 ${ry}, ${rx - 36} ${ry}`} className={`subg-edge ${live ? "live" : "idle"}`} strokeWidth={Math.min(6, 1.2 + Math.log2(s.markets.length + 1))} />
            <rect x="8" y={y - 17} width="182" height="34" rx="9" className="subg-box base" />
            <circle cx="24" cy={y} r="4" fill="var(--c-base)" />
            <text x="36" y={y - 2} className="subg-t">
              {sourceName(s)}
            </text>
            <text x="36" y={y + 11} className="subg-s">
              {live ? `${live} open · ` : "idle · "}
              {s.markets.length} markets
            </text>
          </g>
        );
      })}
      <path d={`M${rx} 10 L ${rx} ${ry - 36}`} className={`subg-edge cron ${fineOn ? "live" : "idle"}`} />
      <text x={rx + 8} y="20" className="subg-s">
        Cron10 {fineOn ? "on" : "off"} · Cron1000 always
      </text>
      <circle cx={rx} cy={ry} r="36" className="subg-node rv" />
      <text x={rx} y={ry - 2} textAnchor="middle" className="subg-t">
        Resolver
      </text>
      <text x={rx} y={ry + 12} textAnchor="middle" className="subg-s">
        Lasna
      </text>
      <path d={`M${rx + 36} ${ry - 6} L ${hx - 40} ${ry - 6}`} className="subg-edge live uni" markerEnd="url(#arr)" />
      <path d={`M${hx - 40} ${ry + 6} L ${rx + 36} ${ry + 6}`} className="subg-edge idle uni" />
      <text x={(rx + hx) / 2} y={ry - 14} textAnchor="middle" className="subg-s">
        resolve()
      </text>
      <text x={(rx + hx) / 2} y={ry + 22} textAnchor="middle" className="subg-s">
        MarketCreated / Resolved
      </text>
      <circle cx={hx} cy={ry} r="40" className="subg-node uni" />
      <text x={hx} y={ry - 2} textAnchor="middle" className="subg-t">
        Hub
      </text>
      <text x={hx} y={ry + 12} textAnchor="middle" className="subg-s">
        {open} open
      </text>
      <defs>
        <marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0 0 8 4 0 8z" fill="var(--c-uni)" />
        </marker>
      </defs>
    </svg>
  );
}

function CronStrip({ obs }: { obs: Observatory }) {
  const span = obs.to - obs.from;
  const pct = (t: number) => ((t - obs.from) / span) * 100;
  const onS = obs.fine.reduce((a, f) => a + (f.to - f.from), 0);
  const ticks10 = Math.round(onS / (10 * obs.blockSeconds));
  const ticks1000 = Math.round(span / (1000 * obs.blockSeconds));
  const hours: number[] = [];
  for (let h = Math.ceil(obs.from / 21600) * 21600; h < obs.to; h += 21600) hours.push(h);
  return (
    <div className="cron">
      <div className="cron-row">
        <span>Cron1000</span>
        <div className="cron-track">
          {Array.from({ length: ticks1000 }, (_, i) => (
            <i key={i} className="tick" style={{ left: `${((i + 0.5) / ticks1000) * 100}%` }} />
          ))}
        </div>
        <b className="mono">{ticks1000}</b>
      </div>
      <div className="cron-row">
        <span>Cron10</span>
        <div className="cron-track">
          {obs.fine.map((f, i) => (
            <i key={i} className="span" style={{ left: `${pct(f.from)}%`, width: `${Math.max(0.4, pct(f.to) - pct(f.from))}%` }} title={`${hm(f.from)}–${hm(f.to)} UTC`} />
          ))}
        </div>
        <b className="mono">{ticks10.toLocaleString("en-US")}</b>
      </div>
      <div className="cron-axis">
        {hours.map((h) => (
          <span key={h} style={{ left: `${pct(h)}%` }}>
            {hm(h)}
          </span>
        ))}
      </div>
      <div className="cron-sum">
        <div>
          <b>{((onS / span) * 100).toFixed(0)}%</b>
          <span>of the time on the 10 s tick</span>
        </div>
        <div>
          <b>{obs.fine.length}</b>
          <span>wake-ups, one per deadline or pending receipt</span>
        </div>
      </div>
    </div>
  );
}

function FuelChart({ obs }: { obs: Observatory }) {
  const s = obs.samples;
  if (s.length < 2) return <Empty icon="fuel" text="No balance history." />;
  const W = 420,
    H = 150,
    L = 30,
    B = 18;
  const max = Math.max(...s.map((p) => Math.max(p.resolver, p.autopilot)), 1);
  const x = (i: number) => L + (i / (s.length - 1)) * (W - L - 6);
  const y = (v: number) => 6 + (1 - v / max) * (H - B - 6);
  const path = (k: "resolver" | "autopilot") => s.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p[k]).toFixed(1)}`).join(" ");
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="obs-svg" role="img" aria-label="lREACT balance over time">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - 6} y1={y(max * f)} y2={y(max * f)} className="obs-grid" />
            <text x={L - 5} y={y(max * f) + 3} textAnchor="end" className="obs-tick">
              {(max * f).toFixed(0)}
            </text>
          </g>
        ))}
        <path d={path("resolver")} className="fuel-line rv" />
        <path d={path("autopilot")} className="fuel-line ap" />
        <text x={L} y={H - 4} className="obs-tick">
          {hm(s[0].ts)}
        </text>
        <text x={W - 6} y={H - 4} textAnchor="end" className="obs-tick">
          now
        </text>
      </svg>
      <div className="cron-sum">
        <div>
          <b>{obs.burn.resolver.toFixed(1)}</b>
          <span>resolver lREACT/day, {HOURS} h avg</span>
        </div>
        <div>
          <b>{obs.burn.autopilot.toFixed(1)}</b>
          <span>autopilot lREACT/day</span>
        </div>
      </div>
    </>
  );
}

function Health({ obs, now, lastLoop, runway }: { obs: Observatory | null; now: number; lastLoop?: Loop; runway?: number }) {
  const pendingOld = obs?.receipts.filter((r) => r.ackAt === undefined && !r.gaveUp && now - r.firstAt > 180).length ?? 0;
  const rows: { label: string; val: string; ok: boolean | null; c?: string }[] = [
    ...(["base", "lasna", "uni"] as const).map((k) => {
      const t = obs?.heads[k];
      const age = t !== undefined ? Math.max(0, now - t) : undefined;
      return { label: CHAINS[k].label, val: age !== undefined ? `block ${Math.round(age)}s old` : "…", ok: age === undefined ? null : age < 120, c: CHAINS[k].color };
    }),
    { label: "Resolver runway", val: runway !== undefined ? `${runway.toFixed(1)} days` : "…", ok: runway === undefined ? null : runway > 2 },
    { label: "Unacked resolves", val: obs ? String(pendingOld) : "…", ok: obs ? pendingOld === 0 : null },
    { label: "Last close", val: lastLoop ? `#${lastLoop.id} ${ago(lastLoop.at, now)}` : "…", ok: lastLoop ? now - lastLoop.at < 86400 : null },
  ];
  const bad = rows.filter((r) => r.ok === false).length;
  return (
    <div className="card">
      <div className="card-head">
        <h3>Network health</h3>
        <span className={`chip ${obs ? (bad ? "warn" : "yes") : "ghost"}`}>{obs ? (bad ? `${bad} to watch` : "all good") : "checking"}</span>
      </div>
      <ul className="health">
        {rows.map((r) => (
          <li key={r.label}>
            <i className={r.ok === null ? "" : r.ok ? "ok" : "bad"} style={r.c ? { ["--c" as string]: r.c } : undefined} />
            <span>{r.label}</span>
            <b className="mono">{r.val}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}
