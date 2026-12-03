import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { erc20Abi, formatEther, maxUint256, parseUnits, type Address, type Hex } from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";
import {
  ChainDot,
  DelayNeeded,
  Empty,
  I,
  LatencyHistogram,
  LoopBars,
  LoopTrail,
  Mark,
  OutcomeGrid,
  Skeleton,
  SniperCompare,
  Sparkline,
} from "../components/viz";
import { ABI, CHAINS, DEP, addrUrl, deployed, pub, txUrl, walletOn } from "../lib/chain";
import { WalletProvider, useWallet } from "../lib/wallet";
import { useActivity, useMarketActivity, withMarketEvents } from "../lib/activity";
import { ActivityFeed } from "../components/activity";
import { LiquidityCard, PriceHistory } from "../components/liquidity";
import { ANSWER_UPDATED, OPS, fetchMarket, resolutionTrail, useHeads, useMarkets, type Market, type ResolutionTrail } from "../lib/markets";
import { failed, runs, stats } from "../lib/stats";
import { autopilotDeployed, useAutopilot, useAutopilotIds } from "../lib/autopilot";
import { RoundsTimeline, roundViews } from "../components/autopilot";
import AutopilotPage from "./Autopilot";
import VerifyPage from "./Verify";
import ReactivePage from "./Reactive";
import PortfolioPage from "./Portfolio";
import ReplayPage from "./Replay";
import DocsPage from "./Docs";

/* ================================================================== helpers */

const isFeed = (m: Market, which: "demoFeed" | "benchFeed") =>
  !!DEP && m.spec.source.toLowerCase() === ((DEP.base as Record<string, string>)[which] ?? "").toLowerCase();
const feedName = (m: Market) => (isFeed(m, "demoFeed") ? "Demo ETH/USD" : isFeed(m, "benchFeed") ? "Bench ETH/USD" : m.spec.topic0 === ANSWER_UPDATED ? "Chainlink ETH/USD" : "Custom event");
const isPrice = (m: Market) => m.spec.topic0 === ANSWER_UPDATED && m.spec.field === 1;
const usd = (x: bigint | number, d = 0) => "$" + (typeof x === "bigint" ? Number(x) / 1e8 : x).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const ruleText = (m: Market) => (isPrice(m) ? `${OPS[m.spec.op]} ${usd(m.spec.threshold)}` : `${OPS[m.spec.op]} ${m.spec.threshold.toString()}`);
const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const cents = (p: number) => `${(p * 100).toFixed(0)}¢`;
const qText = (m: Market) => (isFeed(m, "benchFeed") ? `Benchmark round: ETH/USD ${ruleText(m)}` : m.question);

