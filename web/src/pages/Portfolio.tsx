import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { isAddress, parseUnits, zeroHash, type Address, type Hex } from "viem";
import { unichainSepolia } from "viem/chains";
import { Empty, I, Ring, Skeleton } from "../components/viz";
import { ABI, DEP, pub, txUrl, walletOn } from "../lib/chain";
import { marketTitle, useMarkets, type Market } from "../lib/markets";
import { short, useNow, useWallet } from "../lib/wallet";

type Position = { m: Market; yes: bigint; no: bigint };
type Order = { id: number; marketId: number; outcome: number; isBuy: boolean; amount: bigint; executableAt: number };
type Lp = { m: Market; shares: bigint };
type Book = { positions: Position[]; orders: Order[]; approved: boolean; lps: Lp[] };

const ORDER_SCAN = 300; // most recent orders checked for this wallet
const t6 = (x: bigint) => Number(x) / 1e6;

/** Value of fraction `f` of a pool: its YES and NO tokens at the pool price (1 or 0 once
 * resolved) plus its share of collected fees. */
function lpWorth(m: Market, f: number) {
  const p = m.status === "Resolved" ? (m.outcome === "YES" ? 1 : 0) : m.yesPrice;
  return (t6(m.pool.yes) * p + t6(m.pool.no) * (1 - p) + t6(m.pool.feePool)) * f;
}
const fmt = (x: number, d = 2) => x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });

async function loadBook(owner: Address, markets: Market[]): Promise<Book> {
  const hub = DEP!.unichain.hub,
    ctf = DEP!.unichain.ctf;
  const ids = markets.flatMap((m) => [m.yesId, m.noId]);
  const [bals, count, approved] = await Promise.all([
    pub.uni.readContract({ address: ctf, abi: ABI.ctf, functionName: "balanceOfBatch", args: [ids.map(() => owner), ids] }) as Promise<readonly bigint[]>,
    pub.uni.readContract({ address: hub, abi: ABI.hub, functionName: "orderCount" }) as Promise<bigint>,
    pub.uni.readContract({ address: ctf, abi: ABI.ctf, functionName: "isApprovedForAll", args: [owner, hub] }) as Promise<boolean>,
  ]);
  const positions = markets.map((m, i) => ({ m, yes: bals[2 * i], no: bals[2 * i + 1] })).filter((p) => p.yes > 0n || p.no > 0n);
  const n = Number(count);
  const oids = Array.from({ length: Math.min(n, ORDER_SCAN) }, (_, i) => n - i);
  const raw = await Promise.all(
    oids.map((id) =>
      (pub.uni.readContract({ address: hub, abi: ABI.hub, functionName: "getOrder", args: [BigInt(id)] }) as Promise<{ trader: Address; marketId: bigint; committedAt: bigint; outcome: number; isBuy: boolean; state: number; amount: bigint }>)
        .then((o) => ({ id, o }))
        .catch(() => null),
    ),
  );
  const delay = new Map(markets.map((m) => [m.id, m.orderDelay]));
  const orders = raw
    .filter((r): r is NonNullable<typeof r> => !!r && r.o.state === 1 && r.o.trader.toLowerCase() === owner.toLowerCase())
    .map(({ id, o }) => ({ id, marketId: Number(o.marketId), outcome: o.outcome, isBuy: o.isBuy, amount: o.amount, executableAt: Number(o.committedAt) + (delay.get(Number(o.marketId)) ?? 0) }));
  const lpRaw = await Promise.all(
    markets.map((m) => (pub.uni.readContract({ address: hub, abi: ABI.hub, functionName: "lpShares", args: [BigInt(m.id), owner] }) as Promise<bigint>).catch(() => 0n)),
  );
  const rank = { Open: 0, Closed: 1, Resolved: 2 } as const;
  const lps = markets
    .map((m, i) => ({ m, shares: lpRaw[i] }))
    .filter((l) => l.shares > 0n)
    .sort((a, b) => rank[a.m.status] - rank[b.m.status] || b.m.id - a.m.id);
  return { positions, orders, approved, lps };
}

