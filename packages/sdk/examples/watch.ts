// bun examples/watch.ts [marketId]
// Streams hub events: trades, queued orders, fills, refunds and closes.
import { createLastcall } from "../src";

const lc = createLastcall();
const id = process.argv[2] ? Number(process.argv[2]) : undefined;
console.log(`Watching ${id ? `market #${id}` : "every market"} on Unichain Sepolia. Ctrl-C to stop.`);
lc.watch(
  (e) => {
    const t = new Date().toISOString().slice(11, 19);
    switch (e.type) {
      case "OrderQueued":
        return console.log(t, `#${e.marketId} order ${e.orderId} queued: ${e.isBuy ? "buy" : "sell"} ${e.outcome} ${e.amount} (fills at ${new Date(e.executableAt * 1000).toISOString().slice(11, 19)})`);
      case "OrderRefunded":
        return console.log(t, `#${e.marketId} order ${e.orderId} refunded: ${e.reason}`);
      case "MarketResolved":
        return console.log(t, `#${e.marketId} closed ${e.outcome}`);
      default:
        return console.log(t, `#${e.marketId} ${e.type}`);
    }
  },
  { marketId: id, onError: (err) => console.error("rpc:", err.message.split("\n")[0]) },
);
