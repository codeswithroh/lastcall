import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { erc20Abi, maxUint256, parseUnits, type Address, type Hex } from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";
import { Logo } from "../components/Logo";
import { DelayNeeded, Empty, LatencyHistogram, RaceTimeline, SniperCompare } from "../components/viz";
import { ABI, CHAINS, DEP, addrUrl, connectWallet, deployed, pub, txUrl, walletOn } from "../lib/chain";
import { ANSWER_UPDATED, describeSpec, fetchMarket, resolutionTrail, useHeads, useMarkets, type Market, type ResolutionTrail } from "../lib/markets";
import { failed, runs, stats } from "../lib/stats";

const feedLabel = (a: Address) =>
  !DEP ? "Feed" : a.toLowerCase() === DEP.base.demoFeed.toLowerCase() ? "Demo ETH/USD" : a.toLowerCase() === (DEP.base as { benchFeed?: string }).benchFeed?.toLowerCase() ? "Benchmark ETH/USD" : "Chainlink ETH/USD";

function useCountdown(to: number) {
  const [n, setN] = useState(Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setN(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor(to - n));
  if (s === 0) return "closed";
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

function StatusChip({ m }: { m: Market }) {
  if (m.status === "Resolved") return <span className={`chip ${m.outcome === "YES" ? "yes" : "no"}`}>Resolved {m.outcome}</span>;
  if (m.status === "Closed") return <span className="chip">Awaiting NO</span>;
  return (
    <span className="chip open">
      <span className="dot live" /> Open
    </span>
  );
}

// ------------------------------------------------------------------ shell

export default function Dashboard() {
  const heads = useHeads();
  const [account, setAccount] = useState<Address | null>(null);
  const nav = [
    { to: "/app", label: "Overview", end: true, icon: "▦" },
    { to: "/app/markets", label: "Markets", icon: "◧" },
    { to: "/app/race", label: "Race lab", icon: "⚡" },
    { to: "/app/create", label: "New market", icon: "+" },
    { to: "/app/proof", label: "Proof", icon: "✓" },
  ];
  return (
    <div className="shell">
      <aside className="side">
        <Logo />
        <nav>
          {nav.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive ? "active" : "")}>
              <span className="ico">{n.icon}</span>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="side-foot muted">Testnet only. Test tokens have no value.</div>
      </aside>
      <div className="main">
        <header className="top">
          <div className="heads">
            {(["base", "lasna", "uni"] as const).map((k) => (
              <span key={k} className="chip" title={CHAINS[k].label}>
                <span className="dot live" style={{ color: CHAINS[k].color }} />
                {CHAINS[k].short} <span className="mono muted">#{heads[k]?.toString() ?? "…"}</span>
              </span>
            ))}
          </div>
          <button className="btn" onClick={async () => setAccount(await connectWallet().catch(() => null))}>
            {account ? <span className="mono">{account.slice(0, 6)}…{account.slice(-4)}</span> : "Connect wallet"}
          </button>
        </header>
        {!deployed && (
          <div className="notice" style={{ margin: "0 24px 16px" }}>
            Contracts are not deployed yet. The dashboard reads live chain data once <span className="mono">deployments/testnet.json</span> exists.
          </div>
        )}
        <div className="content">
          <Routes>
            <Route index element={<Overview />} />
            <Route path="markets" element={<MarketsPage />} />
            <Route path="markets/:id" element={<MarketDetail />} />
            <Route path="race" element={<RaceLab />} />
            <Route path="create" element={<CreateMarket />} />
            <Route path="proof" element={<Proof />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ overview

function Overview() {
  const { markets, error } = useMarkets();
  const open = markets?.filter((m) => m.status === "Open") ?? [];
  const resolved = markets?.filter((m) => m.status === "Resolved") ?? [];
  const last = runs[runs.length - 1];
  return (
    <>
      <div className="page-head">
        <h1>Overview</h1>
        <Link to="/app/race" className="btn primary">
          ⚡ Fire an answer
        </Link>
      </div>
      {error && <div className="notice err">RPC error: {error}</div>}
      <div className="stats4">
        <div className="card stat accent">
          <div className="big">{Number.isFinite(stats.p50) ? `${stats.p50} s` : "–"}</div>
          <div className="label">answer → market closed (median)</div>
        </div>
        <div className="card stat">
          <div className="big">{markets ? open.length : "…"}</div>
          <div className="label">open markets</div>
        </div>
        <div className="card stat">
          <div className="big">{markets ? resolved.length : "…"}</div>
          <div className="label">resolved by Reactive</div>
        </div>
        <div className="card stat green">
          <div className="big">{stats.guarded.rounds ? `${stats.guarded.refunded}/${stats.guarded.rounds}` : "–"}</div>
          <div className="label">late snipes refunded</div>
        </div>
      </div>

      <div className="grid-main">
        <div className="col">
          <div className="card">
            <h3>Open markets</h3>
            {!markets ? <div className="skeleton" /> : open.length ? <MarketList ms={open.slice(0, 5)} /> : <Empty text="No open markets. Create one." />}
          </div>
          <div className="card">
            <h3>Same sniper, two markets</h3>
            <SniperCompare />
          </div>
        </div>
        <div className="col rail">
          <div className="card">
            <h3>Latest loop</h3>
            <RaceTimeline
              legs={[last?.latency?.chainOriginToReactiveS, last?.latency?.chainReactiveToCallbackS]}
              txs={last?.txs}
            />
          </div>
          <div className="card">
            <h3>Full-loop latency · n={stats.n}</h3>
            <LatencyHistogram />
          </div>
          <div className="card">
            <h3>Recently resolved</h3>
            {resolved.length ? (
              <ul className="feed">
                {resolved.slice(0, 6).map((m) => (
                  <li key={m.id}>
                    <span className={`chip ${m.outcome === "YES" ? "yes" : "no"}`}>{m.outcome}</span>
                    <Link to={`/app/markets/${m.id}`}>{m.question}</Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty text="Nothing resolved yet." />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function MarketList({ ms }: { ms: Market[] }) {
  return (
    <div className="mlist">
      {ms.map((m) => (
        <MarketRow key={m.id} m={m} />
      ))}
    </div>
  );
}

function MarketRow({ m }: { m: Market }) {
  const cd = useCountdown(m.deadline);
  return (
    <Link to={`/app/markets/${m.id}`} className="mrow">
      <div className="mrow-q">
        <div className="mrow-title">{m.question}</div>
        <div className="mrow-meta muted">
          {describeSpec(m, feedLabel)} · {m.orderDelay ? `${m.orderDelay}s order delay` : "instant fills"} · {cd}
        </div>
      </div>
      <div className="mrow-price">
        <div className="bar">
          <span style={{ width: `${m.yesPrice * 100}%` }} />
        </div>
        <div className="mrow-pct">
          <span style={{ color: "var(--yes)" }}>YES {(m.yesPrice * 100).toFixed(0)}¢</span>
          <span style={{ color: "var(--no)" }}>NO {((1 - m.yesPrice) * 100).toFixed(0)}¢</span>
        </div>
      </div>
      <StatusChip m={m} />
    </Link>
  );
}

function MarketsPage() {
  const { markets } = useMarkets();
  const [tab, setTab] = useState<"Open" | "Resolved" | "All">("Open");
  const list = markets?.filter((m) => tab === "All" || m.status === tab || (tab === "Open" && m.status === "Closed")) ?? [];
  return (
    <>
      <div className="page-head">
        <h1>Markets</h1>
        <div className="tabs">
          {(["Open", "Resolved", "All"] as const).map((t) => (
            <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        <Link to="/app/create" className="btn primary">
          + New market
        </Link>
      </div>
      <div className="card">{!markets ? <div className="skeleton" /> : list.length ? <MarketList ms={list} /> : <Empty text="No markets here." />}</div>
    </>
  );
}

// ------------------------------------------------------------------ market detail + trading

function MarketDetail() {
  const { id } = useParams();
  const [m, setM] = useState<Market | null>(null);
  const [amt, setAmt] = useState("25");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: string; err?: boolean; tx?: string } | null>(null);
  const cd = useCountdown(m?.deadline ?? 0);
  const [trail, setTrail] = useState<ResolutionTrail | undefined>();
  const resolved = m?.status === "Resolved";
  useEffect(() => {
    if (resolved && m) resolutionTrail(m).then(setTrail).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved, m?.id]);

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

  if (!m) return <div className="skeleton" style={{ height: 300 }} />;

  async function trade(outcome: 0 | 1) {
    if (!DEP) return;
    try {
      setBusy(outcome ? "NO" : "YES");
      setMsg(null);
      const w = await walletOn(unichainSepolia);
      const me = w.account!.address;
      const amount = parseUnits(amt || "0", 6);
      const bal = (await pub.uni.readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "balanceOf", args: [me] })) as bigint;
      if (bal < amount) {
        setMsg({ t: "Getting 1,000 test USD from the faucet…" });
        const h = await w.writeContract({ address: DEP.unichain.tusd, abi: ABI.usd, functionName: "faucet", chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: h });
      }
      const allowance = (await pub.uni.readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "allowance", args: [me, DEP.unichain.hub] })) as bigint;
      if (allowance < amount) {
        const h = await w.writeContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "approve", args: [DEP.unichain.hub, maxUint256], chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: h });
      }
      const h = await w.writeContract({ address: DEP.unichain.hub, abi: ABI.hub, functionName: "buy", args: [BigInt(m!.id), outcome, amount, 0n], chain: unichainSepolia, account: me });
      await pub.uni.waitForTransactionReceipt({ hash: h });
      if (m!.orderDelay) {
        setMsg({ t: `Order queued. It fills in ${m!.orderDelay} s unless the answer lands first.`, tx: h });
      } else setMsg({ t: "Filled.", tx: h });
    } catch (e) {
      setMsg({ t: (e as Error).message.split("\n")[0], err: true });
    } finally {
      setBusy(null);
    }
  }

  const r = m.resolution;
  return (
    <>
      <div className="page-head">
        <Link to="/app/markets" className="muted">
          ← Markets
        </Link>
      </div>
      <div className="grid-main">
        <div className="col">
          <div className="card">
            <div className="row-between">
              <StatusChip m={m} />
              <span className="muted mono">#{m.id}</span>
            </div>
            <h2 className="q">{m.question}</h2>
            <div className="price-big">
              <div>
                <div className="big" style={{ color: "var(--yes)" }}>
                  {(m.yesPrice * 100).toFixed(1)}¢
                </div>
                <div className="label">YES</div>
              </div>
              <div>
                <div className="big" style={{ color: "var(--no)" }}>
                  {((1 - m.yesPrice) * 100).toFixed(1)}¢
                </div>
                <div className="label">NO</div>
              </div>
              <div>
                <div className="big">{m.liquidity.toFixed(0)}</div>
                <div className="label">tUSD depth</div>
              </div>
              <div>
                <div className="big">{m.status === "Open" ? cd : "–"}</div>
                <div className="label">until deadline</div>
              </div>
            </div>
            <div className="bar" style={{ height: 14 }}>
              <span style={{ width: `${m.yesPrice * 100}%` }} />
            </div>
          </div>

          {m.status === "Resolved" && r ? (
            <div className="card">
              <h3>How it resolved</h3>
              <RaceTimeline legs={trail?.legs ?? [undefined, undefined]} txs={trail?.txs ?? { origin: r.originTxHash !== "0x" + "0".repeat(64) ? r.originTxHash : undefined }} />
              <p className="ink2">
                {m.outcome === "YES"
                  ? "The answering event on Base matched the rule. Reactive closed the market and reported YES to the CTF."
                  : "The deadline passed with no matching event. Reactive's Cron reported NO."}{" "}
                Redeem winnings on the CTF ({" "}
                <a href={addrUrl("uni", DEP?.unichain.ctf)} target="_blank" rel="noreferrer">
                  contract
                </a>
                ).
              </p>
            </div>
          ) : null}
        </div>
        <div className="col rail">
          <div className="card">
            <h3>Trade</h3>
            {m.status !== "Open" ? (
              <Empty text="Trading is closed." />
            ) : (
              <>
                <label className="field">
                  Amount (tUSD)
                  <input value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" />
                </label>
                <div className="row2">
                  <button className="btn yes" disabled={!!busy} onClick={() => trade(0)}>
                    {busy === "YES" ? "…" : "Buy YES"}
                  </button>
                  <button className="btn no" disabled={!!busy} onClick={() => trade(1)}>
                    {busy === "NO" ? "…" : "Buy NO"}
                  </button>
                </div>
                <p className="label">
                  {m.orderDelay
                    ? `Orders wait ${m.orderDelay} s, then fill at the pool price. If the answer arrives first you get a refund.`
                    : "Instant fills. This market has no protection against late trades."}
                </p>
              </>
            )}
            {msg && (
              <div className={`notice ${msg.err ? "err" : ""}`}>
                {msg.t}{" "}
                {msg.tx && (
                  <a href={txUrl("uni", msg.tx)} target="_blank" rel="noreferrer">
                    view tx
                  </a>
                )}
              </div>
            )}
          </div>
          <div className="card">
            <h3>Answer rule</h3>
            <dl className="kv">
              <dt>Chain</dt>
              <dd>{m.spec.chainId === 84532 ? "Base Sepolia" : m.spec.chainId}</dd>
              <dt>Contract</dt>
              <dd>
                <a className="mono" href={addrUrl("base", m.spec.source)} target="_blank" rel="noreferrer">
                  {m.spec.source.slice(0, 8)}…{m.spec.source.slice(-4)}
                </a>
              </dd>
              <dt>Event</dt>
              <dd className="mono">{m.spec.topic0 === ANSWER_UPDATED ? "AnswerUpdated" : `0x${m.spec.topic0.toString(16).slice(0, 8)}…`}</dd>
              <dt>Rule</dt>
              <dd>{describeSpec(m, feedLabel)}</dd>
              <dt>Order delay</dt>
              <dd>{m.orderDelay} s</dd>
            </dl>
          </div>
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ race lab: fire the answer, time the loop

function RaceLab() {
  const { markets } = useMarkets(6000);
  const demo = useMemo(
    () => markets?.filter((m) => m.status === "Open" && DEP && m.spec.source.toLowerCase() === DEP.base.demoFeed.toLowerCase() && m.spec.field === 1) ?? [],
    [markets],
  );
  const [pick, setPick] = useState<number | null>(null);
  const [price, setPrice] = useState<bigint | null>(null);
  const [phase, setPhase] = useState(0);
  const [t0, setT0] = useState(0);
  const [legs, setLegs] = useState<[number | undefined, number | undefined]>([undefined, undefined]);
  const [txs, setTxs] = useState<{ origin?: string; reactive?: string; callback?: string }>({});
  const [err, setErr] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const m = demo.find((x) => x.id === pick) ?? demo[0];

  useEffect(() => {
    if (!DEP) return;
    const tick = () =>
      pub.base.readContract({ address: DEP!.base.demoFeed, abi: ABI.feed, functionName: "latestAnswer" }).then((p) => setPrice(p as bigint)).catch(() => {});
    tick();
    const t = setInterval(tick, 3000);
    return () => clearInterval(t);
  }, []);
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
    try {
      const w = await walletOn(baseSepolia);
      const thr = m.spec.threshold;
      const up = m.spec.op === 1 || m.spec.op === 2;
      let target = up ? (thr * 1001n) / 1000n : (thr * 999n) / 1000n;
      // Feed moves at most 30% per push.
      const cap = up ? (price * 129n) / 100n : (price * 71n) / 100n;
      if ((up && target > cap) || (!up && target < cap)) target = cap;
      const startUni = await pub.uni.getBlockNumber();
      const startLasna = await pub.lasna.getBlockNumber();
      const h = await w.writeContract({ address: DEP.base.demoFeed, abi: ABI.feed, functionName: "push", args: [target], chain: baseSepolia, account: w.account! });
      setT0(Date.now());
      setPhase(1);
      const rc = await pub.base.waitForTransactionReceipt({ hash: h, pollingInterval: 200 });
      const baseTs = Number((await pub.base.getBlock({ blockNumber: rc.blockNumber })).timestamp);
      setTxs({ origin: h });
      setPhase(1);
      const crossed = up ? target >= thr : target <= thr;
      if (!crossed) {
        setErr("Moved the feed as far as one push allows. Push again to cross the threshold.");
        setPhase(0);
        return;
      }
      // Poll Lasna and Unichain for the two legs.
      const until = Date.now() + 90_000;
      let lasnaTs: number | undefined;
      while (Date.now() < until) {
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
          setElapsed(Date.now() - t0);
          setPhase(3);
          return;
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      setErr("No resolution seen in 90 s. Check the Reactive contract on Reactscan.");
    } catch (e) {
      setErr((e as Error).message.split("\n")[0]);
      setPhase(0);
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>Race lab</h1>
      </div>
      <p className="ink2 narrow">
        Move the demo ETH/USD feed on Base across a market's threshold and watch Reactive close the market on Unichain. You need a
        little Base Sepolia ETH for one transaction.
      </p>
      <div className="grid-main">
        <div className="col">
          <div className="card">
            <h3>The loop</h3>
            <RaceTimeline legs={legs} txs={txs} live={phase} />
            <div className="timer">
              <span className="big mono">{(elapsed / 1000).toFixed(1)} s</span>
              <span className="label">{phase === 3 ? "wall clock, from your Base tx to the market closing" : phase ? "waiting for Reactive…" : "ready"}</span>
            </div>
            {err && <div className="notice err">{err}</div>}
          </div>
        </div>
        <div className="col rail">
          <div className="card">
            <h3>Fire an answer</h3>
            <div className="big mono">{price !== null ? `$${(Number(price) / 1e8).toLocaleString()}` : "…"}</div>
            <div className="label">demo ETH/USD on Base now</div>
            <label className="field" style={{ marginTop: 14 }}>
              Market
              <select value={m?.id ?? ""} onChange={(e) => setPick(Number(e.target.value))}>
                {demo.map((x) => (
                  <option key={x.id} value={x.id}>
                    #{x.id} · {describeSpec(x, feedLabel)}
                  </option>
                ))}
              </select>
            </label>
            <button className="btn primary lg" style={{ marginTop: 14, width: "100%", justifyContent: "center" }} disabled={!m || (phase > 0 && phase < 3)} onClick={fire}>
              ⚡ Push the price across
            </button>
            {!demo.length && <p className="label">No open demo-feed market. Create one first.</p>}
          </div>
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ create market

function CreateMarket() {
  const navigate = useNavigate();
  const [dir, setDir] = useState<"up" | "down">("up");
  const [thr, setThr] = useState("4000");
  const [hours, setHours] = useState("24");
  const [delay, setDelay] = useState("5");
  const [liq, setLiq] = useState("200");
  const [source, setSource] = useState<"demo" | "custom">("demo");
  const [custom, setCustom] = useState({ address: "", topic0: "", field: "4", value: "0" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const question =
    source === "demo"
      ? `Will the demo ETH/USD feed on Base print ${dir === "up" ? "$" + Number(thr).toLocaleString() + " or more" : "$" + Number(thr).toLocaleString() + " or less"} in the next ${hours} h?`
      : `Will ${custom.address.slice(0, 8)}… emit a matching event in the next ${hours} h?`;

  async function submit() {
    if (!DEP) return;
    setBusy(true);
    setErr(null);
    try {
      const w = await walletOn(unichainSepolia);
      const me = w.account!.address;
      const amount = parseUnits(liq, 6);
      const bal = (await pub.uni.readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "balanceOf", args: [me] })) as bigint;
      if (bal < amount) {
        const h = await w.writeContract({ address: DEP.unichain.tusd, abi: ABI.usd, functionName: "faucet", chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: h });
      }
      const allowance = (await pub.uni.readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "allowance", args: [me, DEP.unichain.hub] })) as bigint;
      if (allowance < amount) {
        const h = await w.writeContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "approve", args: [DEP.unichain.hub, maxUint256], chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: h });
      }
      const spec =
        source === "demo"
          ? { chainId: 84532n, source: DEP.base.demoFeed, topic0: ANSWER_UPDATED, topic1: 0n, field: 1, op: dir === "up" ? 2 : 4, threshold: BigInt(Math.round(Number(thr) * 1e8)) }
          : { chainId: 84532n, source: custom.address as Address, topic0: BigInt(custom.topic0), topic1: 0n, field: Number(custom.field), op: 2, threshold: BigInt(custom.value) };
      const deadline = BigInt(Math.floor(Date.now() / 1000 + Number(hours) * 3600));
      const h = await w.writeContract({ address: DEP.unichain.hub, abi: ABI.hub, functionName: "createMarket", args: [spec, deadline, amount, Number(delay), question], chain: unichainSepolia, account: me, gas: 2_000_000n });
      await pub.uni.waitForTransactionReceipt({ hash: h as Hex });
      navigate("/app/markets");
    } catch (e) {
      setErr((e as Error).message.split("\n")[0]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>New market</h1>
      </div>
      <div className="grid-main">
        <div className="col">
          <div className="card form">
            <div className="tabs">
              <button className={source === "demo" ? "active" : ""} onClick={() => setSource("demo")}>
                ETH/USD price
              </button>
              <button className={source === "custom" ? "active" : ""} onClick={() => setSource("custom")}>
                Any event on Base
              </button>
            </div>
            {source === "demo" ? (
              <div className="row2">
                <label className="field">
                  Resolves YES if the price prints
                  <select value={dir} onChange={(e) => setDir(e.target.value as "up" | "down")}>
                    <option value="up">at or above</option>
                    <option value="down">at or below</option>
                  </select>
                </label>
                <label className="field">
                  Threshold (USD)
                  <input value={thr} onChange={(e) => setThr(e.target.value.replace(/[^0-9.]/g, ""))} />
                </label>
              </div>
            ) : (
              <>
                <label className="field">
                  Contract on Base Sepolia
                  <input className="mono" placeholder="0x…" value={custom.address} onChange={(e) => setCustom({ ...custom, address: e.target.value })} />
                </label>
                <label className="field">
                  Event signature hash (topic0)
                  <input className="mono" placeholder="0x…" value={custom.topic0} onChange={(e) => setCustom({ ...custom, topic0: e.target.value })} />
                </label>
                <div className="row2">
                  <label className="field">
                    Field
                    <select value={custom.field} onChange={(e) => setCustom({ ...custom, field: e.target.value })}>
                      <option value="1">topic1</option>
                      <option value="2">topic2</option>
                      <option value="3">topic3</option>
                      <option value="4">data word 0</option>
                      <option value="5">data word 1</option>
                    </select>
                  </label>
                  <label className="field">
                    YES when field ≥
                    <input value={custom.value} onChange={(e) => setCustom({ ...custom, value: e.target.value.replace(/[^0-9-]/g, "") })} />
                  </label>
                </div>
              </>
            )}
            <div className="row3">
              <label className="field">
                Deadline (hours)
                <input value={hours} onChange={(e) => setHours(e.target.value.replace(/[^0-9.]/g, ""))} />
              </label>
              <label className="field">
                Order delay (s)
                <input value={delay} onChange={(e) => setDelay(e.target.value.replace(/[^0-9]/g, ""))} />
              </label>
              <label className="field">
                Liquidity (tUSD)
                <input value={liq} onChange={(e) => setLiq(e.target.value.replace(/[^0-9.]/g, ""))} />
              </label>
            </div>
            <div className="notice">{question}</div>
            {err && <div className="notice err">{err}</div>}
            <button className="btn primary lg" disabled={busy || !deployed} onClick={submit}>
              {busy ? "Opening…" : "Open market"}
            </button>
          </div>
        </div>
        <div className="col rail">
          <div className="card">
            <h3>Picking the order delay</h3>
            <DelayNeeded />
            <p className="label">
              Set it above the slowest loop you've measured. Every trade placed after the answer then gets refunded. 0 means instant fills
              with no protection.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ proof

function Proof() {
  return (
    <>
      <div className="page-head">
        <h1>Proof</h1>
      </div>
      <div className="stats4">
        <div className="card stat accent">
          <div className="big">{stats.n}</div>
          <div className="label">live loops measured{stats.failed ? ` · ${stats.failed} failed (listed)` : ""}</div>
        </div>
        <div className="card stat">
          <div className="big">{Number.isFinite(stats.p50) ? `${stats.p50}/${stats.p90}/${stats.p99} s` : "–"}</div>
          <div className="label">p50 / p90 / p99, block timestamps</div>
        </div>
        <div className="card stat">
          <div className="big">{Number.isFinite(stats.legs.toReactive) ? `${stats.legs.toReactive} + ${stats.legs.toCallback} s` : "–"}</div>
          <div className="label">Base → Lasna + Lasna → Unichain (median)</div>
        </div>
        <div className="card stat green">
          <div className="big">{stats.instant.rounds ? `$${stats.instant.lpLoss.toFixed(0)} vs $${stats.guarded.lpLoss.toFixed(0)}` : "–"}</div>
          <div className="label">LP loss to the sniper: instant vs Lastcall</div>
        </div>
      </div>
      <div className="card">
        <h3>Every run</h3>
        {runs.length + failed.length === 0 ? (
          <Empty text="No runs yet. Run `bun run bench` in bots/." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Market</th>
                  <th>Delay</th>
                  <th>Answer (Base)</th>
                  <th>react() (Lasna)</th>
                  <th>Closed (Unichain)</th>
                  <th>Loop</th>
                  <th>Sniper</th>
                  <th>LP loss</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r, i) => (
                  <tr key={`${r.marketId}-${i}`}>
                    <td>{i + 1}</td>
                    <td>
                      <Link to={`/app/markets/${r.marketId}`}>#{r.marketId}</Link>
                    </td>
                    <td>{r.delay ? `${r.delay} s` : "none"}</td>
                    <td>
                      <TxLink c="base" h={r.txs?.origin} />
                    </td>
                    <td>
                      <TxLink c="lasna" h={r.txs?.reactive} />
                    </td>
                    <td>
                      <TxLink c="uni" h={r.txs?.callback} />
                    </td>
                    <td className="mono">{r.latency!.chainLoopS} s</td>
                    <td>
                      <span className={`chip ${r.snipe?.outcome === "filled" ? "no" : "yes"}`}>{r.snipe?.outcome}</span>
                    </td>
                    <td className="mono">{((r.snipe?.lpLoss ?? 0) / 1e6).toFixed(2)}</td>
                  </tr>
                ))}
                {failed.map((r, i) => (
                  <tr key={`f${i}`}>
                    <td>{r.round}</td>
                    <td colSpan={8} className="muted">
                      failed: {r.error}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="card">
        <h3>Contracts</h3>
        {DEP ? (
          <dl className="kv">
            <dt>LastcallResolver (Lasna)</dt>
            <dd>
              <a className="mono" href={addrUrl("lasna", DEP.lasna.resolver)} target="_blank" rel="noreferrer">
                {DEP.lasna.resolver}
              </a>
            </dd>
            <dt>LastcallHub (Unichain)</dt>
            <dd>
              <a className="mono" href={addrUrl("uni", DEP.unichain.hub)} target="_blank" rel="noreferrer">
                {DEP.unichain.hub}
              </a>
            </dd>
            <dt>ConditionalTokens (Unichain)</dt>
            <dd>
              <a className="mono" href={addrUrl("uni", DEP.unichain.ctf)} target="_blank" rel="noreferrer">
                {DEP.unichain.ctf}
              </a>
            </dd>
            <dt>DemoFeed (Base)</dt>
            <dd>
              <a className="mono" href={addrUrl("base", DEP.base.demoFeed)} target="_blank" rel="noreferrer">
                {DEP.base.demoFeed}
              </a>
            </dd>
          </dl>
        ) : (
          <Empty text="Not deployed yet." />
        )}
      </div>
    </>
  );
}

function TxLink({ c, h }: { c: "base" | "lasna" | "uni"; h?: string }) {
  if (!h) return <span className="muted">–</span>;
  return (
    <a className="mono" href={txUrl(c, h)} target="_blank" rel="noreferrer">
      {h.slice(0, 6)}…{h.slice(-4)}
    </a>
  );
}
