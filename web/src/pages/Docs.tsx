import { useState } from "react";
import { Link } from "react-router-dom";
import { ChainDot, I } from "../components/viz";
import { CHAINS, DEP, addrUrl, type ChainKey } from "../lib/chain";

const REPO = "https://github.com/codeswithroh/lastcall";

function Code({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="dc-code">
      <pre className="mono">{children}</pre>
      <button
        className="icon-btn"
        title="Copy"
        onClick={() =>
          navigator.clipboard?.writeText(children).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          })
        }
      >
        <I n={copied ? "check" : "copy"} s={14} />
      </button>
    </div>
  );
}

const STEPS: { k: ChainKey; t: string; d: string }[] = [
  { k: "uni", t: "Open", d: "createMarket stores one rule: chain, contract, event, field, comparison, threshold." },
  { k: "lasna", t: "Subscribe", d: "The resolver sees MarketCreated and subscribes to that exact event from react()." },
  { k: "base", t: "Answer", d: "The first matching log before the deadline lands on Base." },
  { k: "lasna", t: "Decide", d: "react() runs the rule and requests one callback. Cron reports NO after the deadline." },
  { k: "uni", t: "Close", d: "The hub resolves, reports CTF payouts and refunds any order that came after the answer." },
];

export default function DocsPage() {
  const contracts = DEP
    ? ([
        ["LastcallHub", "uni", DEP.unichain.hub],
        ["LastcallResolver", "lasna", DEP.lasna.resolver],
        ["LastcallAutopilot", "lasna", DEP.lasna.autopilot],
        ["AutopilotMaker", "uni", DEP.unichain.autopilotMaker],
        ["ConditionalTokens", "uni", DEP.unichain.ctf],
        ["TestUSD (tUSD)", "uni", DEP.unichain.tusd],
        ["Chainlink ETH/USD", "base", DEP.base.chainlinkEthUsd],
        ["DemoFeed", "base", DEP.base.demoFeed],
      ] as [string, ChainKey, string | undefined][]).filter((c) => c[2])
    : [];
  return (
    <div className="page">
      <section className="card">
        <div className="card-head">
          <h3>How a close works</h3>
          <Link to="/app/replay" className="link-sm">
            Watch one <I n="ne" s={12} />
          </Link>
        </div>
        <ol className="dc-steps">
          {STEPS.map((s, i) => (
            <li key={i} style={{ ["--c" as string]: CHAINS[s.k].color }}>
              <span className="dc-n mono">{i + 1}</span>
              <b>
                <ChainDot k={s.k} /> {s.t}
              </b>
              <span>{s.d}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="grid g-2">
        <div className="card">
          <div className="card-head">
            <h3>SDK</h3>
            <a className="link-sm" href={`${REPO}/tree/main/packages/sdk`} target="_blank" rel="noreferrer">
              packages/sdk <I n="ne" s={12} />
            </a>
          </div>
          <Code>{`pnpm add "github:codeswithroh/lastcall#main&path:/packages/sdk" viem`}</Code>
          <Code>{`import { createLastcall, priceAbove, TESTNET } from "@lastcall/sdk";

const lc = createLastcall({ wallet }); // wallet optional for reads
const { id } = await lc.createMarket({
  spec: priceAbove(TESTNET.base.chainlinkEthUsd, 4000),
  deadline: new Date(Date.now() + 6 * 3600_000),
  liquidity: 200, orderDelay: 5,
  question: "ETH/USD above $4,000 in 6 hours?",
});
await lc.buy(id, "YES", 10);
const check = await lc.explainResolution(12); // "verified"`}</Code>
        </div>
        <div className="card">
          <div className="card-head">
            <h3>MCP server</h3>
            <a className="link-sm" href={`${REPO}/tree/main/packages/mcp`} target="_blank" rel="noreferrer">
              packages/mcp <I n="ne" s={12} />
            </a>
          </div>
          <Code>{`claude mcp add lastcall -- bun /path/to/lastcall/packages/mcp/src/index.ts`}</Code>
          <div className="dc-tools">
            {["list_markets", "get_market", "quote", "explain_resolution"].map((t) => (
              <span key={t} className="chip ghost mono">
                {t}
              </span>
            ))}
            {["create_market", "buy", "settle_order"].map((t) => (
              <span key={t} className="chip hotchip mono" title="Needs LASTCALL_PRIVATE_KEY">
                {t}
              </span>
            ))}
          </div>
          <span className="foot-note">Orange tools appear when LASTCALL_PRIVATE_KEY is set. Each call is capped by LASTCALL_MAX_TUSD.</span>
        </div>
      </section>

      <section className="grid g-2">
        <div className="card">
          <h3>Rules</h3>
          <div className="dc-tbl">
            <span className="muted">field</span>
            <span>
              <b className="mono">0</b> event exists · <b className="mono">1–3</b> topic1–3 · <b className="mono">4+i</b> data word i
            </span>
            <span className="muted">op</span>
            <span className="mono">exists &gt; ≥ &lt; ≤ =</span>
            <span className="muted">topic1</span>
            <span>
              filter, or <b className="mono">0</b> for any
            </span>
            <span className="muted">deadline</span>
            <span>no match by then (+20 s grace) closes NO</span>
            <span className="muted">orderDelay</span>
            <span>seconds every order waits, max 60; 5 beats our 3 s p99</span>
          </div>
        </div>
        <div className="card">
          <h3>Embed a market</h3>
          <Code>{`<iframe src="https://lastcall-pink.vercel.app/embed/92"
  width="380" height="200"
  style="border:0;border-radius:16px"></iframe>`}</Code>
          <span className="foot-note">Live prices, countdown and outcome. Every market page has its own snippet.</span>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Contracts</h3>
          <a className="link-sm" href={`${REPO}/blob/main/JUDGE.md`} target="_blank" rel="noreferrer">
            JUDGE.md <I n="ne" s={12} />
          </a>
        </div>
        <div className="dc-contracts">
          {contracts.map(([n, k, a]) => (
            <a key={a} href={addrUrl(k, a)} target="_blank" rel="noreferrer" style={{ ["--c" as string]: CHAINS[k].color }}>
              <ChainDot k={k} />
              <span className="dc-cn">
                <b>{n}</b>
                <span className="mono">
                  {a!.slice(0, 8)}…{a!.slice(-6)}
                </span>
              </span>
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}
