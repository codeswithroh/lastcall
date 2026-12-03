import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { formatEther } from "viem";
import { runs, stats } from "../lib/stats";
import { useHeads } from "../lib/markets";
import { DEP, pub, txUrl } from "../lib/chain";
import { autopilotDeployed, useAutopilot } from "../lib/autopilot";
import "./landing.css";

const REPLAY_ID = runs.find((r) => r.snipe?.outcome === "refunded")?.marketId ?? 12;

const REPO = "https://github.com/codeswithroh/lastcall";
const JUDGE = `${REPO}/blob/main/JUDGE.md`;

/* What a market can resolve on. The hero cycles through these. */
const ANSWERS = [
  { phrase: "Chainlink prints", event: "AnswerUpdated", where: "price feed" },
  { phrase: "the vote passes", event: "ProposalExecuted", where: "governor" },
  { phrase: "the vault fills", event: "Deposit", where: "ERC-4626 vault" },
  { phrase: "the bridge mints", event: "Transfer", where: "bridged token" },
];

const instantLoss = stats.instant.lpLoss;
const guardedLoss = stats.guarded.lpLoss;
const legacyDelay = Math.ceil((stats.p99 + 6) * 1.25);

/* ---------------------------------------------------------------- hooks */

function useInView<T extends Element>(threshold = 0.25, once = true) {
  const ref = useRef<T>(null);
  const [inView, set] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          set(true);
          if (once) io.disconnect();
        } else if (!once) set(false);
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold, once]);
  return [ref, inView] as const;
}

