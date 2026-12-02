import { Link } from "react-router-dom";
import type { Act } from "../lib/activity";
import { txUrl } from "../lib/chain";
import { ago, short, useNow } from "../lib/wallet";
import { Empty, I, Skeleton } from "./viz";

const side = (o?: number) => (o === 0 ? "YES" : "NO");

function line(a: Act): { t: string; tone: string; icon: string } {
  switch (a.kind) {
    case "Trade":
      return a.isBuy
        ? { t: `Bought ${side(a.outcome)} · ${a.amount!.toFixed(0)} tUSD`, tone: a.outcome === 0 ? "y" : "n", icon: "check" }
        : { t: `Sold ${a.amount!.toFixed(1)} ${side(a.outcome)}`, tone: "mute", icon: "undo" };
    case "Queued":
      return { t: `Order #${a.orderId} ${a.isBuy ? "buy" : "sell"} ${side(a.outcome)} · ${a.amount!.toFixed(0)}${a.isBuy ? " tUSD" : ""}`, tone: "q", icon: "timer" };
    case "Filled":
      return { t: `Order #${a.orderId} filled`, tone: "y", icon: "check" };
    case "Refunded":
      return {
        t: `Order #${a.orderId} refunded · ${a.reason === 1 ? "answer landed first" : a.reason === 2 ? "deadline passed" : "price moved"}`,
        tone: a.reason === 1 ? "hot" : "mute",
        icon: "undo",
      };
    case "Resolved":
      return { t: `Closed ${side(a.outcome)} by Reactive`, tone: a.outcome === 0 ? "y" : "n", icon: "bolt" };
    case "Created":
      return { t: "Market opened", tone: "mute", icon: "plus" };
  }
}

export function ActivityFeed({ acts, loading, max = 10, showMarket = true, empty = "No trades in the last hour." }: { acts: Act[]; loading?: boolean; max?: number; showMarket?: boolean; empty?: string }) {
  const now = useNow(5000);
  if (loading && !acts.length) return <Skeleton h={38} n={4} />;
  if (!acts.length) return <Empty icon="pulse" text={empty} />;
  return (
    <ul className="feed">
      {acts.slice(0, max).map((a) => {
        const l = line(a);
        return (
          <li key={a.key} className={`feed-row ${l.tone}`}>
            <span className="feed-ico">
              <I n={l.icon} s={13} />
            </span>
            <span className="feed-t">
              <b>{l.t}</b>
              <em>
                {showMarket && (
                  <Link to={`/app/markets/${a.marketId}`} className="mono">
                    #{a.marketId}
                  </Link>
                )}
                {a.trader && <span className="mono">{short(a.trader)}</span>}
              </em>
            </span>
            {a.tx ? (
              <a className="feed-when" href={txUrl("uni", a.tx)} target="_blank" rel="noreferrer" title="Open on Uniscan">
                {ago(a.ts, now)}
              </a>
            ) : (
              <Link className="feed-when" to={`/app/markets/${a.marketId}`}>
                {ago(a.ts, now)}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
