import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { generatePrivateKey } from "viem/accounts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// A fresh, unfunded key: write tools appear, and the per-call cap rejects before any transaction.
let client: Client;
beforeAll(async () => {
  client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: "bun", args: [resolve(import.meta.dir, "../src/index.ts")], env: { ...(process.env as Record<string, string>), LASTCALL_PRIVATE_KEY: generatePrivateKey(), LASTCALL_MAX_TUSD: "50" } }),
  );
});
afterAll(async () => client?.close());

test("a key adds create_market, buy and settle_order", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["create_market", "buy", "settle_order"]));
});

test("create_market and buy enforce LASTCALL_MAX_TUSD before sending", async () => {
  const c = await client.callTool({ name: "create_market", arguments: { kind: "price_above", question: "Cap test market", hours: 1, threshold_usd: 5000, liquidity_tusd: 100 } });
  expect(c.isError).toBe(true);
  expect(JSON.stringify(c.content)).toContain("capped at 50");
  const b = await client.callTool({ name: "buy", arguments: { id: 1, side: "YES", amount_tusd: 51 } });
  expect(b.isError).toBe(true);
});
