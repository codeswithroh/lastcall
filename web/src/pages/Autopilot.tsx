import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChainDot, Empty, I, Ring, Skeleton } from "../components/viz";
import { PriceChart, RoundsTimeline, roundViews } from "../components/autopilot";
import { addrUrl, CHAINS } from "../lib/chain";
import { autopilotDeployed, useAutopilot } from "../lib/autopilot";
import { useMarkets } from "../lib/markets";

function useNow(ms = 1000) {
  const [n, set] = useState(Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => set(Date.now() / 1000), ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}

const usd = (x: number, d = 0) => "$" + x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.floor(now - t));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`;
};
const left = (to: number, now: number) => {
  const s = Math.max(0, Math.floor(to - now));
  return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

const LOOP: { k: "base" | "lasna" | "uni"; t: string; s: string }[] = [
  { k: "lasna", t: "Room for a round", s: "a round closed, or Cron finds a gap" },
  { k: "base", t: "Next Chainlink print", s: "Autopilot listens for one, then stops" },
  { k: "uni", t: "Maker opens round", s: "200 tUSD of liquidity" },
  { k: "lasna", t: "Resolver closes it", s: "YES on cross, NO at deadline" },
];

export default function AutopilotPage() {
  const { ap, error } = useAutopilot();
  const { markets } = useMarkets();
  const now = useNow();

  if (!autopilotDeployed) return <Empty icon="bolt" text="Autopilot is not deployed on this build." />;
  if (!ap)
    return (
      <div className="page">
        {error && <div className="notice err">RPC error: {error}</div>}
        <Skeleton h={150} n={1} />
        <Skeleton h={300} />
      </div>
    );

  const rounds = roundViews(ap, markets, now);
  const done = rounds.filter((r) => r.status === "YES" || r.status === "NO");
  const yes = done.filter((r) => r.status === "YES").length;
  const off = ap.paused || ap.makerPaused;
  const recycled = rounds.filter((r) => r.recycled).length;

  return (
    <div className="page">
      {error && <div className="notice err">RPC error: {error}</div>}
      {off && <div className="notice">Autopilot is paused by its owner. Rounds already open still close on their own.</div>}

      <section className="kpis">
        <div className="kpi hot">
          <div className="kpi-head">
            <span>Rounds opened</span>
            <span className="kpi-chip">{off ? "paused" : "running"}</span>
          </div>
          <div className="kpi-num">{rounds.length}</div>
          <div className="kpi-cap">No server. Every round came from a Lasna callback.</div>
        </div>
        <div className="kpi ap-ring">
          <div className="kpi-head">
            <span>Live now</span>
            <span className="kpi-chip">{ap.pending ? `${ap.pending} opening` : ap.listening ? "awaiting print" : `max ${ap.maxOpen}`}</span>
          </div>
          <Ring value={ap.openRounds} total={ap.maxOpen} color="var(--accent)" label="open" size={86} />
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Chainlink ETH/USD</span>
            <span className="kpi-chip">{ap.prints} seen</span>
          </div>
          <div className="kpi-num">
            {ap.lastPrice ? usd(ap.lastPrice, 2) : "…"}
          </div>
          <div className="kpi-cap">{ap.lastPriceAt ? `Printed ${ago(ap.lastPriceAt, now)} on Base Sepolia` : "Waiting for the first print"}</div>
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Closed</span>
            <span className="kpi-chip">{done.length ? `${Math.round((yes / done.length) * 100)}% YES` : "–"}</span>
          </div>
          <div className="kpi-num">{done.length}</div>
          {done.length ? (
            <div className="kpi-split">
              <i className="y" style={{ flexGrow: yes || 0.001 }} />
              <i className="n" style={{ flexGrow: done.length - yes || 0.001 }} />
            </div>
          ) : (
            <div className="kpi-cap">The first close shows up here.</div>
          )}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>ETH/USD vs every round's line</h3>
          <span className="ap-legend">
            <i style={{ ["--c" as string]: "var(--accent)" }} /> open
            <i style={{ ["--c" as string]: "var(--yes)" }} /> YES
            <i style={{ ["--c" as string]: "var(--no)" }} /> NO
          </span>
        </div>
        <PriceChart ap={ap} rounds={rounds} now={now} />
        <div className="foot-note">Shaded side wins YES. Chainlink prints on Base Sepolia every few minutes; any print past a line closes that round.</div>
      </section>

      <section className="grid g-7-5">
        <div className="card">
          <div className="card-head">
            <h3>Rounds</h3>
            <span className="muted">{rounds.length} total</span>
          </div>
          {rounds.length ? (
            <div className="tbl ap-tbl">
              <div className="tr th">
                <span>Round</span>
                <span>Line</span>
                <span>Opened at</span>
                <span>Status</span>
              </div>
              {rounds.slice(0, 12).map((r) => (
                <Link key={r.id} to={`/app/markets/${r.id}`} className="tr">
                  <span className="t-q">
                    <b className="mono">#{r.id}</b>
                    <em>{new Date(r.openedAt * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}</em>
                  </span>
                  <span className={`ap-side ${r.up ? "up" : "down"}`}>
                    {r.up ? "↑ ≥" : "↓ ≤"} {usd(r.threshold)}
                  </span>
                  <span className="mono ink2">{usd(r.price, 2)}</span>
                  <span>
                    {r.status === "Open" ? (
                      <span className="chip live">
                        <i /> {left(r.deadline, now)}
                      </span>
                    ) : (
                      <span className={`chip ${r.status === "YES" ? "yes" : r.status === "NO" ? "no" : "warn"}`}>{r.status}</span>
                    )}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <Empty icon="clock" text={ap.pending ? "First round is on its way from Lasna." : "Waiting for the next Chainlink print to open the first round."} />
          )}
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h3>Timeline</h3>
              <span className="muted">last 8 h</span>
            </div>
            <RoundsTimeline rounds={rounds} now={now} />
          </div>
          <div className="card">
            <div className="card-head">
              <h3>The loop</h3>
              <span className="chip ghost">zero servers</span>
            </div>
            <ol className="ap-loop">
              {LOOP.map((s, i) => (
                <li key={i} style={{ ["--c" as string]: CHAINS[s.k].color }}>
                  <span className="ap-loop-n">{i + 1}</span>
                  <div>
                    <b>{s.t}</b>
                    <span>
                      <ChainDot k={s.k} label /> · {s.s}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section className="grid g-4 ap-stats">
        <div className="card ap-stat">
          <span className="muted">Autopilot fuel</span>
          <b>
            {ap.fuel.toFixed(2)} <small>lREACT</small>
          </b>
          <a href={addrUrl("lasna", ap.pilot)} target="_blank" rel="noreferrer" className="link-sm">
            Reactscan <I n="ne" s={11} />
          </a>
        </div>
        <div className="card ap-stat">
          <span className="muted">Maker bank</span>
          <b>
            {ap.bank.toLocaleString("en-US", { maximumFractionDigits: 0 })} <small>tUSD</small>
          </b>
          <a href={addrUrl("uni", ap.maker)} target="_blank" rel="noreferrer" className="link-sm">
            Uniscan <I n="ne" s={11} />
          </a>
        </div>
        <div className="card ap-stat">
          <span className="muted">Round shape</span>
          <b>
            ±{(ap.bandBps / 100).toFixed(1)}% <small>· {ap.duration / 3600} h · {ap.liquidity} tUSD</small>
          </b>
          <span className="muted">sides alternate, 5 s order delay</span>
        </div>
        <div className="card ap-stat">
          <span className="muted">Liquidity recycled</span>
          <b>
            {recycled} <small>rounds</small>
          </b>
          <span className="muted">{ap.requested} callbacks · {ap.prints} prints used</span>
        </div>
      </section>
    </div>
  );
}