function useTicker(ms: number, run = true) {
  const [n, set] = useState(0);
  useEffect(() => {
    if (!run) return;
    const t = setInterval(() => set((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [ms, run]);
  return n;
}

function useResolverFuel() {
  const [v, set] = useState<number>();
  useEffect(() => {
    if (!DEP) return;
    pub.lasna
      .getBalance({ address: DEP.lasna.resolver })
      .then((b) => set(Number(formatEther(b))))
      .catch(() => {});
  }, []);
  return v;
}

/* ---------------------------------------------------------------- bits */

const Bolt = () => (
  <svg viewBox="0 0 24 24" aria-hidden>
    <path d="M13.2 2 4.5 13.6h6.3L9.9 22l8.6-11.7h-6.3z" fill="currentColor" />
  </svg>
);
const Hash = () => (
  <svg viewBox="0 0 24 24" aria-hidden>
    <path d="M9 3 7 21M17 3l-2 18M4 8.5h17M3 15.5h17" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" fill="none" />
  </svg>
);
const Arrow = ({ dir = "ne" }: { dir?: "ne" | "l" | "r" }) => (
  <svg viewBox="0 0 24 24" aria-hidden className={`arr arr-${dir}`}>
    {dir === "ne" ? (
      <path d="M7 17 17 7M8.5 7H17v8.5" />
    ) : dir === "r" ? (
      <path d="M4 12h16M14 6l6 6-6 6" />
    ) : (
      <path d="M20 12H4M10 6l-6 6 6 6" />
    )}
  </svg>
);
const Mark = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="mark">
    <path d="M10 7v18h13" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    <circle cx="22.5" cy="10.5" r="3.4" fill="var(--accent)" />
  </svg>
);

function CountUp({ to, decimals = 0, prefix = "", suffix = "" }: { to: number; decimals?: number; prefix?: string; suffix?: string }) {
  const [ref, inView] = useInView<HTMLSpanElement>(0.6);
  const [v, set] = useState(0);
  useEffect(() => {
    if (!inView || !Number.isFinite(to)) return;
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 1400);
      set(to * (1 - Math.pow(1 - p, 4)));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [inView, to]);
  return (
    <span ref={ref} className="num">
      {prefix}
      {v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}
      {suffix}
    </span>
  );
}

/** Words light up as the paragraph scrolls through the viewport. */
function ScrollWords({ parts }: { parts: (string | ReactNode)[] }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const tokens: ReactNode[] = [];
  parts.forEach((p) => {
    if (typeof p === "string") p.split(/\s+/).filter(Boolean).forEach((w) => tokens.push(w));
    else tokens.push(p);
  });
  const [lit, setLit] = useState(0);
  useEffect(() => {
    const on = () => {
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const p = Math.min(1, Math.max(0, (vh * 0.82 - r.top) / (r.height + vh * 0.3)));
      setLit(Math.round(p * tokens.length * 1.15));
    };
    on();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
    };
  }, [tokens.length]);
  return (
    <p ref={ref} className="lx-words">
      {tokens.map((t, i) => (
        <span key={i} className={i < lit ? "w on" : "w"}>
          {t}{" "}
        </span>
      ))}
    </p>
  );
}

function SectionHead({ n, label }: { n: string; label: string }) {
  return (
    <div className="lx-shead">
      <span className="lx-idx">{n}</span>
      <span className="lx-tag">
        {label} <Mark size={14} /> Lastcall
      </span>
    </div>
  );
}

/* ---------------------------------------------------------------- hero */

function Hero({ lasnaHead }: { lasnaHead?: bigint }) {
  const [i, setI] = useState(0);
  const [hold, setHold] = useState(false);
  const tick = useTicker(3200, !hold);
  useEffect(() => {
    if (tick) setI((x) => (x + 1) % ANSWERS.length);
  }, [tick]);
  const go = (d: number) => {
    setHold(true);
    setI((x) => (x + d + ANSWERS.length) % ANSWERS.length);
  };
  const a = ANSWERS[i];

  return (
    <section className="lx-hero">
      <div className="hring side left" aria-hidden />
      <div className="hring center" aria-hidden>
        <div className="glow" />
      </div>
      <div className="hring side right" aria-hidden />

      <button className="lx-round nav-l" onClick={() => go(-1)} aria-label="Previous answer type">
        <Arrow dir="l" />
      </button>
      <button className="lx-round nav-r" onClick={() => go(1)} aria-label="Next answer type">
        <Arrow dir="r" />
      </button>

      <div className="lx-stats left">
        <div>
          <b>
            <CountUp to={stats.p50} suffix=" s" />
          </b>
          <span>Median time to close</span>
        </div>
        <hr />
        <div>
          <b>
            <CountUp to={stats.n} />/{stats.n + stats.failed}
          </b>
          <span>Live rounds closed</span>
        </div>
      </div>

      <div className="lx-hero-copy">
        <p className="lx-kicker rise" style={{ "--d": "0ms" } as CSSProperties}>
          Watching <em>{a.event}</em> on a {a.where}.
          <br />
          {lasnaHead ? `Lasna block ${lasnaHead.toLocaleString("en-US")}` : "Reactive Lasna testnet"}
        </p>
        <h1>
          <span className="line rise" style={{ "--d": "80ms" } as CSSProperties}>
            Markets that <i className="ic bolt"><Bolt /></i> <span className="hot">close</span>
          </span>
          <span className="line rise" style={{ "--d": "180ms" } as CSSProperties}>
            the second{" "}
            <span className="rot" aria-live="polite">
              {ANSWERS.map((x, k) => (
                <span key={x.phrase} className={k === i ? "rot-i on" : "rot-i"} aria-hidden={k !== i}>
                  <i className="ic hash"><Hash /></i> <span className="hot">{x.phrase.split(" ").slice(0, -1).join(" ")}</span>{" "}
                  {x.phrase.split(" ").slice(-1)}
                </span>
              ))}
            </span>
          </span>
        </h1>
        <Link to="/app" className="lx-round cta rise" style={{ "--d": "320ms" } as CSSProperties} aria-label="Open the app">
          <Arrow />
        </Link>
      </div>

      <div className="lx-stats right">
        <div>
          <b>
            <CountUp to={instantLoss} suffix=" tUSD" />
          </b>
          <span>Sniped from instant pools</span>
        </div>
        <hr />
        <div>
          <b>
            <CountUp to={guardedLoss} decimals={2} />
          </b>
          <span>Sniped from Lastcall pools</span>
        </div>
      </div>

      <div className="lx-dots" aria-hidden>
        {ANSWERS.map((_, k) => (
          <span key={k} className={k === i ? "on" : ""} />
        ))}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- loop strip */

const sample = runs.find((r) => r.delay === 0 && r.txs?.reactive) ?? runs[0];
const STAGES = [
  {
    chain: "Base Sepolia",
    title: "The answer lands",
    text: `AnswerUpdated in block ${sample?.blocks?.origin?.toLocaleString("en-US") ?? ""}. Nobody tells the market.`,
    href: txUrl("base", sample?.txs?.origin),
  },
  {
    chain: "Reactive Lasna",
    title: "react() checks the rule",
    text: `Same second. Price ≥ threshold, so it requests resolve(YES) on Unichain.`,
    href: txUrl("lasna", sample?.txs?.reactive),
  },
  {
    chain: "Unichain Sepolia",
    title: "Trading stops",
    text: `${stats.legs.toCallback} s later. Payouts go to Gnosis CTF, queued orders are refunded.`,
    href: txUrl("uni", sample?.txs?.callback),
  },
];

function LoopStrip() {
  const [ref, inView] = useInView<HTMLDivElement>(0.4, false);
  const [hover, setHover] = useState<number | null>(null);
  const tick = useTicker(2600, inView && hover === null);
  const active = hover ?? tick % STAGES.length;
  return (
    <div className="lx-strip" ref={ref}>
      {STAGES.map((s, k) => (
        <a
          key={k}
          href={s.href}
          target="_blank"
          rel="noreferrer"
          className={k === active ? "stage on" : "stage"}
          onMouseEnter={() => setHover(k)}
          onMouseLeave={() => setHover(null)}
          onFocus={() => setHover(k)}
          onBlur={() => setHover(null)}
        >
          <span className="pips">
            {STAGES.map((_, j) => (
              <span key={j} className={j === k ? "pip me" : "pip"}>
                {j === k ? j + 1 : ""}
              </span>
            ))}
          </span>
          <span className="stage-body">
            <span className="stage-chain">{s.chain}</span>
            <span className="stage-title">{s.title}</span>
            <span className="stage-text">{s.text}</span>
          </span>
          <span className="stage-go">
            <Arrow />
          </span>
          {k === active && <span className="stage-bar" key={`${tick}-${hover}`} />}
        </a>
      ))}
      <a className="lx-chains" href={JUDGE} target="_blank" rel="noreferrer" title="Every round, with tx links">
        <span className="cdot" style={{ background: "var(--c-base)" }}>B</span>
        <span className="cdot" style={{ background: "var(--c-reactive)" }}>R</span>
        <span className="cdot" style={{ background: "var(--c-uni)" }}>U</span>
        <Arrow />
      </a>
    </div>
  );
}

/* ---------------------------------------------------------------- feature cards */

function WatchCard() {
  const row1 = ["AnswerUpdated", "ProposalExecuted", "Deposit", "Transfer", "Swap", "RoundEnded"];
  const row2 = ["Chainlink", "Governor", "ERC-4626", "Bridge", "Uniswap v4", "Any contract"];
  return (
    <div className="art art-watch">
      <div className="art-circle" />
      <div className="art-mark">
        <Mark size={52} />
      </div>
      <div className="scan" />
      {[row1, row2].map((row, r) => (
        <div key={r} className={`marq ${r ? "rev" : ""}`}>
          <div className="marq-in">
            {[...row, ...row].map((x, k) => (
              <span key={k} className={(k + r) % 3 === 0 ? "pill hot" : "pill"}>
                {x}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function DelayCard() {
  const [ref, inView] = useInView<HTMLDivElement>(0.3, false);
  const t = (useTicker(100, inView) % 75) * 100; // 0..7400 ms
  const p = Math.min(1, t / 5000);
  const answerAt = 2000;
  const left = Math.max(0, 5 - t / 1000);
  const phase = t < answerAt ? 0 : t < 5000 ? 1 : 2;
  const C = 2 * Math.PI * 62;
  return (
    <div className="art art-delay" ref={ref}>
      <svg viewBox="0 0 160 160" className="dial">
        <circle cx="80" cy="80" r="62" className="track" />
        <circle cx="80" cy="80" r="62" className="prog" strokeDasharray={C} strokeDashoffset={C * (1 - p)} />
        <g transform={`rotate(${(answerAt / 5000) * 360 - 90} 80 80)`}>
          <circle cx="142" cy="80" r={phase >= 1 ? 6 : 4} className={phase >= 1 ? "ans on" : "ans"} />
        </g>
      </svg>
      <div className="dial-mid">
        <b>{left.toFixed(1)}</b>
        <span>s until fill</span>
      </div>
      <div className={`order-chip p${phase}`}>
        {phase === 0 && "Buy YES · 50 tUSD · queued"}
        {phase === 1 && (
          <>
            <i className="ic bolt"><Bolt /></i> Answer landed, market closed
          </>
        )}
        {phase === 2 && "Refunded. Pool untouched."}
      </div>
    </div>
  );
}

function CloseCard() {
  const text = "resolve(YES) · reportPayouts · redeem · Cron NO at deadline · retry in 45 s · ";
  return (
    <div className="art art-close">
      <svg viewBox="0 0 200 200" className="spin">
        <defs>
          <path id="lx-circ" d="M100,100 m-72,0 a72,72 0 1,1 144,0 a72,72 0 1,1 -144,0" />
        </defs>
        <text>
          <textPath href="#lx-circ">{text}</textPath>
        </text>
      </svg>
      <div className="art-mark small">
        <Mark size={40} />
      </div>
      {["YES", "NO", "Cron", "Receipt", "Retry"].map((x, k) => (
        <span key={x} className={`float f${k}`}>
          {x}
        </span>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- proof */

function RunsRail() {
  const track = useRef<HTMLDivElement>(null);
  const [wrap, inView] = useInView<HTMLDivElement>(0.3, false);
  const [touched, setTouched] = useState(false);
  const tick = useTicker(1700, inView && !touched);
  const [active, setActive] = useState(0);
  useEffect(() => {
    if (touched || !tick) return;
    const n = tick % runs.length;
    setActive(n);
    const el = track.current?.children[n] as HTMLElement | undefined;
    if (el && track.current) track.current.scrollTo({ left: el.offsetLeft - track.current.clientWidth / 2 + el.clientWidth / 2, behavior: "smooth" });
  }, [tick, touched]);
  const by = (d: number) => {
    setTouched(true);
    track.current?.scrollBy({ left: d * track.current.clientWidth * 0.7, behavior: "smooth" });
  };
  return (
    <div className="lx-rail" ref={wrap}>
      <button className="lx-round" onClick={() => by(-1)} aria-label="Scroll back">
        <Arrow dir="l" />
      </button>
      <div className="rail-track" ref={track} onPointerDown={() => setTouched(true)} onWheel={() => setTouched(true)}>
        {runs.map((r, k) => {
          const inst = r.delay === 0;
          return (
            <a
              key={k}
              className={`run ${k === active ? "on" : ""} ${inst ? "inst" : "guard"}`}
              href={txUrl("uni", r.txs?.callback)}
              target="_blank"
              rel="noreferrer"
              onMouseEnter={() => {
                setTouched(true);
                setActive(k);
              }}
            >
              <span className="run-id">market {r.marketId}</span>
              <b>{r.latency!.chainLoopS}s</b>
              <span className="run-out">{inst ? `−${((r.snipe?.lpLoss ?? 0) / 1e6).toFixed(2)} tUSD` : r.snipe?.outcome}</span>
              <span className="run-kind">{inst ? "instant" : `${r.delay}s delay`}</span>
              <span className="run-go">
                <Arrow />
              </span>
            </a>
          );
        })}
      </div>
      <button className="lx-round" onClick={() => by(1)} aria-label="Scroll forward">
        <Arrow dir="r" />
      </button>
    </div>
  );
}

function LossBars() {
  const [ref, inView] = useInView<HTMLDivElement>(0.4);
  const max = Math.max(instantLoss, 1);
  return (
    <div className={`lx-bars ${inView ? "in" : ""}`} ref={ref}>
      <div className="bar-row">
        <span className="bar-label">Instant market · {stats.instant.filled}/{stats.instant.rounds} snipes filled</span>
        <div className="lbar">
          <i style={{ "--w": `${(instantLoss / max) * 100}%` } as CSSProperties} />
        </div>
        <b>{instantLoss.toFixed(2)} tUSD</b>
      </div>
      <div className="bar-row">
        <span className="bar-label">Lastcall market · {stats.guarded.refunded}/{stats.guarded.rounds} snipes refunded</span>
        <div className="lbar hot">
          <i style={{ "--w": `${Math.max(0.6, (guardedLoss / max) * 100)}%` } as CSSProperties} />
        </div>
        <b>{guardedLoss.toFixed(2)} tUSD</b>
      </div>
    </div>
  );
}

function Seconds() {
  const [ref, inView] = useInView<HTMLDivElement>(0.4);
  const scale = Math.max(legacyDelay + 2, 14);
  const rows = [
    { name: "Reactive Omni", sub: "~1 s blocks", close: stats.p99, delay: 5, hot: true },
    { name: "Before Omni", sub: "~7 s blocks", close: stats.p99 + 6, delay: legacyDelay, hot: false },
  ];
  return (
    <div className={`lx-secs ${inView ? "in" : ""}`} ref={ref}>
      <div className="secs-axis">
        {Array.from({ length: scale / 2 + 1 }, (_, k) => (
          <span key={k} style={{ left: `${((k * 2) / scale) * 100}%` }}>
            {k * 2}s
          </span>
        ))}
      </div>
      {rows.map((r) => (
        <div key={r.name} className={`secs-row ${r.hot ? "hot" : ""}`}>
          <div className="secs-name">
            <b>{r.name}</b>
            <span>{r.sub}</span>
          </div>
          <div className="secs-track">
            <i className="close" style={{ "--w": `${(r.close / scale) * 100}%` } as CSSProperties}>
              <em>slowest close {r.close} s</em>
            </i>
            <i className="delay" style={{ left: `${(r.delay / scale) * 100}%` }}>
              <em>orders wait {r.delay} s</em>
            </i>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- page */

export default function Landing() {
  const heads = useHeads(4000);
  const fuel = useResolverFuel();
  useEffect(() => {
    document.body.classList.add("lx-body");
    return () => document.body.classList.remove("lx-body");
  }, []);

  return (
    <div className="lx">
      <header className="lx-nav">
        <Link to="/" className="nbox brand">
          <Mark size={18} /> Lastcall
        </Link>
        <nav className="nbox links">
          <a href="#why">Why</a>
          <a href="#how">How it closes</a>
          <a href="#proof">Proof</a>
          <a href={REPO} target="_blank" rel="noreferrer">
            Code
          </a>
        </nav>
        <span className="nbox live">
          <span className="pulse" /> {heads.lasna ? `Lasna #${heads.lasna.toLocaleString("en-US")}` : "Connecting…"}
        </span>
        <Link to="/app" className="nbox open">
          Open app <Arrow />
        </Link>
      </header>

      <Hero lasnaHead={heads.lasna} />
      <LoopStrip />

      <section className="lx-sec" id="why">
        <SectionHead n="01" label="Why it exists" />
        <ScrollWords
          parts={[
            "Every prediction market has a gap",
            <span className="badge">
              <Bolt />
            </span>,
            "between the answer existing and the market knowing. Bots trade in that gap. In",
            <span className="badge txt">{stats.instant.rounds} rounds</span>,
            "a sniper took",
            <span className="badge txt">{instantLoss.toFixed(0)} tUSD</span>,
            "from LPs on instant markets. On Lastcall it took nothing.",
          ]}
        />
      </section>

      <section className="lx-sec" id="how">
        <SectionHead n="02" label="How it closes" />
        <div className="lx-cards">
          <article className="fcard">
            <WatchCard />
            <h3>Watches the answer, wherever it is</h3>
            <p>A market names one event on Base: contract, field, threshold. The resolver subscribes the moment the market opens.</p>
          </article>
          <article className="fcard mid">
            <Link to="/app/race" className="lx-pill">
              Try it in the Race lab <span className="pill-dot"><Arrow /></span>
            </Link>
            <DelayCard />
            <h3>Every order waits 5 seconds</h3>
            <p>Our slowest close took {stats.p99} s. If the answer beats your order, you get your money back, not a stale price.</p>
          </article>
          <article className="fcard">
            <CloseCard />
            <h3>Closes itself</h3>
            <p>No resolver bot, no admin key. Reactive's Cron resolves NO at the deadline and re-sends any close it can't confirm.</p>
          </article>
        </div>
      </section>

      {autopilotDeployed && <AutopilotSection />}

      <section className="lx-sec" id="proof">
        <SectionHead n="04" label="Proof" />
        <h2 className="lx-h2">
          {stats.n} live rounds on testnet. <span className="dim">Each circle is one. Click it for the transaction.</span>
        </h2>
        <RunsRail />
        <LossBars />
        <div className="lx-pct">
          {[
            ["p50", stats.p50],
            ["p90", stats.p90],
            ["p99", stats.p99],
          ].map(([k, v]) => (
            <span key={k as string}>
              <em>{k}</em> {v} s
            </span>
          ))}
          <span>
            <em>failed</em> {stats.failed}
          </span>
          <Link to={`/app/replay/${REPLAY_ID}`} className="lx-replay">
            Replay a snipe, block by block <Arrow />
          </Link>
          <a href={JUDGE} target="_blank" rel="noreferrer">
            Full table with every tx <Arrow />
          </a>
        </div>
      </section>

      <section className="lx-sec">
        <SectionHead n="05" label="Why Omni" />
        <h2 className="lx-h2">
          The delay has to outlast the close. <span className="dim">One-second blocks are what make 5 s enough.</span>
        </h2>
        <Seconds />
      </section>

      <section className="lx-end">
        <div className="end-copy">
          <h2>
            Push a price on Base.
            <br />
            <span className="dim">Watch the market on Unichain close.</span>
          </h2>
          <p>
            The Race lab moves the demo feed across a market's line and times each leg. Testnet only, the faucet gives you 1,000 tUSD.
          </p>
          <Link to="/app" className="lx-link">
            Or open the dashboard <Arrow />
          </Link>
        </div>
        <Link to="/app/race" className="end-orb">
          <span>Fire an answer</span>
          <Arrow />
        </Link>
      </section>

      <footer className="lx-foot">
        <div className="foot-brand">
          <Mark size={18} /> Lastcall
          <span>Built for the Reactive Omni Buildathon. Test tokens have no value.</span>
        </div>
        <div className="foot-heads">
          {(
            [
              ["Base", heads.base, "var(--c-base)"],
              ["Lasna", heads.lasna, "var(--c-reactive)"],
              ["Unichain", heads.uni, "var(--c-uni)"],
            ] as const
          ).map(([n, h, c]) => (
            <span key={n}>
              <i style={{ background: c }} /> {n} <b>{h ? h.toLocaleString("en-US") : "…"}</b>
            </span>
          ))}
          <span>
            Resolver fuel <b>{fuel !== undefined ? `${fuel.toFixed(1)} lREACT` : "…"}</b>
          </span>
        </div>
      </footer>
    </div>
  );
}

function AutopilotSection() {
  const { ap } = useAutopilot();
  return (
    <section className="lx-sec" id="autopilot">
      <SectionHead n="03" label="Autopilot" />
      <h2 className="lx-h2">
        Rounds open and close themselves. No server.{" "}
        <span className="dim">When a round closes, Lasna takes the next Chainlink ETH/USD print on Base and opens a new 12-hour round on Unichain.</span>
      </h2>
      <div className="lx-auto">
        <div>
          <b>{ap ? ap.rounds.length : "…"}</b>
          <span>rounds opened by Lasna</span>
        </div>
        <div>
          <b>{ap ? `${ap.openRounds}/${ap.maxOpen}` : "…"}</b>
          <span>live right now</span>
        </div>
        <div>
          <b>{ap ? ap.closed : "…"}</b>
          <span>closed and replaced</span>
        </div>
        <div>
          <b>{ap?.lastPrice ? `$${ap.lastPrice.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "…"}</b>
          <span>last Chainlink print</span>
        </div>
        <Link to="/app/autopilot" className="lx-pill">
          Watch the rounds <span className="pill-dot"><Arrow /></span>
        </Link>
      </div>
    </section>
  );
}