function useNow(ms = 1000) {
  const [n, set] = useState(Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => set(Date.now() / 1000), ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}
function left(to: number, now: number) {
  const s = Math.max(0, Math.floor(to - now));
  if (!s) return "closed";
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

function useFeedPrice(source?: Address, on = true) {
  const [p, set] = useState<bigint | null>(null);
  useEffect(() => {
    if (!source || !on) return;
    let live = true;
    // Chainlink aggregators reject contract callers (our reads go through Multicall3); use the proxy.
    const proxied = DEP?.base.chainlinkEthUsdProxy && source.toLowerCase() === DEP.base.chainlinkEthUsd?.toLowerCase();
    const address = proxied ? DEP!.base.chainlinkEthUsdProxy! : source;
    const tick = () =>
      pub.base
        .readContract({ address, abi: ABI.feed, functionName: "latestAnswer" })
        .then((x) => live && set(x as bigint))
        .catch(() => {});
    tick();
    const t = setInterval(tick, 4000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [source, on]);
  return p;
}

/* ================================================================== shell */

const NAV = [
  { group: "Trade", items: [
    { to: "/app", label: "Overview", icon: "grid", end: true },
    { to: "/app/markets", label: "Markets", icon: "markets" },
    { to: "/app/autopilot", label: "Autopilot", icon: "pilot" },
    { to: "/app/race", label: "Race lab", icon: "bolt" },
    { to: "/app/portfolio", label: "Portfolio", icon: "bag" },
  ] },
  { group: "Build", items: [
    { to: "/app/create", label: "New market", icon: "plus" },
    { to: "/app/docs", label: "Docs", icon: "book" },
  ] },
  { group: "Verify", items: [
    { to: "/app/proof", label: "Proof", icon: "proof" },
    { to: "/app/replay", label: "Replay", icon: "play" },
    { to: "/app/reactive", label: "Observatory", icon: "radar" },
  ] },
];
const TITLES: [RegExp, string, string][] = [
  [/^\/app\/?$/, "Overview", "Live state of every market"],
  [/^\/app\/markets\/\d+\/verify/, "Verify", "Re-check the close against Base"],
  [/^\/app\/markets\/\d+/, "Market", "Trade and watch it close"],
  [/^\/app\/autopilot/, "Autopilot", "Rounds that run themselves"],
  [/^\/app\/markets/, "Markets", "Pick one to trade"],
  [/^\/app\/race/, "Race lab", "Fire an answer, time the close"],
  [/^\/app\/create/, "New market", "Pick the answer, open the pool"],
  [/^\/app\/proof/, "Proof", "Every round, on-chain"],
  [/^\/app\/reactive/, "Observatory", "Every loop Reactive ran for us"],
  [/^\/app\/portfolio/, "Portfolio", "Positions, orders, payouts"],
  [/^\/app\/docs/, "Docs", "SDK, MCP, embeds, contracts"],
  [/^\/app\/replay\/\d+/, "Replay", "One close, block by block"],
  [/^\/app\/replay/, "Replay", "Pick a close to watch"],
];

/** Resolver burn, measured from its Lasna balance now and 6 hours ago. */
function useFuel() {
  const [v, set] = useState<{ bal: number; burn?: number }>();
  useEffect(() => {
    if (!DEP) return;
    (async () => {
      const head = await pub.lasna.getBlockNumber();
      const back = BigInt(Math.round((6 * 3600) / 1.08));
      const [now, then] = await Promise.all([
        pub.lasna.getBalance({ address: DEP.lasna.resolver }),
        pub.lasna.getBalance({ address: DEP.lasna.resolver, blockNumber: head - back }).catch(() => undefined),
      ]);
      const bal = Number(formatEther(now));
      const drop = then !== undefined ? Number(formatEther(then)) - bal : -1;
      set({ bal, burn: drop > 0 ? (drop / 6) * 24 : undefined });
    })().catch(() => {});
  }, []);
  return v;
}

export default function Dashboard() {
  return (
    <WalletProvider>
      <Shell />
    </WalletProvider>
  );
}

function Shell() {
  const heads = useHeads(4000);
  const fuel = useFuel();
  const loc = useLocation();
  const nav = useNavigate();
  const { account, tusd, connect } = useWallet();
  const [q, setQ] = useState("");
  const [, title, sub] = TITLES.find(([r]) => r.test(loc.pathname)) ?? TITLES[0];
  const { markets } = useMarkets(10000);
  const openN = markets?.filter((m) => m.status === "Open").length;
  const days = fuel?.burn ? fuel.bal / fuel.burn : undefined;

  useEffect(() => {
    document.querySelector(".d-tabbar a.on")?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [loc.pathname]);

  useEffect(() => {
    document.body.classList.add("lx-body");
    window.scrollTo(0, 0);
    return () => document.body.classList.remove("lx-body");
  }, [loc.pathname]);

  return (
    <div className="dash">
      <aside className="d-side">
        <Link to="/" className="d-brand">
          <Mark size={22} /> Lastcall
        </Link>
        <nav className="d-nav">
          {NAV.map((g) => (
            <div key={g.group} className="d-group">
              <span className="d-glabel">{g.group}</span>
              {g.items.map((n) => (
                <NavLink key={n.to} to={n.to} end={"end" in n ? n.end : false} className={({ isActive }) => (isActive ? "on" : "")}>
                  <I n={n.icon} />
                  <span>{n.label}</span>
                  {n.to === "/app/markets" && openN !== undefined && <em>{openN}</em>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="fuel">
          <div className="fuel-top">
            <span className="fuel-ico">
              <I n="fuel" s={16} />
            </span>
            <div>
              <b>Resolver fuel</b>
              <span>Pays for every close</span>
            </div>
          </div>
          <div className="fuel-num">
            {fuel !== undefined ? fuel.bal.toFixed(1) : "…"} <span>lREACT</span>
          </div>
          <div className="fuel-bar">
            <i style={{ width: `${Math.min(100, ((days ?? 0) / 7) * 100)}%` }} />
          </div>
          <div className="fuel-foot">
            <span>{days !== undefined ? `~${days.toFixed(1)} days left` : fuel ? "topped up, measuring" : ""}</span>
            <a href={addrUrl("lasna", DEP?.lasna.resolver)} target="_blank" rel="noreferrer">
              Reactscan <I n="ne" s={12} />
            </a>
          </div>
        </div>
      </aside>

      <div className="d-main">
        <header className="d-top">
          <div className="d-title">
            <h1>{title}</h1>
            <span>{sub}</span>
          </div>
          <form
            className="d-search"
            onSubmit={(e) => {
              e.preventDefault();
              nav(`/app/markets${q ? `?q=${encodeURIComponent(q)}` : ""}`);
            }}
          >
            <I n="search" s={16} />
            <input placeholder="Search markets" value={q} onChange={(e) => setQ(e.target.value)} />
            <kbd>↵</kbd>
          </form>
          <div className="d-heads" title="Latest block on each chain">
            {(["base", "lasna", "uni"] as const).map((k) => (
              <span key={k} style={{ ["--c" as string]: CHAINS[k].color }}>
                <i />
                <b>{CHAINS[k].short}</b>
                <em className="mono">{heads[k] ? heads[k]!.toLocaleString("en-US") : "…"}</em>
              </span>
            ))}
          </div>
          {account ? (
            <span className="d-wallet">
              <span className="d-bal">
                <I n="wallet" s={15} /> {tusd !== undefined ? `${tusd.toLocaleString("en-US", { maximumFractionDigits: 0 })} tUSD` : "…"}
              </span>
              <span className="d-addr mono">
                <i className="avatar" style={{ ["--h" as string]: parseInt(account.slice(2, 6), 16) % 360 }} />
                {short(account)}
              </span>
            </span>
          ) : (
            <button className="btn primary" onClick={() => connect().catch(() => {})}>
              <I n="wallet" s={15} /> Connect wallet
            </button>
          )}
        </header>
        {!deployed && <div className="notice">Contracts are not deployed yet.</div>}
        <main className="d-content" key={loc.pathname}>
          <Routes>
            <Route index element={<Overview />} />
            <Route path="markets" element={<MarketsPage />} />
            <Route path="markets/:id" element={<MarketDetail />} />
            <Route path="markets/:id/verify" element={<VerifyPage />} />
            <Route path="autopilot" element={<AutopilotPage />} />
            <Route path="race" element={<RaceLab />} />
            <Route path="create" element={<CreateMarket />} />
            <Route path="proof" element={<Proof />} />
            <Route path="reactive" element={<ReactivePage />} />
            <Route path="portfolio" element={<PortfolioPage />} />
            <Route path="replay" element={<ReplayPage />} />
            <Route path="docs" element={<DocsPage />} />
            <Route path="replay/:id" element={<ReplayPage />} />
          </Routes>
        </main>
      </div>

      <nav className="d-tabbar">
        {NAV.flatMap((g) => g.items).map((n) => (
          <NavLink key={n.to} to={n.to} end={"end" in n ? n.end : false} className={({ isActive }) => (isActive ? "on" : "")}>
            <I n={n.icon} s={20} />
            <span>{n.label === "Observatory" ? "Reactive" : n.label.split(" ")[0]}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

/* ================================================================== shared market bits */

function StatusChip({ m }: { m: Market }) {
  if (m.status === "Resolved") return <span className={`chip ${m.outcome === "YES" ? "yes" : "no"}`}>{m.outcome}</span>;
  if (m.status === "Closed") return <span className="chip warn">Closing</span>;
  return (
    <span className="chip live">
      <i /> Open
    </span>
  );
}

function OddsBar({ p, thin }: { p: number; thin?: boolean }) {
  return (
    <div className={`odds ${thin ? "thin" : ""}`}>
      <i className="y" style={{ width: `${p * 100}%` }} />
      <i className="n" />
    </div>
  );
}

function AutoBadge() {
  return (
    <span className="chip auto" title="Opened by the Lasna Autopilot">
      <I n="pilot" s={12} /> Autopilot
    </span>
  );
}

function MarketCard({ m }: { m: Market }) {
  const now = useNow();
  const auto = useAutopilotIds();
  const done = m.status === "Resolved";
  return (
    <Link to={`/app/markets/${m.id}`} className={`mcard ${done ? "done" : ""}`}>
      <div className="mcard-top">
        <span className="src">
          <ChainDot k="base" /> {feedName(m)}
        </span>
        <span className="mcard-chips">
          {auto.has(m.id) && <AutoBadge />}
          <StatusChip m={m} />
        </span>
      </div>
      <h4>{qText(m)}</h4>
      {done ? (
        <div className={`verdict ${m.outcome === "YES" ? "yes" : "no"}`}>
          <I n={m.outcome === "YES" ? "check" : "x"} s={16} /> Resolved {m.outcome}
        </div>
      ) : (
        <div className="mcard-odds">
          <div>
            <b className="y">{cents(m.yesPrice)}</b>
            <span>YES</span>
          </div>
          <OddsBar p={m.yesPrice} />
          <div className="r">
            <b className="n">{cents(1 - m.yesPrice)}</b>
            <span>NO</span>
          </div>
        </div>
      )}
      <div className="mcard-foot">
        <span>
          <I n="target" s={13} /> {ruleText(m)}
        </span>
        <span>
          <I n="timer" s={13} /> {m.orderDelay ? `${m.orderDelay}s` : "instant"}
        </span>
        <span>
          <I n="clock" s={13} /> {done ? new Date(m.resolvedAt * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : left(m.deadline, now)}
        </span>
      </div>
    </Link>
  );
}

/* ================================================================== overview */

function Overview() {
  const { markets, error } = useMarkets();
  const now = useNow();
  const open = markets?.filter((m) => m.status === "Open") ?? [];
  const resolved = markets?.filter((m) => m.status === "Resolved") ?? [];
  const yes = resolved.filter((m) => m.outcome === "YES").length;
  const last = runs[runs.length - 1];
  const loops = runs.map((r) => r.latency!.chainLoopS);
  const activity = useActivity();

  return (
    <div className="page">
      {error && <div className="notice err">RPC error: {error}</div>}

      <section className="kpis">
        <div className="kpi hot">
          <div className="kpi-head">
            <span>Median close</span>
            <span className="kpi-chip">p99 {stats.p99} s</span>
          </div>
          <div className="kpi-num">
            {stats.p50}
            <small>s</small>
          </div>
          <Sparkline values={loops} w={220} h={34} />
        </div>
        <Link to="/app/markets" className="kpi">
          <div className="kpi-head">
            <span>Open markets</span>
            <span className="kpi-chip">
              <I n="ne" s={12} />
            </span>
          </div>
          <div className="kpi-num">{markets ? open.length : "…"}</div>
          <div className="kpi-dots">
            {open.slice(0, 12).map((m) => (
              <i key={m.id} style={{ ["--p" as string]: m.yesPrice }} title={qText(m)} />
            ))}
          </div>
        </Link>
        <div className="kpi">
          <div className="kpi-head">
            <span>Closed by Reactive</span>
            <span className="kpi-chip">{resolved.length ? `${Math.round((yes / resolved.length) * 100)}% YES` : "–"}</span>
          </div>
          <div className="kpi-num">{markets ? resolved.length : "…"}</div>
          <div className="kpi-split">
            <i className="y" style={{ flexGrow: yes || 0.001 }} />
            <i className="n" style={{ flexGrow: resolved.length - yes || 0.001 }} />
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Kept from snipers</span>
            <span className="kpi-chip ok">
              {stats.guarded.refunded}/{stats.guarded.rounds} refunded
            </span>
          </div>
          <div className="kpi-num">
            {stats.instant.lpLoss.toFixed(0)}
            <small>tUSD</small>
          </div>
          <div className="kpi-cap">What instant markets lost in the same test</div>
        </div>
      </section>

      {autopilotDeployed && <AutopilotStrip />}

      <section className="grid g-8-4">
        <div className="card">
          <LoopBars />
        </div>
        <div className="card live-card">
          <div className="card-head">
            <h3>Latest loop</h3>
            <span className="chip ghost mono">market {last?.marketId}</span>
          </div>
          <LoopTrail vertical legs={[last?.latency?.chainOriginToReactiveS, last?.latency?.chainReactiveToCallbackS]} txs={last?.txs} />
          <Link to="/app/race" className="btn primary block">
            <I n="bolt" s={16} /> Fire your own answer
          </Link>
        </div>
      </section>

      <section className="grid g-5-7">
        <div className="card">
          <div className="card-head">
            <h3>Sniper, round by round</h3>
            <Link to="/app/proof" className="link-sm">
              Proof <I n="ne" s={12} />
            </Link>
          </div>
          <OutcomeGrid />
          <div className="osum">
            <div>
              <span>Instant markets</span>
              <b className="neg">−{stats.instant.lpLoss.toFixed(2)}</b>
              <em>tUSD taken from LPs</em>
            </div>
            <div>
              <span>Lastcall markets</span>
              <b className="hotc">{stats.guarded.lpLoss.toFixed(2)}</b>
              <em>every late order refunded</em>
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h3>Open markets</h3>
            <Link to="/app/markets" className="link-sm">
              View all <I n="ne" s={12} />
            </Link>
          </div>
          {!markets ? (
            <Skeleton h={44} n={4} />
          ) : open.length ? (
            <div className="tbl">
              <div className="tr th">
                <span>Market</span>
                <span>YES</span>
                <span>Odds</span>
                <span>Closes</span>
              </div>
              {open.slice(0, 6).map((m) => (
                <Link key={m.id} to={`/app/markets/${m.id}`} className="tr">
                  <span className="t-q">
                    <b>{qText(m)}</b>
                    <em>
                      {feedName(m)} · {ruleText(m)}
                    </em>
                  </span>
                  <span className="t-p">{cents(m.yesPrice)}</span>
                  <span>
                    <OddsBar p={m.yesPrice} thin />
                  </span>
                  <span className="chip ghost">{left(m.deadline, now)}</span>
                </Link>
              ))}
            </div>
          ) : (
            <Empty
              icon="markets"
              text="No open markets."
              action={
                <Link to="/app/create" className="btn sm">
                  Open one
                </Link>
              }
            />
          )}
        </div>
      </section>

      {resolved.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h3>Recently closed</h3>
            <span className="muted">{resolved.length} total</span>
          </div>
          <div className="closed-strip">
            {resolved.slice(0, 10).map((m) => (
              <Link key={m.id} to={`/app/markets/${m.id}`} className={`closed ${m.outcome === "YES" ? "yes" : "no"}`}>
                <span className="closed-o">{m.outcome}</span>
                <span className="closed-q">{qText(m)}</span>
                <span className="closed-id mono">#{m.id}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h3>Live activity</h3>
          <span className="chip live">
            <i /> Unichain
          </span>
        </div>
        <div className="feed-2col">
          <ActivityFeed acts={withMarketEvents(activity.acts, markets)} loading={activity.loading && !markets} max={10} />
        </div>
      </section>
    </div>
  );
}

function AutopilotStrip() {
  const { ap } = useAutopilot();
  const { markets } = useMarkets();
  const now = useNow();
  const rounds = ap ? roundViews(ap, markets, now) : [];
  return (
    <section className="card">
      <div className="card-head">
        <h3>
          <I n="pilot" s={15} /> Autopilot rounds
        </h3>
        <span className="ap-head-chips">
          {ap && (
            <>
              <span className="chip live">
                <i /> {ap.openRounds}/{ap.maxOpen} live
              </span>
              <span className="chip ghost mono">ETH {ap.lastPrice ? usd(ap.lastPrice, 2) : "…"}</span>
            </>
          )}
          <Link to="/app/autopilot" className="link-sm">
            Open <I n="ne" s={12} />
          </Link>
        </span>
      </div>
      {!ap ? <Skeleton h={36} n={3} /> : <RoundsTimeline rounds={rounds} now={now} hours={6} />}
      <div className="foot-note">Rounds open and close themselves. No server: Lasna takes a Chainlink print from Base and opens each round on Unichain.</div>
    </section>
  );
}

/* ================================================================== markets */

function MarketsPage() {
  const { markets } = useMarkets();
  const [params, setParams] = useSearchParams();
  const q = (params.get("q") ?? "").toLowerCase();
  const [tab, setTab] = useState<"Open" | "Resolved" | "All">("Open");
  const [src, setSrc] = useState<string>("All");
  const by = (t: string) => (markets ?? []).filter((m) => t === "All" || m.status === t || (t === "Open" && m.status === "Closed"));
  const list = by(tab).filter((m) => (src === "All" || feedName(m) === src) && (!q || qText(m).toLowerCase().includes(q)));
  const sources = ["All", ...Array.from(new Set((markets ?? []).map(feedName)))];

  return (
    <div className="page">
      <div className="toolbar">
        <div className="seg">
          {(["Open", "Resolved", "All"] as const).map((t) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
              {t} <em>{markets ? by(t).length : ""}</em>
            </button>
          ))}
        </div>
        <div className="chips">
          {sources.map((s) => (
            <button key={s} className={`chip-btn ${src === s ? "on" : ""}`} onClick={() => setSrc(s)}>
              {s}
            </button>
          ))}
        </div>
        {q && (
          <button className="chip-btn on" onClick={() => setParams({})}>
            “{q}” <I n="x" s={12} />
          </button>
        )}
        <Link to="/app/create" className="btn primary push">
          <I n="plus" s={16} /> New market
        </Link>
      </div>
      {!markets ? (
        <div className="mgrid">
          <Skeleton h={210} n={6} />
        </div>
      ) : list.length ? (
        <div className="mgrid">
          {list.map((m) => (
            <MarketCard key={m.id} m={m} />
          ))}
        </div>
      ) : (
        <div className="card">
          <Empty icon="search" text="Nothing matches." />
        </div>
      )}
    </div>
  );
}

/* ================================================================== market detail */

function AnswerGauge({ m, price }: { m: Market; price: bigint | null }) {
  if (!isPrice(m)) {
    return (
      <div className="rule-flow">
        <span className="rnode">
          <ChainDot k="base" /> Base Sepolia
        </span>
        <I n="right" s={14} />
        <a className="rnode mono" href={addrUrl("base", m.spec.source)} target="_blank" rel="noreferrer">
          {short(m.spec.source)}
        </a>
        <I n="right" s={14} />
        <span className="rnode mono">0x{m.spec.topic0.toString(16).slice(0, 8)}…</span>
        <I n="right" s={14} />
        <span className="rnode hot">{ruleText(m)}</span>
      </div>
    );
  }
  const thr = Number(m.spec.threshold) / 1e8;
  const p = price !== null ? Number(price) / 1e8 : null;
  const up = m.spec.op === 1 || m.spec.op === 2;
  const lo = Math.min(thr, p ?? thr) * 0.94,
    hi = Math.max(thr, p ?? thr) * 1.06;
  const pos = (x: number) => ((x - lo) / (hi - lo)) * 100;
  const dist = p !== null ? ((thr - p) / p) * 100 : null;
  const hit = p !== null && (up ? p >= thr : p <= thr);
  return (
    <div className="gauge">
      <div className="gauge-nums">
        <div>
          <span>Feed now</span>
          <b className="tnum">{p !== null ? usd(p, 2) : "…"}</b>
        </div>
        <div>
          <span>Resolves YES at</span>
          <b className="hot tnum">
            {OPS[m.spec.op]} {usd(thr)}
          </b>
        </div>
        <div>
          <span>Distance</span>
          <b className="tnum">{dist === null ? "…" : hit ? "crossed" : `${dist > 0 ? "+" : ""}${dist.toFixed(2)}%`}</b>
        </div>
      </div>
      <div className="gauge-track">
        <i className="zone" style={up ? { left: `${pos(thr)}%`, right: 0 } : { left: 0, width: `${pos(thr)}%` }} />
        <i className="thr" style={{ left: `${pos(thr)}%` }}>
          <em>YES zone {up ? "→" : "←"}</em>
        </i>
        {p !== null && (
          <i className="now" style={{ left: `${pos(p)}%` }}>
            <em>now</em>
          </i>
        )}
      </div>
      <div className="gauge-scale mono">
        <span>{usd(lo)}</span>
        <span>{usd(hi)}</span>
      </div>
    </div>
  );
}

function MarketDetail() {
  const { id } = useParams();
  const { account, tusd, connect, refresh } = useWallet();
  const [m, setM] = useState<Market | null>(null);
  const [side, setSide] = useState<0 | 1>(0);
  const [amt, setAmt] = useState("25");
  const [quote, setQuote] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: string; err?: boolean; tx?: string; ok?: boolean } | null>(null);
  const [trail, setTrail] = useState<ResolutionTrail | undefined>();
  const now = useNow();
  const price = useFeedPrice(m && isPrice(m) ? m.spec.source : undefined);
  const auto = useAutopilotIds();
  const resolved = m?.status === "Resolved";

  useEffect(() => {
    let on = true;
    const tick = () => fetchMarket(Number(id)).then((x) => on && setM(x)).catch(() => {});
    tick();
    const t = setInterval(tick, 3000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [id]);
  useEffect(() => {
    if (resolved && m) resolutionTrail(m).then(setTrail).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved, m?.id]);
  useEffect(() => {
    if (!DEP || !m || m.status !== "Open") return;
    const a = Number(amt);
    if (!a) return setQuote(null);
    const t = setTimeout(() => {
      pub.uni
        .readContract({ address: DEP!.unichain.hub, abi: ABI.hub, functionName: "quoteBuy", args: [BigInt(m.id), side, parseUnits(amt, 6)] })
        .then((x) => setQuote(Number(x as bigint) / 1e6))
        .catch(() => setQuote(null));
    }, 250);
    return () => clearTimeout(t);
  }, [amt, side, m?.id, m?.status, m?.yesPrice]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!m)
    return (
      <div className="page">
        <Skeleton h={90} />
        <div className="grid g-8-4">
          <Skeleton h={320} />
          <Skeleton h={320} />
        </div>
      </div>
    );

  async function trade() {
    if (!DEP || !m) return;
    try {
      setBusy("Switching to Unichain…");
      setMsg(null);
      const w = await walletOn(unichainSepolia);
      const me = w.account!.address;
      const amount = parseUnits(amt || "0", 6);
      const bal = (await pub.uni.readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "balanceOf", args: [me] })) as bigint;
      if (bal < amount) {
        setBusy("Getting 1,000 tUSD from the faucet…");
        const h = await w.writeContract({ address: DEP.unichain.tusd, abi: ABI.usd, functionName: "faucet", chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: h });
      }
      const allowance = (await pub.uni.readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "allowance", args: [me, DEP.unichain.hub] })) as bigint;
      if (allowance < amount) {
        setBusy("Approving tUSD…");
        const h = await w.writeContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "approve", args: [DEP.unichain.hub, maxUint256], chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: h });
      }
      setBusy("Placing order…");
      const h = await w.writeContract({ address: DEP.unichain.hub, abi: ABI.hub, functionName: "buy", args: [BigInt(m.id), side, amount, 0n], chain: unichainSepolia, account: me });
      await pub.uni.waitForTransactionReceipt({ hash: h });
      setMsg(m.orderDelay ? { t: `Queued. Fills in ${m.orderDelay} s unless the answer lands first.`, tx: h, ok: true } : { t: "Filled.", tx: h, ok: true });
      refresh();
    } catch (e) {
      setMsg({ t: (e as Error).message.split("\n")[0], err: true });
    } finally {
      setBusy(null);
    }
  }

  const r = m.resolution;
  const sidePrice = side === 0 ? m.yesPrice : 1 - m.yesPrice;
  return (
    <div className="page">
      <Link to="/app/markets" className="back">
        <I n="left" s={14} /> Markets
      </Link>
      <section className="ticker">
        <div className="tk-main">
          <span className="tk-ico">
            <ChainDot k="base" />
          </span>
          <div>
            <h2>{qText(m)}</h2>
            <span className="muted">
              {feedName(m)} · market #{m.id} {auto.has(m.id) && <AutoBadge />}
            </span>
          </div>
        </div>
        <div className="tk-stats">
          <div>
            <span>YES</span>
            <b className="y tnum">{(m.yesPrice * 100).toFixed(1)}¢</b>
          </div>
          <div>
            <span>NO</span>
            <b className="n tnum">{((1 - m.yesPrice) * 100).toFixed(1)}¢</b>
          </div>
          <div>
            <span>Depth</span>
            <b className="tnum">{m.liquidity.toFixed(0)}</b>
          </div>
          <div>
            <span>Order delay</span>
            <b>{m.orderDelay ? `${m.orderDelay} s` : "none"}</b>
          </div>
          <div>
            <span>{m.status === "Open" ? "Closes in" : "Status"}</span>
            <b>{m.status === "Open" ? left(m.deadline, now) : <StatusChip m={m} />}</b>
          </div>
        </div>
      </section>

      <section className="grid g-8-4">
        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h3>The answer</h3>
              <span className="chip ghost">
                <ChainDot k="base" /> watched by Reactive
              </span>
            </div>
            <AnswerGauge m={m} price={price} />
          </div>
          {!resolved && (
<div className="card">
            <div className="card-head">
              <h3>Odds</h3>
              <span className="muted">constant-product pool · 2% fee</span>
            </div>
            <div className="odds-big">
              <div className="ob y" style={{ flexGrow: Math.max(0.08, m.yesPrice) }}>
                <b>{cents(m.yesPrice)}</b>
                <span>YES</span>
              </div>
              <div className="ob n" style={{ flexGrow: Math.max(0.08, 1 - m.yesPrice) }}>
                <b>{cents(1 - m.yesPrice)}</b>
                <span>NO</span>
              </div>
            </div>
          </div>
          )}
          {resolved && r && (
            <div className="card">
              <div className="card-head">
                <h3>How it closed</h3>
                <span className="ap-head-chips">
                  <span className={`chip ${m.outcome === "YES" ? "yes" : "no"}`}>{m.outcome}</span>
                  <Link to={`/app/replay/${m.id}`} className="btn sm">
                    <I n="play" s={14} /> Replay
                  </Link>
                  <Link to={`/app/markets/${m.id}/verify`} className="btn sm">
                    <I n="proof" s={14} /> Verify
                  </Link>
                </span>
              </div>
              <LoopTrail legs={trail?.legs ?? [undefined, undefined]} txs={trail?.txs ?? { origin: r.originTxHash !== "0x" + "0".repeat(64) ? r.originTxHash : undefined }} />
              <div className="foot-note">
                {m.outcome === "YES" ? "The answer on Base matched the rule." : "Deadline passed with no matching answer. Reactive's Cron reported NO."}{" "}
                <Link to="/app/portfolio">
                  Redeem in Portfolio <I n="ne" s={11} />
                </Link>
              </div>
            </div>
          )}
        </div>

        <aside className="card order">
          {m.status !== "Open" ? (
            <Empty
              icon="check"
              text={resolved ? `Closed ${m.outcome}. Trading is over.` : "Deadline passed. Reactive is resolving NO."}
              action={
                resolved ? (
                  <Link to={`/app/markets/${m.id}/verify`} className="btn primary sm">
                    <I n="proof" s={14} /> Verify this close
                  </Link>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="seg big">
                <button className={side === 0 ? "on y" : ""} onClick={() => setSide(0)}>
                  Buy YES <em>{cents(m.yesPrice)}</em>
                </button>
                <button className={side === 1 ? "on n" : ""} onClick={() => setSide(1)}>
                  Buy NO <em>{cents(1 - m.yesPrice)}</em>
                </button>
              </div>
              <label className="amount">
                <span>Amount</span>
                <div>
                  <input value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" />
                  <em>tUSD</em>
                </div>
              </label>
              <div className="quick">
                {["10", "25", "50", "100"].map((x) => (
                  <button key={x} className={amt === x ? "on" : ""} onClick={() => setAmt(x)}>
                    {x}
                  </button>
                ))}
              </div>
              <dl className="sum">
                <dt>Shares</dt>
                <dd className="tnum">{quote !== null ? quote.toFixed(2) : "…"}</dd>
                <dt>Avg price</dt>
                <dd className="tnum">{quote ? `${((Number(amt) / quote) * 100).toFixed(1)}¢` : cents(sidePrice)}</dd>
                <dt>Pays if {side === 0 ? "YES" : "NO"}</dt>
                <dd className="tnum strong">{quote !== null ? `${quote.toFixed(2)} tUSD` : "…"}</dd>
                <dt>Balance</dt>
                <dd className="tnum">{account ? (tusd !== undefined ? `${tusd.toFixed(0)} tUSD` : "…") : "–"}</dd>
              </dl>
              {m.orderDelay > 0 && (
                <div className="delay-note">
                  <svg viewBox="0 0 36 36" width="34" height="34">
                    <circle cx="18" cy="18" r="14" className="dn-track" />
                    <circle cx="18" cy="18" r="14" className="dn-arc" />
                  </svg>
                  <span>
                    Fills in <b>{m.orderDelay} s</b>. If the answer lands first, you're refunded.
                  </span>
                </div>
              )}
              {account ? (
                <button className={`btn block lg ${side === 0 ? "yes" : "no"}`} disabled={!!busy || !Number(amt)} onClick={trade}>
                  {busy ?? `Buy ${side === 0 ? "YES" : "NO"} · ${amt || 0} tUSD`}
                </button>
              ) : (
                <button className="btn primary block lg" onClick={() => connect().catch((e) => setMsg({ t: (e as Error).message, err: true }))}>
                  <I n="wallet" s={16} /> Connect wallet
                </button>
              )}
              <span className="hint">Short on tUSD? The first order claims 1,000 from the faucet.</span>
            </>
          )}
          {msg && (
            <div className={`toast ${msg.err ? "err" : msg.ok ? "ok" : ""}`}>
              <I n={msg.err ? "x" : "check"} s={15} />
              <span>
                {msg.t}{" "}
                {msg.tx && (
                  <a href={txUrl("uni", msg.tx)} target="_blank" rel="noreferrer">
                    View tx
                  </a>
                )}
              </span>
            </div>
          )}
        </aside>
      </section>

      <section className="grid g-8-4">
        <MarketActivity m={m} />
        <div className="stack">
          <LiquidityCard m={m} />
          <EmbedCard id={m.id} />
        </div>
      </section>
    </div>
  );
}

function EmbedCard({ id }: { id: number }) {
  const [copied, setCopied] = useState(false);
  const code = `<iframe src="https://lastcall-pink.vercel.app/embed/${id}" width="380" height="200" style="border:0;border-radius:16px" title="Lastcall market #${id}"></iframe>`;
  return (
    <div className="card">
      <div className="card-head">
        <h3>Embed</h3>
        <a className="link-sm" href={`/embed/${id}`} target="_blank" rel="noreferrer">
          Preview <I n="ne" s={12} />
        </a>
      </div>
      <pre className="embed-code mono">{code}</pre>
      <button
        className="btn sm block"
        onClick={() =>
          navigator.clipboard?.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          })
        }
      >
        <I n={copied ? "check" : "copy"} s={14} /> {copied ? "Copied" : "Copy snippet"}
      </button>
    </div>
  );
}

function MarketActivity({ m }: { m: Market }) {
  const { acts, loading } = useMarketActivity(m.id, m.createdAt, m.status === "Resolved" ? m.resolvedAt : undefined);
  const refunds = acts.filter((a) => a.kind === "Refunded" && a.reason === 1).length;
  const now = useNow(10000);
  return (
    <div className="card">
      <div className="card-head">
        <h3>Activity</h3>
        {refunds > 0 ? <span className="chip hotchip">{refunds} late {refunds === 1 ? "order" : "orders"} refunded</span> : <span className="muted">{acts.length || ""}</span>}
      </div>
      <PriceHistory acts={acts} now={now} createdAt={m.createdAt} end={m.resolvedAt || m.deadline} />
      <ActivityFeed acts={acts} loading={loading} max={12} showMarket={false} empty="No trades yet." />
    </div>
  );
}

/* ================================================================== race lab */

function RaceLab() {
  const { markets } = useMarkets(6000);
  const demo = useMemo(() => markets?.filter((m) => m.status === "Open" && isFeed(m, "demoFeed") && m.spec.field === 1) ?? [], [markets]);
  const [pick, setPick] = useState<number | null>(null);
  const price = useFeedPrice(DEP?.base.demoFeed);
  const [phase, setPhase] = useState(0);
  const [t0, setT0] = useState(0);
  const [legs, setLegs] = useState<[number | undefined, number | undefined]>([undefined, undefined]);
  const [txs, setTxs] = useState<{ origin?: string; reactive?: string; callback?: string }>({});
  const [err, setErr] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const { account, connect } = useWallet();
  const m = demo.find((x) => x.id === pick) ?? demo[0];

  useEffect(() => {
    if (phase === 0 || phase === 3) return;
    const t = setInterval(() => setElapsed(Date.now() - t0), 50);
    return () => clearInterval(t);
  }, [phase, t0]);

  async function fire() {
    if (!m || !DEP || price === null) return;
    setErr(null);
    setLegs([undefined, undefined]);
    setTxs({});
    setElapsed(0);
    try {
      const w = await walletOn(baseSepolia);
      const thr = m.spec.threshold;
      const up = m.spec.op === 1 || m.spec.op === 2;
      let target = up ? (thr * 1001n) / 1000n : (thr * 999n) / 1000n;
      const cap = up ? (price * 129n) / 100n : (price * 71n) / 100n; // feed moves at most 30% per push
      if ((up && target > cap) || (!up && target < cap)) target = cap;
      const startUni = await pub.uni.getBlockNumber();
      const startLasna = await pub.lasna.getBlockNumber();
      const h = await w.writeContract({ address: DEP.base.demoFeed, abi: ABI.feed, functionName: "push", args: [target], chain: baseSepolia, account: w.account! });
      const start = Date.now();
      setT0(start);
      setPhase(1);
      const rc = await pub.base.waitForTransactionReceipt({ hash: h, pollingInterval: 200 });
      const baseTs = Number((await pub.base.getBlock({ blockNumber: rc.blockNumber })).timestamp);
      setTxs({ origin: h });
      if (!(up ? target >= thr : target <= thr)) {
        setErr("One push moves the feed 30% at most. Push again to cross the line.");
        setPhase(0);
        return;
      }
      const until = Date.now() + 90_000;
      let lasnaTs: number | undefined;
      while (Date.now() < until) {
        try {
        if (!lasnaTs) {
          const ls = await pub.lasna.getContractEvents({ address: DEP.lasna.resolver, abi: ABI.resolver, eventName: "ResolveRequested", args: { marketId: BigInt(m.id) }, fromBlock: startLasna });
          if (ls[0]) {
            lasnaTs = Number((await pub.lasna.getBlock({ blockNumber: ls[0].blockNumber! })).timestamp);
            setTxs((t) => ({ ...t, reactive: ls[0].transactionHash! }));
            setLegs([lasnaTs - baseTs, undefined]);
            setPhase(2);
          }
        }
        const us = await pub.uni.getContractEvents({ address: DEP.unichain.hub, abi: ABI.hub, eventName: "MarketResolved", args: { marketId: BigInt(m.id) }, fromBlock: startUni });
        if (us[0]) {
          const uniTs = Number((await pub.uni.getBlock({ blockNumber: us[0].blockNumber! })).timestamp);
          setTxs((t) => ({ ...t, callback: us[0].transactionHash! }));
          setLegs([lasnaTs !== undefined ? lasnaTs - baseTs : undefined, lasnaTs !== undefined ? uniTs - lasnaTs : uniTs - baseTs]);
          setElapsed(Date.now() - start);
          setPhase(3);
          return;
        }
        } catch {
          // public RPCs drop the odd request under load; keep polling
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      setErr("No close seen in 90 s. Check the resolver on Reactscan.");
    } catch (e) {
      setErr((e as Error).message.split("\n")[0]);
      setPhase(0);
    }
  }

  const nodes: { k: "base" | "lasna" | "uni"; t: string }[] = [
    { k: "base", t: "Answer" },
    { k: "lasna", t: "react()" },
    { k: "uni", t: "Closed" },
  ];
  const stateText = ["Ready", "Waiting for Reactive", "Callback on its way", "Market closed"][phase];

  return (
    <div className="page">
      <section className="grid g-8-4">
        <div className={`card arena p${phase}`}>
          <div className="arena-top">
            <span className={`chip ${phase === 3 ? "yes" : phase ? "live" : "ghost"}`}>
              {phase > 0 && phase < 3 && <i />} {stateText}
            </span>
            <span className="muted">wall clock from your Base tx</span>
          </div>
          <div className="clock tnum">
            {(elapsed / 1000).toFixed(1)}
            <small>s</small>
          </div>
          <div className="track3">
            {nodes.map((n, i) => (
              <div key={n.k} className="t3" style={{ ["--c" as string]: CHAINS[n.k].color }}>
                <div className={`t3-node ${phase > i || (i === 0 && phase > 0) ? "on" : ""} ${phase === i && phase > 0 ? "wait" : ""}`}>
                  <span>{CHAINS[n.k].short[0]}</span>
                </div>
                <b>{n.t}</b>
                <em>{CHAINS[n.k].label}</em>
                {i < 2 && (
                  <div className={`beam ${phase > i + 1 || (phase === i + 1 && phase !== 3) ? (phase > i + 1 ? "done" : "run") : ""}`}>
                    <span>{legs[i] === undefined ? "" : legs[i]! <= 0 ? "≤1 s" : `+${legs[i]} s`}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
          <LoopTrail legs={legs} txs={txs} live={phase === 0 ? 0 : phase === 1 ? 1 : phase === 2 ? 2 : 3} />
          {err && (
            <div className="toast err">
              <I n="x" s={15} /> <span>{err}</span>
            </div>
          )}
        </div>

        <aside className="card fire">
          <div className="card-head">
            <h3>Demo ETH/USD on Base</h3>
            <span className="chip live">
              <i /> live
            </span>
          </div>
          <div className="fire-price tnum">{price !== null ? usd(price, 2) : "…"}</div>
          <span className="d-label">Pick a market to close</span>
          <div className="picks">
            {!markets ? (
              <Skeleton h={54} n={3} />
            ) : demo.length ? (
              demo.map((x) => {
                const thr = Number(x.spec.threshold) / 1e8;
                const p = price !== null ? Number(price) / 1e8 : thr;
                const d = ((thr - p) / p) * 100;
                const sel = x.id === m?.id;
                return (
                  <button key={x.id} className={`pick ${sel ? "on" : ""}`} onClick={() => setPick(x.id)}>
                    <span className="pick-r">{sel && <i />}</span>
                    <span className="pick-t">
                      <b>
                        {OPS[x.spec.op]} {usd(thr)}
                      </b>
                      <em>#{x.id}</em>
                    </span>
                    <span className={`pick-d ${Math.abs(d) > 29 ? "far" : ""}`}>
                      {d > 0 ? "+" : ""}
                      {d.toFixed(1)}%
                    </span>
                  </button>
                );
              })
            ) : (
              <Empty
                icon="markets"
                text="No open demo-feed market."
                action={
                  <Link to="/app/create" className="btn sm">
                    Open one
                  </Link>
                }
              />
            )}
          </div>
          {account ? (
            <button className="btn primary block lg" disabled={!m || (phase > 0 && phase < 3)} onClick={fire}>
              <I n="bolt" s={17} /> {phase > 0 && phase < 3 ? "Racing…" : phase === 3 ? "Fire again" : "Push the price across"}
            </button>
          ) : (
            <button className="btn primary block lg" onClick={() => connect().catch(() => {})}>
              <I n="wallet" s={16} /> Connect wallet
            </button>
          )}
          <span className="hint">One Base Sepolia transaction. The feed moves up to 30% per push.</span>
        </aside>
      </section>
    </div>
  );
}

/* ================================================================== create */

function Step({ n, t, children }: { n: number; t: string; children: ReactNode }){
  return (
  <div className="step">
    <span className="step-n">{n}</span>
    <div className="step-b">
      <b>{t}</b>
      {children}
    </div>
  </div>
  );
}

function CreateMarket() {
  const navigate = useNavigate();
  const price = useFeedPrice(DEP?.base.demoFeed);
  const { account, connect } = useWallet();
  const [dir, setDir] = useState<"up" | "down">("up");
  const [thr, setThr] = useState("");
  const [hours, setHours] = useState(24);
  const [delay, setDelay] = useState(5);
  const [liq, setLiq] = useState(200);
  const [source, setSource] = useState<"demo" | "custom">("demo");
  const [custom, setCustom] = useState({ address: "", topic0: "", field: "4", value: "0" });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const p = price !== null ? Number(price) / 1e8 : null;
  useEffect(() => {
    if (p !== null && !thr) setThr(String(Math.round(p * 1.04)));
  }, [p, thr]);

  const thrN = Number(thr) || 0;
  const span = hours >= 24 ? `${Math.round(hours / 24)} day${hours >= 48 ? "s" : ""}` : `${hours} h`;
  const question =
    source === "demo"
      ? `Will the demo ETH/USD feed on Base ${dir === "up" ? "print" : "drop to"} ${usd(thrN)} or ${dir === "up" ? "more" : "less"} in the next ${span}?`
      : `Will ${short(custom.address) || "the contract"} emit a matching event in the next ${span}?`;
  const safe = delay > stats.p99;

  async function submit() {
    if (!DEP) return;
    setErr(null);
    try {
      setBusy("Switching to Unichain…");
      const w = await walletOn(unichainSepolia);
      const me = w.account!.address;
      const amount = parseUnits(String(liq), 6);
      const bal = (await pub.uni.readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "balanceOf", args: [me] })) as bigint;
      if (bal < amount) {
        setBusy("Claiming tUSD…");
        const h = await w.writeContract({ address: DEP.unichain.tusd, abi: ABI.usd, functionName: "faucet", chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: h });
      }
      const allowance = (await pub.uni.readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "allowance", args: [me, DEP.unichain.hub] })) as bigint;
      if (allowance < amount) {
        setBusy("Approving tUSD…");
        const h = await w.writeContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "approve", args: [DEP.unichain.hub, maxUint256], chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: h });
      }
      const spec =
        source === "demo"
          ? { chainId: 84532n, source: DEP.base.demoFeed, topic0: ANSWER_UPDATED, topic1: 0n, field: 1, op: dir === "up" ? 2 : 4, threshold: BigInt(Math.round(thrN * 1e8)) }
          : { chainId: 84532n, source: custom.address as Address, topic0: BigInt(custom.topic0), topic1: 0n, field: Number(custom.field), op: 2, threshold: BigInt(custom.value) };
      const deadline = BigInt(Math.floor(Date.now() / 1000 + hours * 3600));
      setBusy("Opening market…");
      const h = await w.writeContract({ address: DEP.unichain.hub, abi: ABI.hub, functionName: "createMarket", args: [spec, deadline, amount, delay, question], chain: unichainSepolia, account: me, gas: 2_000_000n });
      await pub.uni.waitForTransactionReceipt({ hash: h as Hex });
      navigate("/app/markets");
    } catch (e) {
      setErr((e as Error).message.split("\n")[0]);
    } finally {
      setBusy(null);
    }
  }


  return (
    <div className="page">
      <section className="grid g-7-5">
        <div className="card form">
          <Step n={1} t="What answers it">
            <div className="seg">
              <button className={source === "demo" ? "on" : ""} onClick={() => setSource("demo")}>
                ETH/USD price
              </button>
              <button className={source === "custom" ? "on" : ""} onClick={() => setSource("custom")}>
                Any event on Base
              </button>
            </div>
            {source === "demo" ? (
              <>
                <div className="dirs">
                  <button className={dir === "up" ? "on" : ""} onClick={() => setDir("up")}>
                    <b>≥</b> prints at or above
                  </button>
                  <button className={dir === "down" ? "on" : ""} onClick={() => setDir("down")}>
                    <b>≤</b> drops to or below
                  </button>
                </div>
                <label className="amount">
                  <span>Threshold {p !== null && <em className="muted">· now {usd(p, 2)}</em>}</span>
                  <div>
                    <em>$</em>
                    <input value={thr} onChange={(e) => setThr(e.target.value.replace(/[^0-9.]/g, ""))} />
                  </div>
                </label>
                {p !== null && (
                  <div className="quick">
                    {[-10, -5, 2, 5, 10].map((x) => (
                      <button key={x} onClick={() => {
                        setThr(String(Math.round(p * (1 + x / 100))));
                        setDir(x > 0 ? "up" : "down");
                      }}>
                        {x > 0 ? "+" : ""}
                        {x}%
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="custom">
                <input className="mono" placeholder="Contract on Base Sepolia 0x…" value={custom.address} onChange={(e) => setCustom({ ...custom, address: e.target.value })} />
                <input className="mono" placeholder="Event topic0 0x…" value={custom.topic0} onChange={(e) => setCustom({ ...custom, topic0: e.target.value })} />
                <div className="row2">
                  <select value={custom.field} onChange={(e) => setCustom({ ...custom, field: e.target.value })}>
                    <option value="1">topic1</option>
                    <option value="2">topic2</option>
                    <option value="3">topic3</option>
                    <option value="4">data word 0</option>
                    <option value="5">data word 1</option>
                  </select>
                  <input placeholder="YES when field ≥" value={custom.value} onChange={(e) => setCustom({ ...custom, value: e.target.value.replace(/[^0-9-]/g, "") })} />
                </div>
              </div>
            )}
          </Step>
          <Step n={2} t="When it ends">
            <div className="quick wide">
              {[
                [1, "1 h"],
                [24, "1 day"],
                [72, "3 days"],
                [168, "1 week"],
              ].map(([h, l]) => (
                <button key={l} className={hours === h ? "on" : ""} onClick={() => setHours(h as number)}>
                  {l}
                </button>
              ))}
            </div>
          </Step>
          <Step n={3} t="Order delay">
            <div className="slider">
              <input type="range" min={0} max={20} value={delay} onChange={(e) => setDelay(Number(e.target.value))} style={{ ["--v" as string]: `${(delay / 20) * 100}%` }} />
              <div className="slider-marks">
                <i style={{ left: `${(stats.p99 / 20) * 100}%` }}>
                  <em>slowest close {stats.p99} s</em>
                </i>
              </div>
              <div className="slider-val">
                <b>{delay} s</b>
                <span className={`chip ${delay === 0 ? "no" : safe ? "yes" : "warn"}`}>{delay === 0 ? "no protection" : safe ? "snipes refunded" : "too short"}</span>
              </div>
            </div>
          </Step>
          <Step n={4} t="Seed liquidity">
            <div className="quick wide">
              {[100, 200, 500, 1000].map((x) => (
                <button key={x} className={liq === x ? "on" : ""} onClick={() => setLiq(x)}>
                  {x} tUSD
                </button>
              ))}
            </div>
          </Step>
        </div>

        <aside className="stack">
          <div className="card preview">
            <span className="d-label">Preview</span>
            <div className="mcard static">
              <div className="mcard-top">
                <span className="src">
                  <ChainDot k="base" /> {source === "demo" ? "Demo ETH/USD" : "Custom event"}
                </span>
                <span className="chip live">
                  <i /> Open
                </span>
              </div>
              <h4>{question}</h4>
              <div className="mcard-odds">
                <div>
                  <b className="y">50¢</b>
                  <span>YES</span>
                </div>
                <OddsBar p={0.5} />
                <div className="r">
                  <b className="n">50¢</b>
                  <span>NO</span>
                </div>
              </div>
              <div className="mcard-foot">
                <span>
                  <I n="timer" s={13} /> {delay ? `${delay}s` : "instant"}
                </span>
                <span>
                  <I n="drop" s={13} /> {liq} tUSD
                </span>
                <span>
                  <I n="clock" s={13} /> {span}
                </span>
              </div>
            </div>
            {err && (
              <div className="toast err">
                <I n="x" s={15} /> <span>{err}</span>
              </div>
            )}
            {account ? (
              <button className="btn primary block lg" disabled={!!busy || !deployed || (source === "demo" && !thrN)} onClick={submit}>
                {busy ?? "Open market"}
              </button>
            ) : (
              <button className="btn primary block lg" onClick={() => connect().catch(() => {})}>
                <I n="wallet" s={16} /> Connect wallet
              </button>
            )}
            <span className="hint">The resolver subscribes to the answer within seconds of opening.</span>
          </div>
          <div className="card">
            <h3>What the delay has to beat</h3>
            <DelayNeeded />
          </div>
        </aside>
      </section>
    </div>
  );
}

/* ================================================================== proof */

function Proof() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (a: string) => {
    navigator.clipboard?.writeText(a).then(() => {
      setCopied(a);
      setTimeout(() => setCopied(null), 1200);
    });
  };
  const contracts = DEP
    ? [
        { name: "LastcallResolver", role: "Reactive contract", k: "lasna" as const, a: DEP.lasna.resolver },
        { name: "LastcallHub", role: "Markets + callback", k: "uni" as const, a: DEP.unichain.hub },
        { name: "ConditionalTokens", role: "Gnosis CTF", k: "uni" as const, a: DEP.unichain.ctf },
        { name: "DemoFeed", role: "Chainlink-style feed", k: "base" as const, a: DEP.base.demoFeed },
        ...(DEP.lasna.autopilot ? [{ name: "LastcallAutopilot", role: "Reactive contract, opens rounds", k: "lasna" as const, a: DEP.lasna.autopilot }] : []),
        ...(DEP.unichain.autopilotMaker ? [{ name: "AutopilotMaker", role: "Callback, seeds rounds", k: "uni" as const, a: DEP.unichain.autopilotMaker }] : []),
        ...(DEP.base.chainlinkEthUsd ? [{ name: "Chainlink ETH/USD", role: "Real aggregator", k: "base" as const, a: DEP.base.chainlinkEthUsd }] : []),
      ]
    : [];
  return (
    <div className="page">
      <section className="kpis">
        <div className="kpi hot">
          <div className="kpi-head">
            <span>Live rounds</span>
            <span className="kpi-chip">{stats.failed} failed</span>
          </div>
          <div className="kpi-num">
            {stats.n}
            <small>/{stats.n + stats.failed}</small>
          </div>
          <div className="kpi-cap">Base → Lasna → Unichain, real testnet txs</div>
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Close time</span>
          </div>
          <div className="pct3">
            {(
              [
                ["p50", stats.p50],
                ["p90", stats.p90],
                ["p99", stats.p99],
              ] as const
            ).map(([k, v]) => (
              <div key={k}>
                <b>{v}s</b>
                <span>{k}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Per leg, median</span>
          </div>
          <div className="legs2">
            <span>
              <ChainDot k="lasna" /> Base → Lasna <b>{stats.legs.toReactive <= 0 ? "≤1" : stats.legs.toReactive} s</b>
            </span>
            <span>
              <ChainDot k="uni" /> Lasna → Unichain <b>{stats.legs.toCallback} s</b>
            </span>
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>LP loss to sniper</span>
          </div>
          <div className="vs2">
            <div>
              <b className="neg">{stats.instant.lpLoss.toFixed(0)}</b>
              <span>instant</span>
            </div>
            <div>
              <b className="hotc">{stats.guarded.lpLoss.toFixed(0)}</b>
              <span>Lastcall</span>
            </div>
          </div>
        </div>
      </section>

      <section className="grid g-3">
        <div className="card">
          <h3>Close time distribution</h3>
          <LatencyHistogram />
        </div>
        <div className="card">
          <h3>Same sniper, two markets</h3>
          <SniperCompare />
        </div>
        <div className="card">
          <h3>Delay each design needs</h3>
          <DelayNeeded />
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Every round</h3>
          <a className="link-sm" href="https://github.com/codeswithroh/lastcall/blob/main/JUDGE.md" target="_blank" rel="noreferrer">
            JUDGE.md <I n="ne" s={12} />
          </a>
        </div>
        {runs.length + failed.length === 0 ? (
          <Empty icon="markets" text="No runs yet. Run bun src/bench.ts in bots/." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Market</th>
                  <th>Type</th>
                  <th>
                    <ChainDot k="base" /> Answer
                  </th>
                  <th>
                    <ChainDot k="lasna" /> react()
                  </th>
                  <th>
                    <ChainDot k="uni" /> Closed
                  </th>
                  <th>Loop</th>
                  <th>Sniper</th>
                  <th className="r">LP loss</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {runs.map((r, i) => (
                  <tr key={`${r.marketId}-${i}`}>
                    <td className="muted">{i + 1}</td>
                    <td>
                      <Link to={`/app/markets/${r.marketId}`}>#{r.marketId}</Link>
                    </td>
                    <td>
                      <span className={`chip ${r.delay ? "hotchip" : "ghost"}`}>{r.delay ? `${r.delay}s delay` : "instant"}</span>
                    </td>
                    <td>
                      <TxLink c="base" h={r.txs?.origin} />
                    </td>
                    <td>
                      <TxLink c="lasna" h={r.txs?.reactive} />
                    </td>
                    <td>
                      <TxLink c="uni" h={r.txs?.callback} />
                    </td>
                    <td>
                      <span className="loopbar">
                        <i style={{ width: `${(r.latency!.chainLoopS / 5) * 100}%` }} />
                        <b className="mono">{r.latency!.chainLoopS}s</b>
                      </span>
                    </td>
                    <td>
                      <span className={`chip ${r.snipe?.outcome === "filled" ? "no" : "yes"}`}>{r.snipe?.outcome}</span>
                    </td>
                    <td className={`r mono ${r.snipe?.lpLoss ? "neg" : "muted"}`}>{r.snipe?.lpLoss ? `−${(r.snipe.lpLoss / 1e6).toFixed(2)}` : "0.00"}</td>
                    <td>
                      <Link to={`/app/replay/${r.marketId}`} className="icon-btn" title="Replay this round" aria-label={`Replay market ${r.marketId}`}>
                        <I n="play" s={13} />
                      </Link>
                    </td>
                  </tr>
                ))}
                {failed.map((r, i) => (
                  <tr key={`f${i}`}>
                    <td>{r.round}</td>
                    <td colSpan={9} className="muted">
                      failed: {r.error}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="grid g-4">
        {contracts.map((c) => (
          <div key={c.a} className="card contract" style={{ ["--c" as string]: CHAINS[c.k].color }}>
            <div className="card-head">
              <span className="chip ghost">
                <ChainDot k={c.k} /> {CHAINS[c.k].short}
              </span>
              <button className="icon-btn" onClick={() => copy(c.a)} title="Copy address">
                <I n={copied === c.a ? "check" : "copy"} s={14} />
              </button>
            </div>
            <b>{c.name}</b>
            <span className="muted">{c.role}</span>
            <a className="mono" href={addrUrl(c.k, c.a)} target="_blank" rel="noreferrer">
              {short(c.a)} <I n="ne" s={11} />
            </a>
          </div>
        ))}
      </section>
    </div>
  );
}

function TxLink({ c, h }: { c: "base" | "lasna" | "uni"; h?: string }) {
  if (!h) return <span className="muted">–</span>;
  return (
    <a className="txl mono" href={txUrl(c, h)} target="_blank" rel="noreferrer">
      {h.slice(0, 6)}…{h.slice(-4)}
    </a>
  );
}
