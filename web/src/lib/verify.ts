import { toHex, type Hex } from "viem";
import { ABI, DEP, pub } from "./chain";
import { ANSWER_UPDATED, OPS, findNear, type Market } from "./markets";

/** Re-checks a closed market in the browser against the original chain data. Nothing here
 * trusts the app or the resolver: every value is read from Base, Lasna or Unichain RPCs. */

export type Check = { label: string; ok: boolean | null; got?: string; want?: string; link?: { chain: "base" | "lasna" | "uni"; tx: string } };
export type Scan = { done: number; total: number; logs: number; matches: number };
export type Report = {
  checks: Check[];
  log?: { address: string; topics: string[]; data: Hex; block: number; time: number; logIndex: number; field: number };
  txs: { origin?: string; reactive?: string; callback?: string };
  scan?: Scan;
};

const GRACE = 20; // LastcallResolver.DEADLINE_GRACE
const BASE_ID = 84532;
const BASE_BLOCK_S = 2;
const SPAN = 200n; // sepolia.base.org caps eth_getLogs at 200 blocks
const MAX_SCAN_BLOCKS = 60_000; // ~33 h of Base blocks, 300 requests

const word = (h: string) => BigInt.asIntN(256, BigInt(h));
const isPrice = (m: Market) => m.spec.topic0 === ANSWER_UPDATED && m.spec.field === 1;
const fmt = (m: Market, v: bigint) => (isPrice(m) ? "$" + (Number(v) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 2 }) : v.toString());
const hex32 = (v: bigint) => toHex(v, { size: 32 });

/** JS copy of Predicate.read: field 1..3 = topic1..3, 4+i = i-th data word. */
export function readField(field: number, topics: readonly string[], data: Hex): bigint | null {
  if (field >= 1 && field <= 3) return topics.length > field ? word(topics[field]) : null;
  if (field >= 4) {
    const off = 2 + (field - 4) * 64;
    if (data.length < off + 64) return null;
    return word("0x" + data.slice(off, off + 64));
  }
  return null;
}

/** JS copy of Predicate.holds / matches. */
export function holds(op: number, v: bigint, t: bigint) {
  return op === 1 ? v > t : op === 2 ? v >= t : op === 3 ? v < t : op === 4 ? v <= t : op === 5 ? v === t : false;
}
function matches(m: Market, topics: readonly string[], data: Hex) {
  const s = m.spec;
  if (s.topic1 !== 0n && (topics.length < 2 || BigInt(topics[1]) !== s.topic1)) return false;
  if (s.op === 0) return true;
  const v = readField(s.field, topics, data);
  return v !== null && holds(s.op, v, s.threshold);
}

async function ctfChecks(m: Market): Promise<Check[]> {
  const ctf = DEP!.unichain.ctf;
  const r = (fn: string, args: unknown[]) => pub.uni.readContract({ address: ctf, abi: ABI.ctf, functionName: fn, args } as never) as Promise<bigint>;
  const [den, y, n] = await Promise.all([r("payoutDenominator", [m.conditionId]), r("payoutNumerators", [m.conditionId, 0n]), r("payoutNumerators", [m.conditionId, 1n])]);
  const want = m.outcome === "YES" ? "[1, 0]" : "[0, 1]";
  return [{ label: "CTF payout vector matches the outcome", ok: den === 1n && `[${y}, ${n}]` === want, got: den ? `[${y}, ${n}]` : "not reported", want }];
}

async function hubResolved(m: Market, wantOrigin: bigint): Promise<{ check: Check; tx?: string }> {
  const ev = await findNear(pub.uni, DEP!.unichain.hub, ABI.hub, "MarketResolved", { marketId: BigInt(m.id) }, m.resolvedAt);
  if (!ev) return { check: { label: "Hub emitted MarketResolved", ok: false, got: "not found near resolve time" } };
  const { args } = ev as unknown as { args: { outcome: number; originTxHash: bigint } };
  const outcome = Number(args.outcome) === 0 ? "YES" : "NO";
  const ok = outcome === m.outcome && args.originTxHash === wantOrigin;
  return {
    check: { label: "Hub emitted MarketResolved", ok, got: `${outcome}, origin ${hex32(args.originTxHash).slice(0, 10)}…`, want: `${m.outcome}, origin ${hex32(wantOrigin).slice(0, 10)}…`, link: { chain: "uni", tx: ev.transactionHash } },
    tx: ev.transactionHash,
  };
}

