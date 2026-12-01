# Lastcall

**Prediction markets that close the second the answer is on-chain.**

Reactive Omni Buildathon · track **Every Second Counts** · testnet only · **[Live app](https://lastcall-pink.vercel.app/app)**

A Lastcall market resolves on an event that already happens on-chain, such as a Chainlink price print, a governor vote or a vault deposit. A Reactive contract on Lasna watches that event on Base Sepolia. When it fires, one callback stops trading on Unichain Sepolia and reports the payout to the Gnosis Conditional Tokens Framework (the CTF Polymarket settles on). Nothing off-chain is involved.

Every order waits a few seconds before it fills. If the answer arrives first, the order is refunded. That delay only has to outlast the Reactive loop, so with Omni's ~1 s blocks it can be short enough that honest traders barely notice, and a bot that trades after the answer is refunded instead of taking LPs' money.

## Why this needs Reactive

The answer lives on Base and the market lives on Unichain. Neither chain can see the other.

| Alternative | Problem |
|---|---|
| Optimistic oracle | Hours to days before payout. The market stays open or frozen meanwhile |
| Resolver bot | A server to keep alive and one key that can settle every market |
| Bridge or messaging protocol | Someone still has to notice the event and send the message |
| **Reactive** | Subscribes to the event, checks the rule in `react()`, closes the market in one callback |

Reactive's [2026 outlook](https://blog.reactive.network/reactive-network-utility-looking-forward-to-2026/) lists prediction-market automation as a target use case. The [official demo](https://github.com/Reactive-Network/reactive-smart-contract-demos/tree/main/src/demos/automated-prediction-market) resolves by multisig vote and uses Reactive only for payouts. In Lastcall the reactive contract is the oracle.

## How it works

```
Base Sepolia                 Reactive Lasna                      Unichain Sepolia
DemoFeed / any contract      LastcallResolver                    LastcallHub + Gnosis CTF
  AnswerUpdated(4100) ──────▶ react(): rule holds? ─── callback ─▶ resolve(): stop trading,
                               request resolve(YES)                 reportPayouts([1,0])
                                     ▲                                     │
                                     └──────── MarketResolved (receipt) ◀──┘
Cron10 tick ────────────────▶ deadline passed? resolve(NO)
                              no receipt in 45 s? send again (max 4)
```

1. **Open.** `createMarket` on the hub names the answer: chain, contract, event (`topic0`), optional `topic1` filter, field (a topic or data word), comparison and threshold. It prepares a CTF condition with the hub as oracle and seeds a constant-product pool over YES/NO.
2. **Subscribe at runtime.** The resolver sees `MarketCreated` and calls `SYSTEM.subscribe()` for that market's event from inside `react()`. Markets on the same event share one subscription.
3. **Trade.** Buys and sells are queued for the market's `orderDelay`, then filled at the pool price by the trader, by anyone, or by the next trade (up to 4 matured orders settle for free).
4. **Answer.** The first matching log before the deadline makes the resolver request `resolve(YES)`, carrying the origin tx hash, log index and block. The hub stops trading, reports payouts to the CTF and emits `MarketResolved`.
5. **No answer.** Reactive's Cron10 tick resolves NO after the deadline plus 20 s of grace.
6. **Receipts.** Reactive callbacks don't confirm delivery. The resolver subscribes to the hub's `MarketResolved` as the receipt and re-sends a resolve that isn't acknowledged within 45 s. Duplicates are ignored on the hub.
7. **Redeem.** Winners call `redeemPositions` on the CTF, as on any CTF market.

## Proof

40 live rounds on Base Sepolia → Lasna → Unichain Sepolia, 0 failures. Full tables with every tx hash: [JUDGE.md](JUDGE.md) (generated from chain data).

| | Instant market (no delay) | Lastcall market (5 s delay) |
|---|---|---|
| Answer on Base → market closed on Unichain | p50 2 s, p99 3 s | same loop |
| Sniper buys the winning side right after the answer | 20/20 filled | 20/20 refunded |
| Taken from LPs | **822.41 tUSD** | **0.00 tUSD** |

An earlier deployment (v1, 42 rounds, same result: 863.53 vs 0.00 tUSD) is kept in [`results/JUDGE-v1.md`](results/JUDGE-v1.md). v2 replaced it after measuring the resolver's idle cost: the always-on 10 s Cron cost ~120 lREACT a day. v2 keeps only a ~17 min tick running and turns the 10 s tick on near deadlines and while a resolve waits for its receipt, which brought idle cost to ~1.2 lREACT a day.

| What | Where |
|---|---|
| Contracts | `contracts/deployments/testnet.json` |
| Full loops (origin → reactive → callback) | `results/runs.jsonl`, Proof page |
| Latency method | Block timestamps on all three chains, plus wall-clock from the bot |

## Repository

| Path | What |
|---|---|
| `contracts/src/reactive/LastcallResolver.sol` | Reactive contract: runtime subscriptions, rule checks, Cron deadlines, receipts and retries |
| `contracts/src/unichain/LastcallHub.sol` | Markets, delayed order book over a CPMM, CTF oracle, Reactive callback |
| `contracts/src/shared/Predicate.sol` | How a market reads its answer from one log |
| `contracts/src/base/DemoFeed.sol` | Price feed that emits Chainlink's exact `AnswerUpdated` event |
| `contracts/src/ctf/CTF.sol` | Gnosis Conditional Tokens, upstream and unmodified (solc 0.5.17) |
| `contracts/test/Lastcall.t.sol` | 26 tests incl. fuzzing. Replays the loop with a mock system contract |
| `bots/src/bench.ts` | Live benchmark: fire answers, race a sniper, record every tx |
| `web/` | Landing page and dashboard (Vite + React + viem, reads chain data directly) |

## Run it

```bash
cp .env.example .env        # add a testnet-only PRIVATE_KEY with Base + Unichain Sepolia ETH
cd contracts && forge test  # 26 tests
cd .. && scripts/deploy.sh  # buys lREACT from the faucet, deploys to 3 chains, wires them up
cd bots && bun install && bun src/seed.ts && bun src/bench.ts 40
cd ../web && bun install && bun scripts/sync.ts && bun run dev
```

## Limits

- Testnet prototype. Test tokens, a demo feed anyone can move (up to 30% per push), unaudited contracts.
- A rule reads one field of one event. Ratios (e.g. price from AMM reserves) need a contract that emits the derived value.
- An answer that arrives within 20 s after the deadline can still resolve YES if it reaches Reactive first. Trading has already stopped by then.
- `topic1 = 0` means "any". A rule can't filter on a literal zero topic.
- Built during the event. Dependencies: `reactive-lib-omni`, Gnosis `conditional-tokens-contracts`, OpenZeppelin, forge-std, viem.
