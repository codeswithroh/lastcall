#!/usr/bin/env bun
/**
 * Lastcall MCP server (stdio). Lets an AI agent read, quote and verify Lastcall markets, and,
 * when LASTCALL_PRIVATE_KEY is set, open markets and trade on Unichain Sepolia. Testnet only.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createWalletClient, http, isAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unichainSepolia } from "viem/chains";
import { z } from "zod";
import { createLastcall, eventSeen, priceAbove, priceBelow, TESTNET, type Market } from "@lastcall/sdk";

const APP = "https://lastcall-pink.vercel.app";
const key = process.env.LASTCALL_PRIVATE_KEY as Hex | undefined;
const account = key ? privateKeyToAccount(key) : undefined;
const lc = createLastcall({
  wallet: account ? createWalletClient({ account, chain: unichainSepolia, transport: http(process.env.UNICHAIN_RPC ?? TESTNET.unichain.rpc) }) : undefined,
  rpc: { unichain: process.env.UNICHAIN_RPC, base: process.env.BASE_RPC, lasna: process.env.LASNA_RPC },
});

const MAX_LIQUIDITY = Number(process.env.LASTCALL_MAX_TUSD ?? 500); // per call, for create_market and buy
const iso = (s: number) => new Date(s * 1000).toISOString().replace(".000Z", "Z");
const cents = (p: number) => `${(p * 100).toFixed(1)}¢`;

function summary(m: Market) {
  return {
    id: m.id,
    question: m.question ?? m.rule,
    rule: m.rule,
    status: m.status,
    outcome: m.outcome ?? null,
    yes_price: Number(m.yesPrice.toFixed(4)),
    no_price: Number(m.noPrice.toFixed(4)),
    liquidity_tusd: Number(m.liquidity.toFixed(2)),
    order_delay_s: m.orderDelay,
    deadline: iso(m.deadline),
    resolved_at: m.resolvedAt ? iso(m.resolvedAt) : null,
    source: { chain_id: Number(m.spec.chainId), contract: m.spec.source },
    url: `${APP}/app/markets/${m.id}`,
    replay_url: m.status === "Resolved" ? `${APP}/app/replay/${m.id}` : null,
  };
}

const ok = (text: string, data: unknown) => ({ content: [{ type: "text" as const, text: `${text}\n\n${JSON.stringify(data, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)}` }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: (e as Error).message.split("\n")[0] ?? String(e) }] });
const run = <A,>(fn: (a: A) => Promise<ReturnType<typeof ok>>) => async (a: A) => {
  try {
    return await fn(a);
  } catch (e) {
    return fail(e);
  }
};

const server = new McpServer({ name: "lastcall", version: "0.1.0" });

server.registerTool(
  "list_markets",
  {
    title: "List markets",
    description: "Newest Lastcall prediction markets on Unichain Sepolia with prices, status and outcome. Prices are the implied probability of YES and NO.",
    inputSchema: { limit: z.number().int().min(1).max(50).default(10), status: z.enum(["Open", "Closed", "Resolved"]).optional() },
  },
  run(async ({ limit, status }: { limit: number; status?: "Open" | "Closed" | "Resolved" }) => {
    const ms = await lc.listMarkets({ limit: status ? 60 : limit, status, questions: true });
    const rows = ms.slice(0, limit).map(summary);
    const lines = rows.map((r) => `#${r.id} ${r.status}${r.outcome ? ` ${r.outcome}` : ""} YES ${cents(r.yes_price)}: ${r.question}`);
    return ok(lines.join("\n") || "No markets match.", rows);
  }),
);

server.registerTool(
  "get_market",
  {
    title: "Get market",
    description: "One market: question, rule, pool prices, liquidity, deadline, order delay and, once closed, the outcome and origin transaction.",
    inputSchema: { id: z.number().int().min(1) },
  },
  run(async ({ id }: { id: number }) => {
    const m = await lc.getMarket(id);
    const s = summary(m);
    return ok(`#${m.id} ${m.status}${m.outcome ? ` ${m.outcome}` : ""}: ${s.question}\nYES ${cents(m.yesPrice)} · NO ${cents(m.noPrice)} · ${s.liquidity_tusd} tUSD deep · deadline ${s.deadline}`, { ...s, resolution: m.resolution ?? null });
  }),
);

server.registerTool(
  "quote",
  {
    title: "Quote a trade",
    description: "Shares received for buying YES or NO with an amount of tUSD, average price, and payout if that side wins. Read-only.",
    inputSchema: { id: z.number().int().min(1), side: z.enum(["YES", "NO"]), amount_tusd: z.number().positive().max(100_000) },
  },
  run(async ({ id, side, amount_tusd }: { id: number; side: "YES" | "NO"; amount_tusd: number }) => {
    const m = await lc.getMarket(id, { question: false });
    if (m.status !== "Open") throw new Error(`Market #${id} is ${m.status}; trading is over.`);
    const q = await lc.quoteBuy(id, side, amount_tusd);
    return ok(`${amount_tusd} tUSD on ${side} in #${id} buys ${q.shares.toFixed(2)} shares at ${cents(q.avgPrice)} average. Pays ${q.payoutIfWin.toFixed(2)} tUSD if ${side}. Orders wait ${m.orderDelay} s before filling.`, { ...q, order_delay_s: m.orderDelay });
  }),
);

server.registerTool(
  "explain_resolution",
  {
    title: "Explain and verify a close",
    description:
      "Re-checks how a closed market resolved from raw chain data: the Base log (contract, event, field vs threshold, time vs deadline), the Reactive Lasna ResolveRequested, the Unichain MarketResolved and the CTF payout vector. Returns each check with what was found and what was expected.",
    inputSchema: { id: z.number().int().min(1), scan_for_no: z.boolean().default(false).describe("For NO closes, also read every Base block between open and deadline to show no matching log existed. Slow on long markets.") },
  },
  run(async ({ id, scan_for_no }: { id: number; scan_for_no: boolean }) => {
    const e = await lc.explainResolution(id, { scan: scan_for_no });
    const lines = e.checks.map((c) => `${c.ok ? "✓" : c.ok === null ? "?" : "✗"} ${c.label}${c.got ? `: ${c.got}` : ""}${c.want && c.ok === false ? ` (want ${c.want})` : ""}`);
    return ok(`Market #${id}${e.outcome ? ` closed ${e.outcome}` : ""}: ${e.verdict}\n${lines.join("\n")}\nReplay: ${APP}/app/replay/${id}`, e);
  }),
);

if (account) {
  server.registerTool(
    "create_market",
    {
      title: "Open a market",
      description: `Opens a market on Unichain Sepolia that Reactive Network resolves on its own. Kinds: price_above / price_below on a Chainlink-style feed on Base Sepolia (default: Chainlink ETH/USD), or event_seen for any contract event. Spends test tUSD from ${account.address} (max ${MAX_LIQUIDITY} per call).`,
      inputSchema: {
        kind: z.enum(["price_above", "price_below", "event_seen"]),
        question: z.string().min(8).max(200),
        hours: z.number().min(0.05).max(24 * 30).describe("Deadline from now"),
        threshold_usd: z.number().positive().optional().describe("For price kinds"),
        feed: z.string().optional().describe("Feed address on Base Sepolia; defaults to Chainlink ETH/USD"),
        contract: z.string().optional().describe("For event_seen: contract on Base Sepolia"),
        event_signature: z.string().optional().describe('For event_seen, e.g. "ProposalExecuted(uint256)"'),
        liquidity_tusd: z.number().min(10).default(100),
        order_delay_s: z.number().int().min(0).max(60).default(5),
      },
    },
    run(async (a: { kind: "price_above" | "price_below" | "event_seen"; question: string; hours: number; threshold_usd?: number; feed?: string; contract?: string; event_signature?: string; liquidity_tusd: number; order_delay_s: number }) => {
      if (a.liquidity_tusd > MAX_LIQUIDITY) throw new Error(`liquidity_tusd is capped at ${MAX_LIQUIDITY} (LASTCALL_MAX_TUSD).`);
      let spec;
      if (a.kind === "event_seen") {
        if (!a.contract || !isAddress(a.contract) || !a.event_signature) throw new Error("event_seen needs contract and event_signature.");
        spec = eventSeen(a.contract, a.event_signature);
      } else {
        if (!a.threshold_usd) throw new Error("price kinds need threshold_usd.");
        const feed = a.feed ?? TESTNET.base.chainlinkEthUsd;
        if (!isAddress(feed)) throw new Error("feed must be an address.");
        spec = a.kind === "price_above" ? priceAbove(feed, a.threshold_usd) : priceBelow(feed, a.threshold_usd);
      }
      const bal = await lc.balances(account.address);
      if (bal.tusd < a.liquidity_tusd) await lc.faucet();
      const r = await lc.createMarket({ spec, deadline: Math.floor(Date.now() / 1000 + a.hours * 3600), liquidity: a.liquidity_tusd, orderDelay: a.order_delay_s, question: a.question });
      return ok(`Opened market #${r.id}. Reactive's resolver subscribes to the event from the MarketCreated log; no other setup.`, { id: r.id, tx: r.hash, url: `${APP}/app/markets/${r.id}` });
    }),
  );

  server.registerTool(
    "buy",
    {
      title: "Buy YES or NO",
      description: `Buys outcome shares with test tUSD from ${account.address} (max ${MAX_LIQUIDITY} per call). Orders on delayed markets queue and fill after the delay unless the answer lands first, in which case they are refunded.`,
      inputSchema: { id: z.number().int().min(1), side: z.enum(["YES", "NO"]), amount_tusd: z.number().positive(), max_slippage_bps: z.number().int().min(0).max(5000).default(300) },
    },
    run(async ({ id, side, amount_tusd, max_slippage_bps }: { id: number; side: "YES" | "NO"; amount_tusd: number; max_slippage_bps: number }) => {
      if (amount_tusd > MAX_LIQUIDITY) throw new Error(`amount_tusd is capped at ${MAX_LIQUIDITY} (LASTCALL_MAX_TUSD).`);
      const bal = await lc.balances(account.address);
      if (bal.tusd < amount_tusd) await lc.faucet();
      const r = await lc.buy(id, side, amount_tusd, { slippageBps: max_slippage_bps });
      return r.queued
        ? ok(`Order #${r.orderId} queued. It can fill at ${iso(r.executableAt)}; call settle_order after that.`, r)
        : ok(`Filled: ${r.shares.toFixed(2)} ${side} shares.`, r);
    }),
  );

  server.registerTool(
    "settle_order",
    {
      title: "Settle a queued order",
      description: "Fills a queued order after its delay, or refunds it if the market's answer landed first.",
      inputSchema: { order_id: z.number().int().min(1) },
    },
    run(async ({ order_id }: { order_id: number }) => {
      const r = await lc.settle(order_id);
      return ok(r.filled ? `Order #${order_id} filled.` : `Order #${order_id} refunded: ${r.refundReason}.`, r);
    }),
  );
}

await server.connect(new StdioServerTransport());
console.error(`lastcall-mcp ready (${account ? `trading as ${account.address}` : "read-only: set LASTCALL_PRIVATE_KEY to open markets and trade"})`);
