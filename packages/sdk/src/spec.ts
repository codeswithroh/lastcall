import { keccak256, toBytes, type Address, type Hex } from "viem";

/** How a market reads its answer from one event log. Mirrors Predicate.Spec on-chain. */
export type Spec = {
  chainId: bigint;
  source: Address;
  topic0: bigint;
  topic1: bigint;
  field: number;
  op: number;
  threshold: bigint;
};

export const OP = { exists: 0, gt: 1, gte: 2, lt: 3, lte: 4, eq: 5 } as const;
export type Op = keyof typeof OP;
export const OP_SYMBOL = ["exists", ">", "≥", "<", "≤", "="] as const;

/** Field selector: 0 = event exists, 1..3 = topic1..3, 4 + i = i-th 32-byte data word. */
export const FIELD = { none: 0, topic1: 1, topic2: 2, topic3: 3, data: (i: number) => 4 + i } as const;

export const BASE_SEPOLIA = 84532n;
export const ANSWER_UPDATED = "AnswerUpdated(int256,uint256,uint256)";

export const topicOf = (signature: string): Hex => keccak256(toBytes(signature.replace(/\s+/g, "")));

type FeedOpts = { chainId?: bigint; decimals?: number; inclusive?: boolean };

const scaled = (usd: number | string, decimals: number) => {
  const [i, f = ""] = String(usd).split(".");
  return BigInt(i + f.padEnd(decimals, "0").slice(0, decimals));
};

/** YES when a Chainlink-style feed prints above `usd` (or at it, with `inclusive`). */
export function priceAbove(feed: Address, usd: number | string, o: FeedOpts = {}): Spec {
  return {
    chainId: o.chainId ?? BASE_SEPOLIA,
    source: feed,
    topic0: BigInt(topicOf(ANSWER_UPDATED)),
    topic1: 0n,
    field: FIELD.topic1,
    op: o.inclusive ? OP.gte : OP.gt,
    threshold: scaled(usd, o.decimals ?? 8),
  };
}

/** YES when a Chainlink-style feed prints below `usd` (or at it, with `inclusive`). */
export function priceBelow(feed: Address, usd: number | string, o: FeedOpts = {}): Spec {
  return { ...priceAbove(feed, usd, o), op: o.inclusive ? OP.lte : OP.lt };
}

/** YES as soon as `contract` emits `signature`, optionally only with a given topic1. */
export function eventSeen(contract: Address, signature: string, o: { chainId?: bigint; topic1?: bigint | Hex } = {}): Spec {
  return {
    chainId: o.chainId ?? BASE_SEPOLIA,
    source: contract,
    topic0: BigInt(topicOf(signature)),
    topic1: o.topic1 === undefined ? 0n : BigInt(o.topic1),
    field: FIELD.none,
    op: OP.exists,
    threshold: 0n,
  };
}

/** YES when one field of `signature` compares true against `threshold`. */
export function fieldIs(
  contract: Address,
  signature: string,
  field: number,
  op: Exclude<Op, "exists">,
  threshold: bigint,
  o: { chainId?: bigint; topic1?: bigint | Hex } = {},
): Spec {
  if (field < 1) throw new Error("field must be 1..3 (topics) or 4+ (data words)");
  return { ...eventSeen(contract, signature, o), field, op: OP[op], threshold };
}

/** Same checks the hub runs in Predicate.validate, so a bad spec fails before a transaction. */
export function validateSpec(s: Spec) {
  if (!s.chainId || /^0x0{40}$/i.test(s.source) || !s.topic0) throw new Error("spec needs chainId, source and topic0");
  if (s.op < 0 || s.op > 5) throw new Error("op must be 0..5");
  if (s.op === OP.exists && s.field !== 0) throw new Error("exists takes field 0");
  if (s.op !== OP.exists && s.field === 0) throw new Error("comparisons need a field");
}

/** JS copy of Predicate.read. Returns null when the log lacks the field. */
export function readField(field: number, topics: readonly Hex[], data: Hex): bigint | null {
  const word = (h: string) => BigInt.asIntN(256, BigInt(h));
  if (field >= 1 && field <= 3) return topics.length > field ? word(topics[field]!) : null;
  if (field >= 4) {
    const off = 2 + (field - 4) * 64;
    return data.length < off + 64 ? null : word("0x" + data.slice(off, off + 64));
  }
  return null;
}

/** JS copy of Predicate.holds. */
export function holds(op: number, v: bigint, t: bigint) {
  return op === 1 ? v > t : op === 2 ? v >= t : op === 3 ? v < t : op === 4 ? v <= t : op === 5 ? v === t : false;
}

/** JS copy of Predicate.matches for a raw log. */
export function matches(s: Spec, topics: readonly Hex[], data: Hex) {
  if (s.topic1 !== 0n && (topics.length < 2 || BigInt(topics[1]!) !== s.topic1)) return false;
  if (s.op === OP.exists) return true;
  const v = readField(s.field, topics, data);
  return v !== null && holds(s.op, v, s.threshold);
}

/** One line a person can read: "Chainlink ETH/USD > $4,000". */
export function describeSpec(s: Spec) {
  const price = s.topic0 === BigInt(topicOf(ANSWER_UPDATED)) && s.field === 1;
  if (s.op === OP.exists) return `${s.source} emits ${"0x" + s.topic0.toString(16).slice(0, 8)}…`;
  const t = price ? "$" + (Number(s.threshold) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 2 }) : s.threshold.toString();
  const f = price ? "price" : s.field <= 3 ? `topic${s.field}` : `data[${s.field - 4}]`;
  return `${f} ${OP_SYMBOL[s.op]} ${t}`;
}
