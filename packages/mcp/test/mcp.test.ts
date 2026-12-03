import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Starts the real server over stdio and calls its tools against the live testnet.
const T = 90_000;
let client: Client;
const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!.text);
const json = (r: unknown) => JSON.parse(text(r).slice(text(r).indexOf("\n\n") + 2));

beforeAll(async () => {
  const env = { ...process.env } as Record<string, string>;
  delete env.LASTCALL_PRIVATE_KEY;
  client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: "bun", args: [resolve(import.meta.dir, "../src/index.ts")], env }));
});
afterAll(async () => client?.close());

describe("lastcall-mcp over stdio", () => {
  test("read-only mode lists exactly the read tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["explain_resolution", "get_market", "list_markets", "quote"]);
  });

  test("list_markets", async () => {
    const r = await client.callTool({ name: "list_markets", arguments: { limit: 3 } });
    const rows = json(r);
    expect(rows.length).toBe(3);
    expect(rows[0].id).toBeGreaterThan(rows[1].id);
    expect(text(r)).toMatch(/^#\d+ /);
  }, T);

  test("get_market", async () => {
    const r = await client.callTool({ name: "get_market", arguments: { id: 12 } });
    const m = json(r);
    expect(m.status).toBe("Resolved");
    expect(m.outcome).toBe("YES");
    expect(m.replay_url).toContain("/app/replay/12");
  }, T);

  test("quote refuses a closed market and prices an open one", async () => {
    const closed = await client.callTool({ name: "quote", arguments: { id: 12, side: "YES", amount_tusd: 10 } });
    expect(closed.isError).toBe(true);
    const open = json(await client.callTool({ name: "list_markets", arguments: { limit: 1, status: "Open" } }))[0];
    if (!open) return;
    const q = json(await client.callTool({ name: "quote", arguments: { id: open.id, side: "NO", amount_tusd: 10 } }));
    expect(q.shares).toBeGreaterThan(0);
  }, T);

  test("explain_resolution verifies a YES close", async () => {
    const r = await client.callTool({ name: "explain_resolution", arguments: { id: 12 } });
    const e = json(r);
    expect(e.verdict).toBe("verified");
    expect(text(r)).toContain("✓ Rule holds: $3,706.47");
  }, T);
});
