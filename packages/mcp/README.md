# lastcall-mcp

An MCP server that lets an AI agent work with [Lastcall](https://lastcall-pink.vercel.app) prediction markets: list them, quote trades, check how any market closed against raw chain data, and (with a testnet key) open markets and trade. Runs over stdio. Testnet only.

## Tools

| Tool | Needs key | What it does |
|---|---|---|
| `list_markets` | no | Newest markets with YES/NO prices, status, outcome |
| `get_market` | no | One market: rule, pool, deadline, order delay, origin tx |
| `quote` | no | Shares and average price for a tUSD amount |
| `explain_resolution` | no | Re-checks a close: Base log, Lasna request, hub event, CTF payouts, each with got vs want |
| `create_market` | yes | Opens a market on a price feed or any event; Reactive resolves it |
| `buy` | yes | Buys YES or NO; delayed orders queue |
| `settle_order` | yes | Fills a queued order or refunds it if the answer landed first |

Write tools only appear when `LASTCALL_PRIVATE_KEY` is set. Each call is capped at `LASTCALL_MAX_TUSD` (default 500). The server claims the 1,000 tUSD faucet when the wallet runs short. The key needs a little Unichain Sepolia ETH for gas.

## Install

```bash
git clone https://github.com/codeswithroh/lastcall
cd lastcall/packages/sdk && bun install
cd ../mcp && bun install
```

## Claude Code

```bash
claude mcp add lastcall -- bun /absolute/path/to/lastcall/packages/mcp/src/index.ts
```

With trading:

```bash
claude mcp add lastcall -e LASTCALL_PRIVATE_KEY=0xYOUR_TESTNET_KEY -- bun /absolute/path/to/lastcall/packages/mcp/src/index.ts
```

## Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "lastcall": {
      "command": "bun",
      "args": ["/absolute/path/to/lastcall/packages/mcp/src/index.ts"],
      "env": { "LASTCALL_PRIVATE_KEY": "0xYOUR_TESTNET_KEY", "LASTCALL_MAX_TUSD": "200" }
    }
  }
}
```

Leave out `env` for read-only.

## Things to ask

- "What Lastcall markets are open, and what does YES cost on the newest one?"
- "How did market 12 close? Check it against the chain."
- "Open a market: will Chainlink ETH/USD on Base Sepolia print above $1,600 in the next 3 hours? 100 tUSD, 5 second delay."
- "Put 20 tUSD on NO in market 92 and settle it when the delay is up."

## Environment

| Variable | Default |
|---|---|
| `LASTCALL_PRIVATE_KEY` | unset (read-only) |
| `LASTCALL_MAX_TUSD` | 500 |
| `UNICHAIN_RPC`, `BASE_RPC`, `LASNA_RPC` | public testnet RPCs |

## Test

```bash
bun test   # starts the server over stdio and calls every read tool against the live testnet
```

MIT.
