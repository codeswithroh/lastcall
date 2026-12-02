import { useEffect, useState } from "react";
import { erc20Abi, maxUint256, parseUnits, type Hex } from "viem";
import { unichainSepolia } from "viem/chains";
import type { Act } from "../lib/activity";
import { ABI, DEP, pub, txUrl, walletOn } from "../lib/chain";
import type { Market } from "../lib/markets";
import { useWallet } from "../lib/wallet";
import { I } from "./viz";

const t6 = (x: bigint) => Number(x) / 1e6;
const fmt = (x: number, d = 2) => x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });

/** Pool depth, your LP share and fees, add and remove. */
export function LiquidityCard({ m }: { m: Market }) {
  const { account, connect, refresh } = useWallet();
  const [mine, setMine] = useState<bigint | null>(null);
  const [n, setN] = useState(0);
  const [amt, setAmt] = useState("100");
  const [pct, setPct] = useState(100);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: string; err?: boolean; tx?: Hex } | null>(null);
  const open = m.status === "Open";
  const { yes, no, lpSupply, feePool } = m.pool;

  useEffect(() => {
    if (!DEP || !account) return setMine(null);
    pub.uni
      .readContract({ address: DEP.unichain.hub, abi: ABI.hub, functionName: "lpShares", args: [BigInt(m.id), account] })
      .then((x) => setMine(x as bigint))
      .catch(() => setMine(null));
  }, [account, m.id, n]);

  const share = mine && lpSupply ? Number(mine) / Number(lpSupply) : 0;
  const myYes = lpSupply ? (yes * (mine ?? 0n)) / lpSupply : 0n;
  const myNo = lpSupply ? (no * (mine ?? 0n)) / lpSupply : 0n;
  const myFees = lpSupply ? (feePool * (mine ?? 0n)) / lpSupply : 0n;
  const px = m.status === "Resolved" ? (m.outcome === "YES" ? 1 : 0) : m.yesPrice;
  const myValue = t6(myYes) * px + t6(myNo) * (1 - px) + t6(myFees);
  const total = t6(yes) + t6(no) || 1;

  async function run(label: string, fn: (w: Awaited<ReturnType<typeof walletOn>>, me: `0x${string}`) => Promise<Hex>) {
    try {
      setBusy(label);
      setMsg(null);
      const w = await walletOn(unichainSepolia);
      const me = w.account!.address;
      const h = await fn(w, me);
      await pub.uni.waitForTransactionReceipt({ hash: h });
      setMsg({ t: "Done.", tx: h });
      setN((x) => x + 1);
      refresh();
    } catch (e) {
      setMsg({ t: (e as Error).message.split("\n")[0], err: true });
    } finally {
      setBusy(null);
    }
  }

  const add = () =>
    run("Adding liquidity…", async (w, me) => {
      const amount = parseUnits(amt || "0", 6);
      const allowance = (await pub.uni.readContract({ address: DEP!.unichain.tusd, abi: erc20Abi, functionName: "allowance", args: [me, DEP!.unichain.hub] })) as bigint;
      if (allowance < amount) {
        setBusy("Approving tUSD…");
        const a = await w.writeContract({ address: DEP!.unichain.tusd, abi: erc20Abi, functionName: "approve", args: [DEP!.unichain.hub, maxUint256], chain: unichainSepolia, account: me });
        await pub.uni.waitForTransactionReceipt({ hash: a });
        setBusy("Adding liquidity…");
      }
      return w.writeContract({ address: DEP!.unichain.hub, abi: ABI.hub, functionName: "addLiquidity", args: [BigInt(m.id), amount], chain: unichainSepolia, account: me });
    });
  const remove = () =>
    run("Removing liquidity…", (w, me) =>
      w.writeContract({ address: DEP!.unichain.hub, abi: ABI.hub, functionName: "removeLiquidity", args: [BigInt(m.id), ((mine ?? 0n) * BigInt(pct)) / 100n], chain: unichainSepolia, account: me }),
    );

  return (
    <div className="card">
      <div className="card-head">
        <h3>Liquidity</h3>
        <span className="chip ghost mono">{fmt(t6(feePool))} tUSD fees</span>
      </div>
      <div className="lq-pool">
        <div className="lq-bar">
          <i className="y" style={{ flexGrow: t6(yes) / total }} />
          <i className="n" style={{ flexGrow: t6(no) / total }} />
        </div>
        <div className="lq-nums">
          <span>
            <b className="mono">{fmt(t6(yes), 0)}</b> YES in pool
          </span>
          <span>
            <b className="mono">{fmt(t6(no), 0)}</b> NO in pool
          </span>
        </div>
      </div>
      {account && mine !== null && mine > 0n && (
        <div className="lq-mine">
          <div>
            <span>Your share</span>
            <b className="mono">{(share * 100).toFixed(share < 0.01 ? 2 : 1)}%</b>
          </div>
          <div>
            <span>Worth now</span>
            <b className="mono">{fmt(myValue)}</b>
          </div>
          <div>
            <span>Fees earned</span>
            <b className="mono hotc">{fmt(t6(myFees))}</b>
          </div>
        </div>
      )}
      {!account ? (
        open && <button className="btn sm" onClick={() => connect().catch(() => {})}>
          <I n="wallet" s={14} /> Connect to provide liquidity
        </button>
      ) : (
        <div className="lq-actions">
          {open && (
            <div className="lq-row">
              <label className="amount sm">
                <div>
                  <input value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" aria-label="tUSD to add" />
                  <em>tUSD</em>
                </div>
              </label>
              <button className="btn sm primary" disabled={!!busy || !Number(amt)} onClick={add}>
                Add
              </button>
            </div>
          )}
          {mine !== null && mine > 0n && (
            <div className="lq-row">
              <div className="quick">
                {[25, 50, 100].map((p) => (
                  <button key={p} className={pct === p ? "on" : ""} onClick={() => setPct(p)}>
                    {p}%
                  </button>
                ))}
              </div>
              <button className="btn sm" disabled={!!busy} onClick={remove}>
                Remove
              </button>
            </div>
          )}
          {open && <span className="hint">Adding at uneven odds returns the extra YES or NO to you as tokens. Fees: 2% of every trade.</span>}
        </div>
      )}
      {(busy || msg) && (
        <div className={`toast ${msg?.err ? "err" : msg ? "ok" : ""}`}>
          <I n={msg?.err ? "x" : "check"} s={15} />
          <span>
            {busy ?? msg?.t}{" "}
            {msg?.tx && (
              <a href={txUrl("uni", msg.tx)} target="_blank" rel="noreferrer">
                View tx
              </a>
            )}
          </span>
        </div>
      )}
    </div>
  );
}