export default function PortfolioPage() {
  const { account, connect, refresh } = useWallet();
  const [sp, setSp] = useSearchParams();
  const viewParam = sp.get("address");
  const owner = (viewParam && isAddress(viewParam) ? viewParam : account) as Address | null;
  const readOnly = !!owner && owner.toLowerCase() !== account?.toLowerCase();
  const { markets } = useMarkets();
  const [book, setBook] = useState<Book | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [n, setN] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: string; err?: boolean; tx?: Hex } | null>(null);
  const [look, setLook] = useState("");
  const [all, setAll] = useState(false);
  const [allLp, setAllLp] = useState(false);
  const now = useNow();
  const marketKey = markets?.map((m) => `${m.id}${m.status}`).join(",");

  useEffect(() => {
    if (!DEP || !owner || !markets) return;
    let on = true;
    loadBook(owner, markets)
      .then((b) => on && (setBook(b), setErr(null)))
      .catch((e) => on && setErr((e as Error).message.split("\n")[0]));
    const t = setInterval(() => loadBook(owner, markets).then((b) => on && setBook(b)).catch(() => {}), 15000);
    return () => {
      on = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, marketKey, n]);
  useEffect(() => setBook(null), [owner]);

  const sum = useMemo(() => {
    if (!book) return null;
    let open = 0,
      redeem = 0,
      lost = 0;
    for (const p of book.positions) {
      if (p.m.status === "Resolved") {
        const win = p.m.outcome === "YES" ? p.yes : p.no;
        redeem += t6(win);
        if (win === 0n) lost++;
      } else open += t6(p.yes) * p.m.yesPrice + t6(p.no) * (1 - p.m.yesPrice);
    }
    const queued = book.orders.filter((o) => o.isBuy).reduce((a, o) => a + t6(o.amount), 0);
    const lp = book.lps.reduce((a, l) => a + lpWorth(l.m, l.m.pool.lpSupply ? Number(l.shares) / Number(l.m.pool.lpSupply) : 0), 0);
    return { open, redeem, lost, queued, lp };
  }, [book]);

  async function send(label: string, fn: (w: Awaited<ReturnType<typeof walletOn>>, me: Address) => Promise<Hex>) {
    try {
      setBusy(label);
      setMsg(null);
      const w = await walletOn(unichainSepolia);
      const me = w.account!.address;
      const h = await fn(w, me);
      await pub.uni.waitForTransactionReceipt({ hash: h });
      setMsg({ t: `${label.replace("…", "")} done.`, tx: h });
      setN((x) => x + 1);
      refresh();
    } catch (e) {
      setMsg({ t: (e as Error).message.split("\n")[0], err: true });
    } finally {
      setBusy(null);
    }
  }

  const settle = (o: Order) =>
    send(`Settling order #${o.id}…`, (w, me) => w.writeContract({ address: DEP!.unichain.hub, abi: ABI.hub, functionName: "settle", args: [BigInt(o.id)], chain: unichainSepolia, account: me }));
  const redeem = (p: Position) =>
    send(`Redeeming #${p.m.id}…`, (w, me) =>
      w.writeContract({ address: DEP!.unichain.ctf, abi: ABI.ctf, functionName: "redeemPositions", args: [DEP!.unichain.tusd, zeroHash, p.m.conditionId, [1n, 2n]], chain: unichainSepolia, account: me }),
    );
  const sell = (p: Position, outcome: 0 | 1, shares: string) =>
    send(`Selling ${outcome === 0 ? "YES" : "NO"} on #${p.m.id}…`, async (w, me) => {
      if (!book?.approved) {
        const a = await w.writeContract({ address: DEP!.unichain.ctf, abi: ABI.ctf, functionName: "setApprovalForAll", args: [DEP!.unichain.hub, true], chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: a });
      }
      const amt = parseUnits(shares, 6);
      const out = (await pub.uni.readContract({ address: DEP!.unichain.hub, abi: ABI.hub, functionName: "quoteSell", args: [BigInt(p.m.id), outcome, amt] })) as bigint;
      return w.writeContract({ address: DEP!.unichain.hub, abi: ABI.hub, functionName: "sell", args: [BigInt(p.m.id), outcome, amt, (out * 97n) / 100n], chain: unichainSepolia, account: me });
    });

  const lookup = (
    <form
      className="pf-look"
      onSubmit={(e) => {
        e.preventDefault();
        if (isAddress(look)) setSp({ address: look });
      }}
    >
      <I n="search" s={15} />
      <input placeholder="View any address (0x…)" value={look} onChange={(e) => setLook(e.target.value.trim())} />
      <button className="btn sm" disabled={!isAddress(look)}>
        View
      </button>
    </form>
  );

  if (!owner)
    return (
      <div className="page">
        <section className="card">
          <Empty
            icon="bag"
            text="Connect a wallet to see your positions, queued orders and payouts."
            action={
              <button className="btn primary sm" onClick={() => connect().catch((e) => setMsg({ t: (e as Error).message, err: true }))}>
                <I n="wallet" s={15} /> Connect wallet
              </button>
            }
          />
          {lookup}
          {msg && <div className="toast err">{msg.t}</div>}
        </section>
      </div>
    );

  const openPos = book?.positions.filter((p) => p.m.status !== "Resolved") ?? [];
  const donePos = book?.positions.filter((p) => p.m.status === "Resolved") ?? [];

  return (
    <div className="page">
      {err && <div className="notice err">RPC error: {err}</div>}
      {readOnly && (
        <div className="notice">
          Viewing <span className="mono">{short(owner)}</span> read-only.{" "}
          <button className="link-btn" onClick={() => setSp({})}>
            {account ? "Back to my wallet" : "Clear"}
          </button>
        </div>
      )}

      <section className="kpis">
        <div className="kpi hot">
          <div className="kpi-head">
            <span>Open positions</span>
            <span className="kpi-chip">{openPos.length} markets</span>
          </div>
          <div className="kpi-num">
            {sum ? fmt(sum.open) : "…"}
            <small>tUSD</small>
          </div>
          <div className="kpi-cap">{sum && sum.lp > 0 ? `Plus ${fmt(sum.lp, 0)} tUSD in ${book!.lps.length} pools` : "Marked at the pool price"}</div>
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Ready to redeem</span>
            <span className="kpi-chip ok">{donePos.length - (sum?.lost ?? 0)} won</span>
          </div>
          <div className="kpi-num">
            {sum ? fmt(sum.redeem) : "…"}
            <small>tUSD</small>
          </div>
          <div className="kpi-cap">Winning shares pay 1 tUSD each</div>
        </div>
        <div className="kpi ap-ring">
          <div className="kpi-head">
            <span>Queued orders</span>
            <span className="kpi-chip">{sum ? `${fmt(sum.queued, 0)} tUSD` : "…"}</span>
          </div>
          <Ring value={book?.orders.filter((o) => o.executableAt <= now).length ?? 0} total={book?.orders.length ?? 0} color="var(--warn)" label="ready" size={86} />
        </div>
        <div className="kpi">
          <div className="kpi-head">
            <span>Closed</span>
            <span className="kpi-chip">{donePos.length ? `${donePos.length - (sum?.lost ?? 0)}/${donePos.length} won` : "–"}</span>
          </div>
          <div className="kpi-num">{book ? donePos.length : "…"}</div>
          {donePos.length ? (
            <div className="kpi-split">
              <i className="y" style={{ flexGrow: donePos.length - (sum?.lost ?? 0) || 0.001 }} />
              <i className="n" style={{ flexGrow: sum?.lost || 0.001 }} />
            </div>
          ) : (
            <div className="kpi-cap">Settled markets you held</div>
          )}
        </div>
      </section>

      {msg && (
        <div className={`toast ${msg.err ? "err" : "ok"}`}>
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

      <section className="grid g-7-5">
        <div className="card">
          <div className="card-head">
            <h3>Positions</h3>
            <span className="muted">{book ? `${openPos.length} open` : ""}</span>
          </div>
          {!book ? (
            <Skeleton h={52} n={3} />
          ) : openPos.length ? (
            <div className="pf-list">
              {openPos.map((p) => (
                <OpenRow key={p.m.id} p={p} now={now} readOnly={readOnly} busy={!!busy} onSell={sell} />
              ))}
            </div>
          ) : (
            <Empty
              icon="markets"
              text="No open positions."
              action={
                <Link to="/app/markets" className="btn sm">
                  Find a market
                </Link>
              }
            />
          )}
        </div>
        <div className="card">
          <div className="card-head">
            <h3>Queued orders</h3>
            <span className="muted hide-sm">fill after the delay unless the answer lands first</span>
          </div>
          {!book ? (
            <Skeleton h={44} n={2} />
          ) : book.orders.length ? (
            <div className="pf-list">
              {book.orders.map((o) => {
                const wait = Math.max(0, o.executableAt - now);
                return (
                  <div key={o.id} className="pf-row">
                    <span className={`pf-side ${o.outcome === 0 ? "y" : "n"}`}>{o.outcome === 0 ? "YES" : "NO"}</span>
                    <span className="pf-q">
                      <b>
                        Order #{o.id} · {o.isBuy ? `buy ${fmt(t6(o.amount), 0)} tUSD` : `sell ${fmt(t6(o.amount))}`}
                      </b>
                      <Link to={`/app/markets/${o.marketId}`} className="mono">
                        market #{o.marketId}
                      </Link>
                    </span>
                    {wait > 0 ? (
                      <span className="chip warn mono">{Math.ceil(wait)} s</span>
                    ) : readOnly ? (
                      <span className="chip ghost">ready</span>
                    ) : (
                      <button className="btn sm primary" disabled={!!busy} onClick={() => settle(o)}>
                        Settle
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty icon="timer" text="No queued orders." />
          )}
        </div>
      </section>

      {book && book.lps.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h3>Liquidity you provide</h3>
            <span className="muted hide-sm">share of each pool, fees included</span>
          </div>
          <div className="pf-list">
            {book.lps.slice(0, allLp ? undefined : 6).map(({ m, shares }) => {
              const f = m.pool.lpSupply ? Number(shares) / Number(m.pool.lpSupply) : 0;
              const worth = lpWorth(m, f);
              return (
                <div key={m.id} className="pf-row">
                  <span className="pf-side lp">{(f * 100).toFixed(f < 0.1 ? 1 : 0)}%</span>
                  <span className="pf-q">
                    <Link to={`/app/markets/${m.id}`}>
                      <b>{marketTitle(m)}</b>
                    </Link>
                    <em className="mono">
                      {fmt(t6(m.pool.feePool) * f)} tUSD fees · {m.status === "Resolved" ? `closed ${m.outcome}` : m.status === "Open" ? "open" : "closing"}
                    </em>
                  </span>
                  <span className="pf-val mono">{fmt(worth)}</span>
                  <Link to={`/app/markets/${m.id}`} className="btn sm">
                    Manage
                  </Link>
                </div>
              );
            })}
          </div>
          {book.lps.length > 6 && (
            <button className="btn sm pf-more" onClick={() => setAllLp((x) => !x)}>
              {allLp ? "Show fewer" : `Show all ${book.lps.length}`}
            </button>
          )}
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h3>Closed markets</h3>
          <span className="muted hide-sm">redeem burns your shares for tUSD on the Gnosis CTF</span>
        </div>
        {!book ? (
          <Skeleton h={44} n={2} />
        ) : donePos.length ? (
          <div className="pf-list">
            {donePos.slice(0, all ? undefined : 8).map((p) => {
              const win = p.m.outcome === "YES" ? p.yes : p.no;
              return (
                <div key={p.m.id} className="pf-row">
                  <span className={`pf-side ${win > 0n ? "y" : "n"}`} title={`Closed ${p.m.outcome}`}>
                    {win > 0n ? "Won" : "Lost"}
                  </span>
                  <span className="pf-q">
                    <Link to={`/app/markets/${p.m.id}`}>
                      <b>{marketTitle(p.m)}</b>
                    </Link>
                    <em className="mono">
                      {p.yes > 0n && `${fmt(t6(p.yes))} YES`} {p.no > 0n && `${fmt(t6(p.no))} NO`}
                    </em>
                  </span>
                  <span className="pf-val mono">{win > 0n ? `+${fmt(t6(win))}` : "0.00"}</span>
                  {readOnly ? null : (
                    <button className={`btn sm ${win > 0n ? "primary" : ""}`} disabled={!!busy} onClick={() => redeem(p)}>
                      {win > 0n ? "Redeem" : "Clear"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <Empty icon="check" text="Nothing to redeem." />
        )}
        {donePos.length > 8 && (
          <button className="btn sm pf-more" onClick={() => setAll((x) => !x)}>
            {all ? "Show fewer" : `Show all ${donePos.length}`}
          </button>
        )}
        {lookup}
      </section>
      {busy && <div className="notice">{busy}</div>}
    </div>
  );
}

function OpenRow({ p, now, readOnly, busy, onSell }: { p: Position; now: number; readOnly: boolean; busy: boolean; onSell: (p: Position, o: 0 | 1, shares: string) => void }) {
  const [open, setOpen] = useState(false);
  const side: 0 | 1 = p.yes > 0n ? 0 : 1;
  const held = side === 0 ? p.yes : p.no;
  const [amt, setAmt] = useState(t6(held).toFixed(2));
  const [quote, setQuote] = useState<number | null>(null);
  const closing = p.m.status !== "Open";
  const val = t6(p.yes) * p.m.yesPrice + t6(p.no) * (1 - p.m.yesPrice);
  useEffect(() => {
    if (!open || !Number(amt)) return setQuote(null);
    const t = setTimeout(() => {
      pub.uni
        .readContract({ address: DEP!.unichain.hub, abi: ABI.hub, functionName: "quoteSell", args: [BigInt(p.m.id), side, parseUnits(amt, 6)] })
        .then((x) => setQuote(t6(x as bigint)))
        .catch(() => setQuote(null));
    }, 250);
    return () => clearTimeout(t);
  }, [open, amt, side, p.m.id]);
  const left = Math.max(0, p.m.deadline - now);
  return (
    <div className="pf-item">
      <div className="pf-row">
        <span className={`pf-side ${side === 0 ? "y" : "n"}`}>{side === 0 ? "YES" : "NO"}</span>
        <span className="pf-q">
          <Link to={`/app/markets/${p.m.id}`}>
            <b>{marketTitle(p.m)}</b>
          </Link>
          <em className="mono">
            {fmt(t6(held))} shares · {((side === 0 ? p.m.yesPrice : 1 - p.m.yesPrice) * 100).toFixed(0)}¢ · {closing ? "closing" : left > 3600 ? `${Math.floor(left / 3600)}h left` : `${Math.floor(left / 60)}m left`}
          </em>
        </span>
        <span className="pf-val mono">{fmt(val)}</span>
        {!readOnly && !closing && (
          <button className="btn sm" disabled={busy} onClick={() => setOpen((x) => !x)}>
            Sell
          </button>
        )}
      </div>
      {open && (
        <div className="pf-sell">
          <label className="amount">
            <span>Shares</span>
            <div>
              <input value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" />
              <em>{side === 0 ? "YES" : "NO"}</em>
            </div>
          </label>
          <span className="pf-quote">
            You get <b className="mono">{quote !== null ? fmt(quote) : "…"}</b> tUSD{p.m.orderDelay ? ` after ${p.m.orderDelay} s` : ""}
          </span>
          <button className="btn sm primary" disabled={busy || !Number(amt) || parseUnits(amt || "0", 6) > held} onClick={() => onSell(p, side, amt)}>
            Confirm sell
          </button>
        </div>
      )}
    </div>
  );
}
