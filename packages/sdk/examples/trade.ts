// LASTCALL_PRIVATE_KEY=0x... bun examples/trade.ts <marketId> <YES|NO> <tUSD>
// Testnet only. Claims faucet tUSD if needed, buys, waits out the order delay and settles.
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unichainSepolia } from "viem/chains";
import { createLastcall } from "../src";

const key = process.env.LASTCALL_PRIVATE_KEY as Hex | undefined;
if (!key) throw new Error("Set LASTCALL_PRIVATE_KEY to a testnet key with Unichain Sepolia ETH.");
const [id, side = "YES", amount = "10"] = process.argv.slice(2);
if (!id) throw new Error("usage: bun examples/trade.ts <marketId> <YES|NO> <tUSD>");

const account = privateKeyToAccount(key);
const lc = createLastcall({ wallet: createWalletClient({ account, chain: unichainSepolia, transport: http() }) });

if ((await lc.balances(account.address)).tusd < Number(amount)) console.log("faucet:", (await lc.faucet()).hash);
const r = await lc.buy(Number(id), side as "YES" | "NO", Number(amount));
console.log("buy:", r.hash);
if (r.queued) {
  const wait = r.executableAt * 1000 - Date.now() + 1500;
  console.log(`order ${r.orderId} waits ${Math.ceil(wait / 1000)} s`);
  await new Promise((ok) => setTimeout(ok, Math.max(0, wait)));
  const s = await lc.settle(r.orderId);
  console.log(s.filled ? "filled" : `refunded: ${s.refundReason}`, s.hash);
}