/** YES price after each fill, from Trade events. Every pool opens at 50/50. */
export function PriceHistory({ acts, now, createdAt, end }: { acts: Act[]; now: number; createdAt: number; end: number }) {
  const fills = acts
    .filter((a) => a.kind === "Trade" && a.yesPrice !== undefined)
    .map((a) => ({ t: a.ts, p: a.yesPrice! }))
    .sort((a, b) => a.t - b.t);
  if (!fills.length) return null;
  const pts = [{ t: Math.min(createdAt, fills[0].t), p: 0.5 }, ...fills];
  const W = 600,
    H = 120,
    L = 30,
    R = 8;
  const t0 = pts[0].t,
    t1 = Math.max(Math.min(now, end), pts.at(-1)!.t + 5, t0 + 30);
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (p: number) => 8 + (1 - p) * (H - 24);
  let d = `M${x(t0)} ${y(pts[0].p)}`;
  for (let i = 1; i < pts.length; i++) d += ` H${x(pts[i].t)} V${y(pts[i].p)}`;
  d += ` H${x(t1)}`;
  return (
    <div className="ph">
      <div className="ph-head">
        <span>YES price after each fill</span>
        <b className="mono">{(pts.at(-1)!.p * 100).toFixed(1)}¢</b>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="obs-svg" role="img" aria-label="YES price history">
        {[0, 0.5, 1].map((p) => (
          <g key={p}>
            <line x1={L} x2={W - R} y1={y(p)} y2={y(p)} className="obs-grid" />
            <text x={L - 5} y={y(p) + 3} textAnchor="end" className="obs-tick">
              {p * 100}¢
            </text>
          </g>
        ))}
        <path d={d} className="ph-line" />
        {pts.map((q, i) => (
          <circle key={i} cx={x(q.t)} cy={y(q.p)} r="2.6" className="ph-dot" />
        ))}
      </svg>
    </div>
  );
}
