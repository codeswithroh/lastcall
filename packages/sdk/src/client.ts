import {
  createPublicClient,
  defineChain,
  http,
  maxUint256,
  parseEventLogs,
  toHex,
  zeroHash,
  type Account,
  type Chain,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";
import { ctfAbi, hubAbi, resolverAbi, tusdAbi } from "./abi.js";
import { TESTNET, type Deployments } from "./deployments.js";
import { describeSpec, matches, readField, holds, OP_SYMBOL, validateSpec, type Spec } from "./spec.js";

export const lasna: Chain = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: [TESTNET.lasna.rpc] } },
  blockExplorers: { default: { name: "Reactscan", url: TESTNET.lasna.explorer } },
});

export type Outcome = "YES" | "NO";
export type Status = "Open" | "Closed" | "Resolved";

export type Market = {
  id: number;
  question?: string;
  rule: string;
  status: Status;
  outcome?: Outcome;
  deadline: number;
  createdAt: number;
  resolvedAt: number;
  orderDelay: number;
  yesPrice: number; // 0..1
  noPrice: number;
  liquidity: number; // tUSD on the thinner side of the pool
  pool: { yes: bigint; no: bigint; lpSupply: bigint; feePool: bigint };
  spec: Spec;
  resolution?: { originChainId: number; originTxHash: Hex; originLogIndex: number; originBlock: number };
  yesId: bigint;
  noId: bigint;
  conditionId: Hex;
};

export type HubEvent =
  | { type: "MarketCreated"; marketId: number; creator: Address; question: string; block: bigint; tx: Hex }
  | { type: "Trade"; marketId: number; trader: Address; outcome: Outcome; isBuy: boolean; collateral: number; shares: number; yesPrice: number; block: bigint; tx: Hex }
  | { type: "OrderQueued"; marketId: number; orderId: number; trader: Address; outcome: Outcome; isBuy: boolean; amount: number; executableAt: number; block: bigint; tx: Hex }
  | { type: "OrderFilled"; marketId: number; orderId: number; amountOut: number; block: bigint; tx: Hex }
  | { type: "OrderRefunded"; marketId: number; orderId: number; reason: "answer landed first" | "deadline passed" | "slippage" | "unknown"; block: bigint; tx: Hex }
  | { type: "MarketResolved"; marketId: number; outcome: Outcome; originTxHash: Hex; block: bigint; tx: Hex };

export type Check = { label: string; ok: boolean | null; got?: string; want?: string; tx?: { chain: "base" | "lasna" | "unichain"; hash: Hex } };
export type Explanation = { marketId: number; outcome?: Outcome; verdict: "verified" | "failed" | "incomplete" | "open"; checks: Check[]; txs: { origin?: Hex; reactive?: Hex; callback?: Hex } };

export type LastcallOptions = {
  /** Wallet on Unichain Sepolia for writes. Reads work without it. */
  wallet?: WalletClient;
  rpc?: { base?: string; unichain?: string; lasna?: string };
  deployments?: Deployments;
};

const U = 1e6; // tUSD and outcome shares use 6 decimals
const units = (x: number | bigint) => (typeof x === "bigint" ? x : BigInt(Math.round(x * U)));
const side = (o: Outcome | 0 | 1) => (o === "YES" || o === 0 ? 0 : 1);
const LOG_SPAN = 999n; // Unichain public RPC: 1,000 blocks per eth_getLogs
const REASONS = ["unknown", "answer landed first", "deadline passed", "slippage"] as const;
const GRACE = 20; // LastcallResolver.DEADLINE_GRACE

type RawMarket = {
  status: number;
  outcome: number;
  deadline: bigint;
  createdAt: bigint;
  resolvedAt: bigint;
  conditionId: Hex;
  yesId: bigint;
  noId: bigint;
  yesReserve: bigint;
  noReserve: bigint;
  lpSupply: bigint;
  feePool: bigint;
  orderDelay: number;
};

