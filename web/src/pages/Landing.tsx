import { Link } from "react-router-dom";
import { DelayNeeded, RaceTimeline, SniperCompare } from "../components/viz";
import { stats } from "../lib/stats";
import { Logo } from "../components/Logo";

const s = (x: number) => (Number.isFinite(x) ? `${x} s` : "~2 s");

export default function Landing() {
  return (
    <div className="landing">
      <header className="l-nav">
        <Logo />
        <nav>
          <a href="#how">How it works</a>
          <a href="#proof">Proof</a>
          <a href="https://github.com/codeswithroh/lastcall" target="_blank" rel="noreferrer">
            Code
          </a>
          <Link to="/app" className="btn primary">
            Open the app
          </Link>
        </nav>
      </header>

      <section className="hero">
        <div className="chip open">
          <span className="dot live" /> Live on Base Sepolia · Reactive Lasna · Unichain Sepolia
        </div>
        <h1>
          Prediction markets that close
          <br />
          the second the answer is on-chain.
        </h1>
        <p className="lede">
          Lastcall markets settle on events that already happen on-chain: a price print, a vote, a mint. A Reactive contract sees the
          answer on Base and closes the market on Unichain in about {s(stats.p50)}. Trades placed after the answer get refunded, so
          liquidity providers stop paying the fastest bot.
        </p>
        <div className="hero-cta">
          <Link to="/app" className="btn primary lg">
            Open the app
          </Link>
          <Link to="/app/race" className="btn lg">
            Fire an answer yourself
          </Link>
        </div>

        <div className="stat-strip">
          <div>
            <div className="big">{s(stats.p50)}</div>
            <div className="label">answer → market closed, median{stats.n ? ` (n=${stats.n})` : ""}</div>
          </div>
          <div>
            <div className="big">{stats.guarded.rounds ? `${stats.guarded.refunded}/${stats.guarded.rounds}` : "–"}</div>
            <div className="label">late snipes refunded</div>
          </div>
          <div>
            <div className="big">{stats.guarded.rounds ? `$${stats.guarded.lpLoss.toFixed(0)}` : "$0"}</div>
            <div className="label">lost by LPs on Lastcall markets</div>
          </div>
          <div>
            <div className="big">CTF</div>
            <div className="label">Gnosis Conditional Tokens, the standard Polymarket uses</div>
          </div>
        </div>
      </section>

      <section className="l-section" id="problem">
        <h2>Markets stay open after the answer exists</h2>
        <div className="grid3">
          <div className="card">
            <div className="big">Hours</div>
            <p className="ink2">
              Optimistic oracles wait out a dispute window before paying anyone. Winners' money sits idle, and the market sits open or
              frozen.
            </p>
          </div>
          <div className="card">
            <div className="big">Free money</div>
            <p className="ink2">
              Until someone closes it, whoever sees the answer first buys the winning side at the old price. The pool's LPs pay for it.
            </p>
          </div>
          <div className="card">
            <div className="big">One key</div>
            <p className="ink2">
              The usual fix is a resolver bot with a key that can settle every market. That's a server to keep alive and a key to trust.
            </p>
          </div>
        </div>
      </section>

      <section className="l-section" id="how">
        <h2>How a market closes</h2>
        <p className="ink2 narrow">
          Each market names one event as its answer: chain, contract, event, field and threshold. When the market opens, the Reactive
          contract subscribes to that event. When it fires, one callback stops trading and reports the payout to the CTF.
        </p>
        <div className="card">
          <RaceTimeline legs={[stats.legs.toReactive, stats.legs.toCallback]} txs={runsTxs()} />
        </div>
        <div className="grid3 small">
          <div>
            <b>Any on-chain answer.</b> <span className="ink2">Chainlink's AnswerUpdated, a governor's ProposalExecuted, a vault's Deposit, a bridge mint.</span>
          </div>
          <div>
            <b>No deadline bot.</b> <span className="ink2">Reactive's own Cron resolves NO when the deadline passes with no answer.</span>
          </div>
          <div>
            <b>Receipts and retries.</b> <span className="ink2">The hub's MarketResolved event is the receipt. No receipt in 45 s, Reactive sends it again.</span>
          </div>
        </div>
      </section>

      <section className="l-section" id="proof">
        <h2>The same sniper, two kinds of market</h2>
        <p className="ink2 narrow">
          A bot watches Base, and the moment the answer lands it buys the winning side on Unichain. On an instant market it gets filled
          at the stale price. On a Lastcall market every order waits 5 s first, longer than Reactive takes to close the market, so the
          snipe is refunded.
        </p>
        <div className="card">
          <SniperCompare />
        </div>
      </section>

      <section className="l-section">
        <h2>What one second buys</h2>
        <p className="ink2 narrow">
          The order delay has to outlast the slowest loop. With Omni's ~1 s blocks that's a few seconds, short enough that honest traders
          barely notice. On the old 7 s blocks it would be most of a minute.
        </p>
        <div className="card">
          <DelayNeeded />
        </div>
      </section>

      <section className="l-cta">
        <h2>Open a market, fire the answer, watch it close.</h2>
        <Link to="/app" className="btn primary lg">
          Open the app
        </Link>
      </section>

      <footer className="l-foot muted">
        Lastcall · Reactive Omni Buildathon · testnet only, test tokens with no value
      </footer>
    </div>
  );
}

import { runs } from "../lib/stats";
function runsTxs() {
  const r = runs.find((x) => x.txs?.reactive);
  return r?.txs;
}
