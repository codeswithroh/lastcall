import { type Address, type Hex } from "viem";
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
export declare const OP: {
    readonly exists: 0;
    readonly gt: 1;
    readonly gte: 2;
    readonly lt: 3;
    readonly lte: 4;
    readonly eq: 5;
};
export type Op = keyof typeof OP;
export declare const OP_SYMBOL: readonly ["exists", ">", "≥", "<", "≤", "="];
/** Field selector: 0 = event exists, 1..3 = topic1..3, 4 + i = i-th 32-byte data word. */
export declare const FIELD: {
    readonly none: 0;
    readonly topic1: 1;
    readonly topic2: 2;
    readonly topic3: 3;
    readonly data: (i: number) => number;
};
export declare const BASE_SEPOLIA = 84532n;
export declare const ANSWER_UPDATED = "AnswerUpdated(int256,uint256,uint256)";
export declare const topicOf: (signature: string) => Hex;
type FeedOpts = {
    chainId?: bigint;
    decimals?: number;
    inclusive?: boolean;
};
/** YES when a Chainlink-style feed prints above `usd` (or at it, with `inclusive`). */
export declare function priceAbove(feed: Address, usd: number | string, o?: FeedOpts): Spec;
/** YES when a Chainlink-style feed prints below `usd` (or at it, with `inclusive`). */
export declare function priceBelow(feed: Address, usd: number | string, o?: FeedOpts): Spec;
/** YES as soon as `contract` emits `signature`, optionally only with a given topic1. */
export declare function eventSeen(contract: Address, signature: string, o?: {
    chainId?: bigint;
    topic1?: bigint | Hex;
}): Spec;
/** YES when one field of `signature` compares true against `threshold`. */
export declare function fieldIs(contract: Address, signature: string, field: number, op: Exclude<Op, "exists">, threshold: bigint, o?: {
    chainId?: bigint;
    topic1?: bigint | Hex;
}): Spec;
/** Same checks the hub runs in Predicate.validate, so a bad spec fails before a transaction. */
export declare function validateSpec(s: Spec): void;
/** JS copy of Predicate.read. Returns null when the log lacks the field. */
export declare function readField(field: number, topics: readonly Hex[], data: Hex): bigint | null;
/** JS copy of Predicate.holds. */
export declare function holds(op: number, v: bigint, t: bigint): boolean;
/** JS copy of Predicate.matches for a raw log. */
export declare function matches(s: Spec, topics: readonly Hex[], data: Hex): boolean;
/** One line a person can read: "Chainlink ETH/USD > $4,000". */
export declare function describeSpec(s: Spec): string;
export {};