async function reactiveReq(m: Market) {
  const ev = await findNear(pub.lasna, DEP!.lasna.resolver, ABI.resolver as typeof ABI.hub, "ResolveRequested", { marketId: BigInt(m.id) }, m.resolvedAt, 1.076).catch(() => undefined);
  const outcome = (ev as unknown as { args?: { outcome?: number } } | undefined)?.args?.outcome;
  return { tx: ev?.transactionHash, outcome: outcome === undefined ? undefined : Number(outcome) };
}
async function reactiveTx(m: Market) {
  return (await reactiveReq(m)).tx;
}

async function verifyYes(m: Market, push: (r: Report) => void): Promise<Report> {
  const res = m.resolution!;
  const checks: Check[] = [];
  const rep: Report = { checks, txs: { origin: res.originTxHash } };
  const s = m.spec;
  checks.push({ label: "Origin chain", ok: res.originChainId === s.chainId, got: String(res.originChainId), want: String(s.chainId) });
  if (res.originChainId !== BASE_ID) {
    checks.push({ label: "Origin log readable in this browser", ok: null, got: `chain ${res.originChainId} has no client here` });
    return rep;
  }
  const rc = await pub.base.getTransactionReceipt({ hash: res.originTxHash });
  const log = rc.logs.find((l) => l.logIndex === res.originLogIndex) ?? rc.logs.find((l) => l.address.toLowerCase() === s.source.toLowerCase() && BigInt(l.topics[0] ?? 0) === s.topic0);
  checks.push({ label: "Log found in the origin tx", ok: !!log, got: log ? `log #${log.logIndex} of ${rc.logs.length}` : "missing", want: `log #${res.originLogIndex}`, link: { chain: "base", tx: res.originTxHash } });
  if (!log) return rep;
  const blk = await pub.base.getBlock({ blockNumber: rc.blockNumber });
  const time = Number(blk.timestamp);
  rep.log = { address: log.address, topics: log.topics as string[], data: log.data, block: Number(rc.blockNumber), time, logIndex: log.logIndex, field: s.field };
  push({ ...rep });

  checks.push({ label: "Emitted by the market's contract", ok: log.address.toLowerCase() === s.source.toLowerCase(), got: log.address, want: s.source });
  checks.push({ label: "Event signature (topic0)", ok: BigInt(log.topics[0] ?? 0) === s.topic0, got: (log.topics[0] ?? "").slice(0, 18) + "…", want: hex32(s.topic0).slice(0, 18) + "…" });
  checks.push({
    label: "topic1 filter",
    ok: s.topic1 === 0n || (log.topics.length > 1 && BigInt(log.topics[1]!) === s.topic1),
    got: s.topic1 === 0n ? "any" : (log.topics[1] ?? "none").slice(0, 18) + "…",
    want: s.topic1 === 0n ? "any" : hex32(s.topic1).slice(0, 18) + "…",
  });
  const v = readField(s.field, log.topics as string[], log.data);
  checks.push({
    label: s.op === 0 ? "Event exists" : "Rule holds",
    ok: s.op === 0 ? true : v !== null && holds(s.op, v, s.threshold),
    got: s.op === 0 ? "present" : v === null ? "field missing" : fmt(m, v),
    want: s.op === 0 ? "present" : `${OPS[s.op]} ${fmt(m, s.threshold)}`,
  });
  checks.push({
    label: "Answer before deadline + 20 s grace",
    ok: time <= m.deadline + GRACE,
    got: new Date(time * 1000).toISOString().slice(0, 19).replace("T", " "),
    want: `≤ ${new Date((m.deadline + GRACE) * 1000).toISOString().slice(0, 19).replace("T", " ")}`,
  });
  push({ ...rep });
  const [hub, reactive] = await Promise.all([hubResolved(m, BigInt(res.originTxHash)), reactiveTx(m)]);
  checks.push(hub.check);
  rep.txs = { origin: res.originTxHash, reactive, callback: hub.tx };
  checks.push(...(await ctfChecks(m)));
  return rep;
}