export type Clients = { unichain: PublicClient; base: PublicClient; lasna: PublicClient };

export function createLastcall(opts: LastcallOptions = {}) {
  const dep = opts.deployments ?? TESTNET;
  const uni = createPublicClient({ chain: unichainSepolia, transport: http(opts.rpc?.unichain ?? dep.unichain.rpc) }) as PublicClient;
  const base = createPublicClient({ chain: baseSepolia, transport: http(opts.rpc?.base ?? dep.base.rpc) }) as PublicClient;
  const rnk = createPublicClient({ chain: lasna, transport: http(opts.rpc?.lasna ?? dep.lasna.rpc) }) as PublicClient;
  const hub = dep.unichain.hub;
  const questions = new Map<number, string>();

  const wallet = () => {
    const w = opts.wallet;
    if (!w?.account) throw new Error("This call sends a transaction. Pass `wallet` (a viem WalletClient with an account on Unichain Sepolia).");
    return w as WalletClient & { account: Account };
  };
  const send = async (req: Record<string, unknown>) => {
    const w = wallet();
    const { request } = await uni.simulateContract({ ...req, account: w.account } as never);
    const hash = await w.writeContract({ ...(request as object), chain: unichainSepolia, account: w.account } as never);
    const receipt = await uni.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
    return { hash, receipt };
  };
  const ensureAllowance = async (amount: bigint) => {
    const w = wallet();
    const have = await uni.readContract({ address: dep.unichain.tusd, abi: tusdAbi, functionName: "allowance", args: [w.account.address, hub] });
    if (have < amount) await send({ address: dep.unichain.tusd, abi: tusdAbi, functionName: "approve", args: [hub, maxUint256] });
  };

  function toMarket(id: number, m: RawMarket, spec: Spec, res?: readonly [bigint, bigint, bigint, bigint]): Market {
    const sum = Number(m.yesReserve + m.noReserve);
    const yesPrice = sum ? Number(m.noReserve) / sum : 0.5;
    const status: Status = m.status === 2 ? "Resolved" : Date.now() / 1000 >= Number(m.deadline) ? "Closed" : "Open";
    return {
      id,
      question: questions.get(id),
      rule: describeSpec(spec),
      status,
      outcome: m.status === 2 ? (m.outcome === 0 ? "YES" : "NO") : undefined,
      deadline: Number(m.deadline),
      createdAt: Number(m.createdAt),
      resolvedAt: Number(m.resolvedAt),
      orderDelay: Number(m.orderDelay),
      yesPrice,
      noPrice: 1 - yesPrice,
      liquidity: Number(m.yesReserve < m.noReserve ? m.yesReserve : m.noReserve) / U,
      pool: { yes: m.yesReserve, no: m.noReserve, lpSupply: m.lpSupply, feePool: m.feePool },
      spec,
      resolution: m.status === 2 && res ? { originChainId: Number(res[0]), originTxHash: toHex(res[1], { size: 32 }), originLogIndex: Number(res[2]), originBlock: Number(res[3]) } : undefined,
      yesId: m.yesId,
      noId: m.noId,
      conditionId: m.conditionId,
    };
  }

  /** Unichain has 1 s blocks: find the block a timestamp falls in from the head. */
  async function blockAt(client: PublicClient, ts: number, blockS: number) {
    const head = await client.getBlock();
    let n = head.number - BigInt(Math.max(0, Math.round((Number(head.timestamp) - ts) / blockS)));
    for (let i = 0; i < 3; i++) {
      const b = await client.getBlock({ blockNumber: n < 0n ? 0n : n });
      const off = ts - Number(b.timestamp);
      if (Math.abs(off) < 20) break;
      n += BigInt(Math.round(off / blockS));
    }
    return { n, head: head.number };
  }

  async function loadQuestion(id: number, createdAt: number) {
    if (questions.has(id)) return questions.get(id);
    const { n, head } = await blockAt(uni, createdAt, 1);
    const to = n + 500n > head ? head : n + 500n;
    const logs = await uni.getContractEvents({ address: hub, abi: hubAbi, eventName: "MarketCreated", args: { marketId: BigInt(id) }, fromBlock: to - LOG_SPAN, toBlock: to });
    const q = logs[0]?.args.question;
    if (q) questions.set(id, q);
    return q;
  }

  async function getMarket(id: number, o: { question?: boolean } = {}): Promise<Market> {
    const [m, spec, res] = await Promise.all([
      uni.readContract({ address: hub, abi: hubAbi, functionName: "getMarket", args: [BigInt(id)] }) as Promise<RawMarket>,
      uni.readContract({ address: hub, abi: hubAbi, functionName: "getSpec", args: [BigInt(id)] }) as Promise<Spec>,
      uni.readContract({ address: hub, abi: hubAbi, functionName: "resolutions", args: [BigInt(id)] }) as Promise<readonly [bigint, bigint, bigint, bigint]>,
    ]);
    if (!m.createdAt) throw new Error(`Market #${id} does not exist`);
    if (o.question !== false) await loadQuestion(id, Number(m.createdAt)).catch(() => undefined);
    return toMarket(id, m, spec, res);
  }

  async function listMarkets(o: { limit?: number; status?: Status; questions?: boolean } = {}) {
    const count = Number(await uni.readContract({ address: hub, abi: hubAbi, functionName: "marketCount" }));
    const ids = Array.from({ length: Math.min(count, o.limit ?? 20) }, (_, i) => count - i);
    const calls = ids.flatMap((id) => [
      { address: hub, abi: hubAbi, functionName: "getMarket", args: [BigInt(id)] },
      { address: hub, abi: hubAbi, functionName: "getSpec", args: [BigInt(id)] },
      { address: hub, abi: hubAbi, functionName: "resolutions", args: [BigInt(id)] },
    ]);
    const out = await uni.multicall({ contracts: calls as never, allowFailure: false });
    let ms = ids.map((id, i) => toMarket(id, out[i * 3] as RawMarket, out[i * 3 + 1] as Spec, out[i * 3 + 2] as readonly [bigint, bigint, bigint, bigint]));
    if (o.status) ms = ms.filter((m) => m.status === o.status);
    if (o.questions) await Promise.all(ms.map(async (m) => (m.question = await loadQuestion(m.id, m.createdAt).catch(() => undefined))));
    return ms;
  }

  async function quoteBuy(id: number, outcome: Outcome, amount: number | bigint) {
    const amt = units(amount);
    const shares = await uni.readContract({ address: hub, abi: hubAbi, functionName: "quoteBuy", args: [BigInt(id), side(outcome), amt] });
    return { amountIn: Number(amt) / U, shares: Number(shares) / U, avgPrice: shares ? Number(amt) / Number(shares) : 0, payoutIfWin: Number(shares) / U };
  }

  async function quoteSell(id: number, outcome: Outcome, shares: number | bigint) {
    const s = units(shares);
    const out = await uni.readContract({ address: hub, abi: hubAbi, functionName: "quoteSell", args: [BigInt(id), side(outcome), s] });
    return { sharesIn: Number(s) / U, tusdOut: Number(out) / U };
  }

  const hubEvents = (logs: Parameters<typeof parseEventLogs>[0]["logs"]) => parseEventLogs({ abi: hubAbi, logs });

  async function buy(id: number, outcome: Outcome, amount: number | bigint, o: { slippageBps?: number } = {}) {
    const amt = units(amount);
    const q = await uni.readContract({ address: hub, abi: hubAbi, functionName: "quoteBuy", args: [BigInt(id), side(outcome), amt] });
    const minOut = (q * BigInt(10_000 - (o.slippageBps ?? 300))) / 10_000n;
    await ensureAllowance(amt);
    const { hash, receipt } = await send({ address: hub, abi: hubAbi, functionName: "buy", args: [BigInt(id), side(outcome), amt, minOut] });
    const evs = hubEvents(receipt.logs);
    const queued = evs.find((e) => e.eventName === "OrderQueued") as { args: { orderId: bigint; executableAt: bigint } } | undefined;
    const trade = evs.find((e) => e.eventName === "Trade") as { args: { tokenAmount: bigint } } | undefined;
    return queued
      ? { hash, queued: true as const, orderId: Number(queued.args.orderId), executableAt: Number(queued.args.executableAt) }
      : { hash, queued: false as const, shares: trade ? Number(trade.args.tokenAmount) / U : 0 };
  }

  async function sell(id: number, outcome: Outcome, shares: number | bigint, o: { slippageBps?: number } = {}) {
    const w = wallet();
    const s = units(shares);
    const approved = await uni.readContract({ address: dep.unichain.ctf, abi: ctfAbi, functionName: "isApprovedForAll", args: [w.account.address, hub] });
    if (!approved) await send({ address: dep.unichain.ctf, abi: ctfAbi, functionName: "setApprovalForAll", args: [hub, true] });
    const q = await uni.readContract({ address: hub, abi: hubAbi, functionName: "quoteSell", args: [BigInt(id), side(outcome), s] });
    const minOut = (q * BigInt(10_000 - (o.slippageBps ?? 300))) / 10_000n;
    const { hash, receipt } = await send({ address: hub, abi: hubAbi, functionName: "sell", args: [BigInt(id), side(outcome), s, minOut] });
    const queued = hubEvents(receipt.logs).find((e) => e.eventName === "OrderQueued") as { args: { orderId: bigint; executableAt: bigint } } | undefined;
    return { hash, orderId: queued ? Number(queued.args.orderId) : undefined, executableAt: queued ? Number(queued.args.executableAt) : undefined };
  }

  async function settle(orderId: number) {
    const { hash, receipt } = await send({ address: hub, abi: hubAbi, functionName: "settle", args: [BigInt(orderId)] });
    const evs = hubEvents(receipt.logs);
    const refunded = evs.find((e) => e.eventName === "OrderRefunded") as { args: { reason: number } } | undefined;
    return { hash, filled: !refunded && evs.some((e) => e.eventName === "OrderFilled"), refundReason: refunded ? REASONS[Number(refunded.args.reason)] ?? "unknown" : undefined };
  }

  async function redeem(id: number) {
    const m = await getMarket(id, { question: false });
    if (m.status !== "Resolved") throw new Error(`Market #${id} has not resolved yet`);
    return send({ address: dep.unichain.ctf, abi: ctfAbi, functionName: "redeemPositions", args: [dep.unichain.tusd, zeroHash, m.conditionId, [1n, 2n]] }).then((r) => ({ hash: r.hash }));
  }

  async function createMarket(p: { spec: Spec; deadline: Date | number; liquidity: number | bigint; orderDelay?: number; question: string }) {
    validateSpec(p.spec);
    const deadline = BigInt(Math.floor(p.deadline instanceof Date ? p.deadline.getTime() / 1000 : p.deadline));
    const liq = units(p.liquidity);
    await ensureAllowance(liq);
    const { hash, receipt } = await send({ address: hub, abi: hubAbi, functionName: "createMarket", args: [p.spec, deadline, liq, p.orderDelay ?? 5, p.question] });
    const created = hubEvents(receipt.logs).find((e) => e.eventName === "MarketCreated") as { args: { marketId: bigint } } | undefined;
    const id = Number(created?.args.marketId ?? 0n);
    questions.set(id, p.question);
    return { hash, id };
  }

  async function faucet() {
    const { hash } = await send({ address: dep.unichain.tusd, abi: tusdAbi, functionName: "faucet", args: [] });
    return { hash, amount: 1000 };
  }

  async function balances(owner: Address, marketId?: number) {
    const tusd = Number(await uni.readContract({ address: dep.unichain.tusd, abi: tusdAbi, functionName: "balanceOf", args: [owner] })) / U;
    if (marketId === undefined) return { tusd };
    const m = await getMarket(marketId, { question: false });
    const [y, n] = await Promise.all([
      uni.readContract({ address: dep.unichain.ctf, abi: ctfAbi, functionName: "balanceOf", args: [owner, m.yesId] }),
      uni.readContract({ address: dep.unichain.ctf, abi: ctfAbi, functionName: "balanceOf", args: [owner, m.noId] }),
    ]);
    return { tusd, yes: Number(y) / U, no: Number(n) / U };
  }

  function toHubEvent(l: { eventName: string; args: Record<string, unknown>; blockNumber: bigint; transactionHash: Hex }): HubEvent | undefined {
    const a = l.args as Record<string, bigint & number & string & boolean & Address>;
    const base = { marketId: Number(a.marketId), block: l.blockNumber, tx: l.transactionHash };
    switch (l.eventName) {
      case "MarketCreated":
        return { type: "MarketCreated", ...base, creator: a.creator, question: a.question };
      case "Trade":
        return { type: "Trade", ...base, trader: a.trader, outcome: Number(a.outcome) === 0 ? "YES" : "NO", isBuy: a.isBuy, collateral: Number(a.collateralAmount) / U, shares: Number(a.tokenAmount) / U, yesPrice: Number(a.yesPriceE6) / U };
      case "OrderQueued":
        return { type: "OrderQueued", ...base, orderId: Number(a.orderId), trader: a.trader, outcome: Number(a.outcome) === 0 ? "YES" : "NO", isBuy: a.isBuy, amount: Number(a.amount) / U, executableAt: Number(a.executableAt) };
      case "OrderFilled":
        return { type: "OrderFilled", ...base, orderId: Number(a.orderId), amountOut: Number(a.amountOut) / U };
      case "OrderRefunded":
        return { type: "OrderRefunded", ...base, orderId: Number(a.orderId), reason: REASONS[Number(a.reason)] ?? "unknown" };
      case "MarketResolved":
        return { type: "MarketResolved", ...base, outcome: Number(a.outcome) === 0 ? "YES" : "NO", originTxHash: toHex(a.originTxHash as unknown as bigint, { size: 32 }) };
    }
    return undefined;
  }

  /** Hub events between two blocks, in windows the public RPC accepts. */
  async function events(fromBlock: bigint, toBlock: bigint, marketId?: number): Promise<HubEvent[]> {
    const out: HubEvent[] = [];
    for (let a = fromBlock; a <= toBlock; a += LOG_SPAN + 1n) {
      const b = a + LOG_SPAN > toBlock ? toBlock : a + LOG_SPAN;
      const logs = await uni.getContractEvents({ address: hub, abi: hubAbi, fromBlock: a, toBlock: b });
      for (const l of logs) {
        const e = toHubEvent(l as never);
        if (e && (marketId === undefined || e.marketId === marketId)) out.push(e);
      }
    }
    return out;
  }

  /** Streams hub events as they land. Returns a function that stops the stream. */
  function watch(onEvent: (e: HubEvent) => void, o: { marketId?: number; pollMs?: number; fromBlock?: bigint; onError?: (e: Error) => void } = {}) {
    let stopped = false;
    let next: bigint | undefined = o.fromBlock;
    const tick = async () => {
      if (stopped) return;
      try {
        const head = await uni.getBlockNumber();
        if (next === undefined) next = head + 1n;
        if (head >= next) {
          for (const e of await events(next, head, o.marketId)) onEvent(e);
          next = head + 1n;
        }
      } catch (e) {
        o.onError?.(e as Error);
      }
      if (!stopped) setTimeout(tick, o.pollMs ?? 4000);
    };
    tick();
    return () => {
      stopped = true;
    };
  }

  async function lasnaRequest(id: number, ts: number) {
    const { n, head } = await blockAt(rnk, ts, 1.076);
    const to = n + 600n > head ? head : n + 600n;
    const logs = await rnk.getContractEvents({ address: dep.lasna.resolver, abi: resolverAbi, eventName: "ResolveRequested", args: { marketId: BigInt(id) }, fromBlock: n - 2400n, toBlock: to });
    return logs[logs.length - 1];
  }

  async function hubResolvedLog(id: number, ts: number) {
    const { n, head } = await blockAt(uni, ts, 1);
    const to = n + 400n > head ? head : n + 400n;
    const logs = await uni.getContractEvents({ address: hub, abi: hubAbi, eventName: "MarketResolved", args: { marketId: BigInt(id) }, fromBlock: to - LOG_SPAN, toBlock: to });
    return logs[0];
  }

  /** Re-checks a close against raw chain data: the Base log, the Lasna request, the hub event
   * and the CTF payouts. Nothing here trusts the app. `scan` also proves no answer existed for
   * NO closes by reading every Base block between open and deadline (slow on long markets). */
  async function explainResolution(id: number, o: { scan?: boolean } = {}): Promise<Explanation> {
    const m = await getMarket(id, { question: false });
    const checks: Check[] = [];
    if (m.status !== "Resolved") return { marketId: id, verdict: "open", checks: [{ label: "Market resolved", ok: false, got: m.status, want: "Resolved" }], txs: {} };
    const s = m.spec;
    const fmt = (v: bigint) => (m.rule.startsWith("price") ? "$" + (Number(v) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 2 }) : v.toString());
    const yes = m.outcome === "YES" && m.resolution && m.resolution.originTxHash !== zeroHash;
    const txs: Explanation["txs"] = {};

    if (yes) {
      const r = m.resolution!;
      txs.origin = r.originTxHash;
      checks.push({ label: "Origin chain matches the rule", ok: r.originChainId === Number(s.chainId), got: String(r.originChainId), want: String(s.chainId) });
      if (r.originChainId === TESTNET.base.chainId) {
        const rc = await base.getTransactionReceipt({ hash: r.originTxHash });
        const log = rc.logs.find((l) => l.logIndex === r.originLogIndex);
        checks.push({ label: "Log found in the origin tx", ok: !!log, got: log ? `log #${log.logIndex}` : "missing", want: `log #${r.originLogIndex}`, tx: { chain: "base", hash: r.originTxHash } });
        if (log) {
          const blk = await base.getBlock({ blockNumber: rc.blockNumber });
          const v = readField(s.field, log.topics, log.data);
          checks.push({ label: "Emitted by the market's contract", ok: log.address.toLowerCase() === s.source.toLowerCase(), got: log.address, want: s.source });
          checks.push({ label: "Event signature (topic0)", ok: BigInt(log.topics[0] ?? 0) === s.topic0 });
          checks.push({ label: "topic1 filter", ok: s.topic1 === 0n || (log.topics.length > 1 && BigInt(log.topics[1]!) === s.topic1), got: s.topic1 === 0n ? "any" : log.topics[1] });
          checks.push({
            label: s.op === 0 ? "Event exists" : "Rule holds",
            ok: s.op === 0 ? true : v !== null && holds(s.op, v, s.threshold),
            got: s.op === 0 ? "present" : v === null ? "field missing" : fmt(v),
            want: s.op === 0 ? "present" : `${OP_SYMBOL[s.op]} ${fmt(s.threshold)}`,
          });
          checks.push({ label: "Answer before deadline + 20 s grace", ok: Number(blk.timestamp) <= m.deadline + GRACE, got: new Date(Number(blk.timestamp) * 1000).toISOString(), want: `<= ${new Date((m.deadline + GRACE) * 1000).toISOString()}` });
        }
      } else {
        checks.push({ label: "Origin log readable", ok: null, got: `chain ${r.originChainId} not supported here` });
      }
    } else {
      checks.push({ label: "Closed after the deadline", ok: m.resolvedAt > m.deadline, got: new Date(m.resolvedAt * 1000).toISOString(), want: `> ${new Date(m.deadline * 1000).toISOString()}` });
    }

    const [req, hubLog] = await Promise.all([lasnaRequest(id, m.resolvedAt).catch(() => undefined), hubResolvedLog(id, m.resolvedAt).catch(() => undefined)]);
    if (req) txs.reactive = req.transactionHash;
    const reqOutcome = req ? (Number(req.args.outcome) === 0 ? "YES" : "NO") : undefined;
    checks.push({ label: yes ? "Lasna react() requested the close" : "Lasna Cron requested NO", ok: !!req && reqOutcome === m.outcome, got: req ? `ResolveRequested(${reqOutcome})` : "not found near close", want: `ResolveRequested(${m.outcome})`, tx: req ? { chain: "lasna", hash: req.transactionHash } : undefined });
    if (hubLog) txs.callback = hubLog.transactionHash;
    const hubOutcome = hubLog ? (Number(hubLog.args.outcome) === 0 ? "YES" : "NO") : undefined;
    const wantOrigin = yes ? BigInt(m.resolution!.originTxHash) : 0n;
    checks.push({ label: "Hub emitted MarketResolved", ok: !!hubLog && hubOutcome === m.outcome && hubLog.args.originTxHash === wantOrigin, got: hubLog ? hubOutcome : "not found", want: m.outcome, tx: hubLog ? { chain: "unichain", hash: hubLog.transactionHash } : undefined });

    const r = (fn: "payoutDenominator" | "payoutNumerators", args: readonly unknown[]) => uni.readContract({ address: dep.unichain.ctf, abi: ctfAbi, functionName: fn, args } as never) as Promise<bigint>;
    const [den, y, n] = await Promise.all([r("payoutDenominator", [m.conditionId]), r("payoutNumerators", [m.conditionId, 0n]), r("payoutNumerators", [m.conditionId, 1n])]);
    const want = m.outcome === "YES" ? "[1, 0]" : "[0, 1]";
    checks.push({ label: "CTF payout vector matches", ok: den === 1n && `[${y}, ${n}]` === want, got: `[${y}, ${n}]`, want });

    if (!yes && o.scan && Number(s.chainId) === TESTNET.base.chainId) {
      const from = await blockAt(base, m.createdAt, 2);
      const to = await blockAt(base, m.deadline + GRACE, 2);
      let found = 0;
      let seen = 0;
      for (let a = from.n; a <= to.n; a += 200n) {
        const b = a + 199n > to.n ? to.n : a + 199n;
        const logs = await base.request({ method: "eth_getLogs", params: [{ address: s.source, topics: [toHex(s.topic0, { size: 32 })], fromBlock: toHex(a), toBlock: toHex(b) }] });
        for (const l of logs) {
          seen++;
          if (matches(s, l.topics as Hex[], l.data as Hex)) found++;
        }
      }
      checks.push({ label: "No matching log before the deadline", ok: found === 0, got: `${seen} logs read, ${found} matched`, want: "0 matched" });
    }

    const verdict = checks.some((c) => c.ok === false) ? "failed" : checks.some((c) => c.ok === null) ? "incomplete" : "verified";
    return { marketId: id, outcome: m.outcome, verdict, checks, txs };
  }

  return {
    deployments: dep,
    clients: { unichain: uni, base, lasna: rnk } as Clients,
    marketCount: async () => Number(await uni.readContract({ address: hub, abi: hubAbi, functionName: "marketCount" })),
    getMarket,
    listMarkets,
    quoteBuy,
    quoteSell,
    buy,
    sell,
    settle,
    redeem,
    createMarket,
    faucet,
    balances,
    events,
    watch,
    explainResolution,
  };
}

export type Lastcall = ReturnType<typeof createLastcall>;
