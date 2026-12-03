import { describe, expect, test } from "bun:test";
import { encodeAbiParameters, keccak256, toBytes, type Hex } from "viem";
import { ANSWER_UPDATED, describeSpec, eventSeen, fieldIs, holds, matches, OP, priceAbove, priceBelow, readField, TESTNET, validateSpec } from "../src";

const FEED = TESTNET.base.chainlinkEthUsd;
const word = (v: bigint) => encodeAbiParameters([{ type: "int256" }], [v]);

describe("spec builders", () => {
  test("priceAbove encodes a Chainlink AnswerUpdated rule with 8 decimals", () => {
    const s = priceAbove(FEED, 4000);
    expect(s.chainId).toBe(84532n);
    expect(s.topic0).toBe(BigInt(keccak256(toBytes(ANSWER_UPDATED))));
    expect(s.field).toBe(1);
    expect(s.op).toBe(OP.gt);
    expect(s.threshold).toBe(400_000_000_000n);
    expect(describeSpec(s)).toBe("price > $4,000");
  });

  test("decimal thresholds keep exact precision", () => {
    expect(priceAbove(FEED, "3670.48", { inclusive: true }).threshold).toBe(367_048_000_000n);
    expect(priceBelow(FEED, 1.5, { decimals: 6 }).threshold).toBe(1_500_000n);
    expect(priceBelow(FEED, 3000, { inclusive: true }).op).toBe(OP.lte);
  });

  test("eventSeen takes any log, or one topic1", () => {
    const any = eventSeen(FEED, "ProposalExecuted(uint256)");
    expect(any.op).toBe(OP.exists);
    expect(any.field).toBe(0);
    expect(any.topic1).toBe(0n);
    expect(eventSeen(FEED, "ProposalExecuted(uint256)", { topic1: 7n }).topic1).toBe(7n);
  });

  test("validateSpec matches Predicate.validate", () => {
    expect(() => validateSpec(priceAbove(FEED, 1))).not.toThrow();
    expect(() => validateSpec({ ...priceAbove(FEED, 1), field: 0 })).toThrow();
    expect(() => validateSpec({ ...eventSeen(FEED, "X()"), field: 1 })).toThrow();
    expect(() => validateSpec({ ...priceAbove(FEED, 1), op: 6 })).toThrow();
    expect(() => fieldIs(FEED, "Deposit(address,address,uint256,uint256)", 0, "gt", 1n)).toThrow();
  });
});

describe("predicate mirror", () => {
  const topic0 = keccak256(toBytes(ANSWER_UPDATED));
  const log = (price: bigint) => ({ topics: [topic0, word(price), word(1n)] as Hex[], data: word(1_700_000_000n) });

  test("reads topics and data words", () => {
    const l = log(401_000_000_000n);
    expect(readField(1, l.topics, l.data)).toBe(401_000_000_000n);
    expect(readField(4, l.topics, l.data)).toBe(1_700_000_000n);
    expect(readField(5, l.topics, l.data)).toBeNull();
    expect(readField(3, l.topics, l.data)).toBeNull();
  });

  test("negative values compare as signed", () => {
    const l = log(-5n);
    expect(readField(1, l.topics, l.data)).toBe(-5n);
    expect(holds(OP.lt, -5n, 0n)).toBe(true);
  });

  test("matches applies the rule and the topic1 filter", () => {
    expect(matches(priceAbove(FEED, 4000), log(401_000_000_000n).topics, "0x")).toBe(true);
    expect(matches(priceAbove(FEED, 4000), log(400_000_000_000n).topics, "0x")).toBe(false);
    expect(matches(priceAbove(FEED, 4000, { inclusive: true }), log(400_000_000_000n).topics, "0x")).toBe(true);
    const filtered = { ...eventSeen(FEED, ANSWER_UPDATED), topic1: 9n };
    expect(matches(filtered, log(9n).topics, "0x")).toBe(true);
    expect(matches(filtered, log(8n).topics, "0x")).toBe(false);
  });
});