async function verifyNo(m: Market, push: (r: Report) => void): Promise<Report> {
  const checks: Check[] = [];
  const rep: Report = { checks, txs: {} };
  const s = m.spec;
  checks.push({
    label: "Closed after the deadline",
    ok: m.resolvedAt > m.deadline,
    got: new Date(m.resolvedAt * 1000).toISOString().slice(0, 19).replace("T", " "),
    want: `> ${new Date(m.deadline * 1000).toISOString().slice(0, 19).replace("T", " ")}`,
  });
  push({ ...rep });

  const [req, hub] = await Promise.all([reactiveReq(m), hubResolved(m, 0n)]);
  const reactive = req.tx;
  rep.txs = { reactive, callback: hub.tx };
  checks.push({
    label: "Cron tick on Lasna requested NO",
    ok: !!reactive && req.outcome === 1,
    got: reactive ? `ResolveRequested(${req.outcome === 1 ? "NO" : req.outcome === 0 ? "YES" : "?"})` : "not found near close",
    want: "ResolveRequested(NO)",
    link: reactive ? { chain: "lasna", tx: reactive } : undefined,
  });
  checks.push(hub.check);
  checks.push(...(await ctfChecks(m)));
  push({ ...rep });

  if (s.chainId !== BASE_ID) {
    checks.push({ label: "No matching log before the deadline", ok: null, got: `chain ${s.chainId} not scanned here` });
    return rep;
  }
  const head = await pub.base.getBlock();
  const at = (t: number) => head.number! - BigInt(Math.max(0, Math.ceil((Number(head.timestamp) - t) / BASE_BLOCK_S)));
  const from = at(m.createdAt) - 2n;
  const to = at(m.deadline + GRACE) + 2n > head.number! ? head.number! : at(m.deadline + GRACE) + 2n;
  const total = Number(to - from + 1n);
  const scanCheck: Check = { label: "No matching log before the deadline", ok: null, got: "scanning…" };
  checks.push(scanCheck);
  if (total > MAX_SCAN_BLOCKS) {
    scanCheck.got = `${total.toLocaleString("en-US")} blocks: too long to scan in a browser`;
    return rep;
  }
  const scan: Scan = { done: 0, total, logs: 0, matches: 0 };
  rep.scan = scan;
  const chunks: [bigint, bigint][] = [];
  for (let a = from; a <= to; a += SPAN) chunks.push([a, a + SPAN - 1n > to ? to : a + SPAN - 1n]);
  const topics = [hex32(s.topic0), ...(s.topic1 ? [hex32(s.topic1)] : [])] as Hex[];
  let next = 0;
  let failed = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const [a, b] = chunks[next++];
      try {
        const logs = await pub.base.request({ method: "eth_getLogs", params: [{ address: s.source, topics, fromBlock: toHex(a), toBlock: toHex(b) }] });
        for (const l of logs) {
          scan.logs++;
          const t = Number(BigInt(l.blockNumber!) - head.number!) * BASE_BLOCK_S + Number(head.timestamp);
          if (t <= m.deadline + GRACE && matches(m, l.topics as string[], l.data)) scan.matches++;
        }
      } catch {
        failed++;
      }
      scan.done += Number(b - a + 1n);
      scanCheck.got = `${scan.done.toLocaleString("en-US")} / ${total.toLocaleString("en-US")} blocks`;
      push({ ...rep, scan: { ...scan } });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  scanCheck.ok = failed ? null : scan.matches === 0;
  scanCheck.got = failed ? `${failed} ranges failed to load` : `${scan.logs} logs seen, ${scan.matches} matched`;
  scanCheck.want = "0 matched";
  return rep;
}

export async function verifyMarket(m: Market, push: (r: Report) => void): Promise<Report> {
  if (!DEP || m.status !== "Resolved") return { checks: [], txs: {} };
  const zero = "0x" + "0".repeat(64);
  const yes = m.outcome === "YES" && m.resolution && m.resolution.originTxHash !== zero;
  const rep = yes ? await verifyYes(m, push) : await verifyNo(m, push);
  push(rep);
  return rep;
}
