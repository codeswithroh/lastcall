import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ChainDot, Empty, I, Skeleton } from "../components/viz";
import { CHAINS, txUrl, type ChainKey } from "../lib/chain";
import { marketTitle, useMarkets, type Market } from "../lib/markets";
import { loadReplay, type REvent, type Replay } from "../lib/replay";
import { runs } from "../lib/stats";
import { useAutopilotIds } from "../lib/autopilot";

const LANES: ChainKey[] = ["base", "lasna", "uni"];
const SPEEDS = [0.25, 0.5, 1] as const;
const fmtOff = (s: number) => `${s < 0 ? "−" : "+"}${Math.abs(s).toFixed(1)} s`;

export default function ReplayPage() {
  const { id } = useParams();
  return id ? <Theater id={Number(id)} /> : <ReplayIndex />;
}

/* ================================================================== index */

function ReplayIndex() {
  const { markets, error } = useMarkets();
  const auto = useAutopilotIds();
  const snipes = useMemo(() => new Map(runs.filter((r) => r.snipe).map((r) => [r.marketId, r])), []);
  const resolved = (markets ?? []).filter((m) => m.status === "Resolved");
  const featured = [
    resolved.find((m) => snipes.get(m.id)?.snipe?.outcome === "refunded"),
    resolved.find((m) => snipes.get(m.id)?.snipe?.outcome === "filled"),
    resolved.find((m) => auto.has(m.id) && m.outcome === "YES"),
    resolved.find((m) => m.outcome === "NO"),
  ].filter((m): m is Market => !!m);
  const why = (m: Market) => {
    const s = snipes.get(m.id)?.snipe;
    if (s?.outcome === "refunded") return { chip: "yes", text: "Sniper refunded" };
    if (s?.outcome === "filled") return { chip: "no", text: "Instant market: sniper paid" };
    if (auto.has(m.id)) return { chip: "ghost", text: "Autopilot round" };
    return m.outcome === "NO" ? { chip: "ghost", text: "Closed NO by Cron" } : { chip: "ghost", text: "Closed YES" };
  };

  if (error && !markets) return <div className="page"><Empty icon="x" text={error} /></div>;
  return (
    <div className="page">
      <section className="grid g-4 rp-feat">
        {markets === null
          ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} h={132} />)
          : featured.map((m) => {
              const w = why(m);
              return (
                <Link key={m.id} to={`/app/replay/${m.id}`} className="card rp-pick">
                  <span className="rp-play">
                    <I n="play" s={16} />
                  </span>
                  <span className={`chip ${w.chip}`}>{w.text}</span>
                  <b>{marketTitle(m)}</b>
                  <span className="muted mono">#{m.id} · {m.outcome}</span>
                </Link>
              );
            })}
      </section>
      <section className="card">
        <div className="card-head">
          <h3>Every closed market</h3>
          <span className="muted">{resolved.length} closes</span>
        </div>
        {markets === null ? (
          <Skeleton h={44} n={6} />
        ) : !resolved.length ? (
          <Empty icon="play" text="No market has closed yet." />
        ) : (
          <div className="rp-list">
            {resolved.slice(0, 60).map((m) => {
              const w = why(m);
              return (
                <Link key={m.id} to={`/app/replay/${m.id}`} className="rp-row">
                  <span className="mono muted">#{m.id}</span>
                  <span className="rp-row-q">{marketTitle(m)}</span>
                  <span className={`chip ${w.chip} hide-sm`}>{w.text}</span>
                  <span className={`chip ${m.outcome === "YES" ? "yes" : "no"}`}>{m.outcome}</span>
                  <I n="play" s={14} />
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

/* ================================================================== theater */

function Theater({ id }: { id: number }) {
  const [params, setParams] = useSearchParams();
  const [rp, setRp] = useState<Replay | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pos, setPos] = useState(0); // seconds on the replay clock
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(() => {
    const s = Number(params.get("speed"));
    return (SPEEDS as readonly number[]).includes(s) ? s : 0.5;
  });
  const [copied, setCopied] = useState(false);
  const [stepText, setStepText] = useState("Reading the market on Unichain");
  const raf = useRef<number>(0);

  useEffect(() => {
    let on = true;
    setRp(null);
    setErr(null);
    loadReplay(id, (t) => on && setStepText(t))
      .then((r) => {
        if (!on) return;
        setRp(r);
        const t = params.get("t");
        if (t !== null && Number.isFinite(Number(t))) {
          setPos(Math.min(r.end, Math.max(r.start, r.zero + Number(t))));
        } else {
          setPos(r.start);
          setPlaying(true);
        }
      })
      .catch((e) => on && setErr((e as Error).message.split("\n")[0]));
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (!playing || !rp) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setPos((p) => {
        const n = p + dt * speed;
        if (n >= rp.end) {
          setPlaying(false);
          return rp.end;
        }
        return n;
      });
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, speed, rp]);

  const remember = useCallback(
    (p: number, s = speed) => {
      if (!rp) return;
      setParams({ t: (p - rp.zero).toFixed(1), speed: String(s) }, { replace: true });
    },
    [rp, speed, setParams],
  );

  const toggle = useCallback(() => {
    if (!rp) return;
    if (playing) {
      setPlaying(false);
      remember(pos);
    } else {
      if (pos >= rp.end - 0.05) setPos(rp.start);
      setPlaying(true);
    }
  }, [rp, playing, pos, remember]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!rp || (e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.code === "Space") {
        e.preventDefault();
        toggle();
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        setPlaying(false);
        setPos((p) => Math.min(rp.end, Math.max(rp.start, p + (e.key === "ArrowRight" ? 0.5 : -0.5))));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rp, toggle]);

  if (err)
    return (
      <div className="page">
        <BackLink />
        <section className="card">
          <Empty icon="x" text={err} action={<Link to={`/app/markets/${id}`} className="btn sm">Open market #{id}</Link>} />
        </section>
      </div>
    );
  if (!rp)
    return (
      <div className="page">
        <BackLink />
        <section className="card rp-stage">
          <div className="rp-loading">
            <span className="mono muted">Market #{id}: {stepText}…</span>
          </div>
          <Skeleton h={228} />
        </section>
      </div>
    );

  const span = rp.end - rp.start;
  const x = (t: number) => `${((t - rp.start) / span) * 100}%`;
  const xn = (t: number) => ((t - rp.start) / span) * 100;
  const seen = rp.events.filter((e) => e.t <= pos);
  const latest = seen[seen.length - 1];
  const m = rp.market;
  const yes = rp.events.some((e) => e.kind === "answer");
  const evOf = (k: string) => rp.events.find((e) => e.kind === k);
  const answer = evOf("answer") ?? evOf("deadline");
  const react = evOf("react") ?? evOf("cron");
  const close = evOf("close")!;
  const queued = rp.events.filter((e) => e.kind === "queued");
  const refunded = rp.events.filter((e) => e.kind === "refunded").length;
  const filled = rp.events.filter((e) => e.kind === "filled").length;
  const prog = (a?: REvent, b?: REvent) => (a && b ? Math.max(0, Math.min(1, (pos - a.t) / Math.max(0.01, b.t - a.t))) : 0);
  const Y: Record<ChainKey, number> = { base: 100 / 6, lasna: 50, uni: 500 / 6 };
  const blockAt = (lane: ChainKey) => {
    const ts = rp.ticks.filter((t) => t.lane === lane && t.ts <= pos);
    return ts.length ? ts[ts.length - 1].block : undefined;
  };
  const laneLatest = (lane: ChainKey) => [...seen].reverse().find((e) => e.lane === lane);
  const share = () => {
    const url = `${location.origin}${location.pathname}?t=${(pos - rp.zero).toFixed(1)}&speed=${speed}`;
    navigator.clipboard?.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
    remember(pos);
  };

  return (
    <div className="page">
      <BackLink />
      <section className="card rp-stage">
        <div className="card-head rp-head">
          <div className="rp-title">
            <h3>{marketTitle(m)}</h3>
            <span className="muted mono">market #{m.id} · {m.orderDelay ? `${m.orderDelay} s order delay` : "no order delay"}</span>
          </div>
          <span className="ap-head-chips">
            <span className={`chip ${m.outcome === "YES" ? "yes" : "no"}`}>{m.outcome}</span>
            <Link to={`/app/markets/${m.id}/verify`} className="btn sm">
              <I n="proof" s={14} /> Verify
            </Link>
            <button className="btn sm" onClick={share} title="Copy a link to this moment">
              <I n={copied ? "check" : "copy"} s={14} /> {copied ? "Copied" : "Share"}
            </button>
          </span>
        </div>

        <div className="rp-clock">
          <div className="rp-time">
            <b className="mono">{fmtOff(pos - rp.zero)}</b>
            <span>{yes ? "from the answer on Base" : "from the deadline"}</span>
          </div>
          <div className={`rp-now k-${latest?.kind ?? "none"}`} key={latest?.key ?? "none"}>
            {latest ? (
              <>
                <ChainDot k={latest.lane} />
                <div>
                  <b>{latest.title}</b>
                  <span>{latest.detail}</span>
                </div>
              </>
            ) : (
              <div>
                <b>{yes ? "Market open. The answer isn't on-chain yet." : "Market open. Deadline approaching."}</b>
                <span>{queued.length ? `${queued.length} order${queued.length > 1 ? "s" : ""} about to arrive` : "Watching Base"}</span>
              </div>
            )}
          </div>
        </div>

        <div className="rp-lanes">
          {LANES.map((lane) => {
            const le = laneLatest(lane);
            const b = blockAt(lane);
            return (
              <div key={lane} className="rp-lh" style={{ ["--c" as string]: CHAINS[lane].color }}>
                <span className="rp-lname">
                  <ChainDot k={lane} /> {CHAINS[lane].short}
                </span>
                <span className="mono rp-blk">{b ? `#${b.toLocaleString("en-US")}` : "…"}</span>
                <span className="rp-lev">{le ? le.title : lane === "base" ? (yes ? "waiting" : "no answer") : "idle"}</span>
              </div>
            );
          })}
          <div className="rp-tracks">
            {LANES.map((lane) => (
              <div key={lane} className="rp-track" style={{ ["--c" as string]: CHAINS[lane].color }}>
                {rp.ticks
                  .filter((t) => t.lane === lane)
                  .map((t) => (
                    <i key={t.block} className={`rp-tick ${t.ts <= pos ? "on" : ""}`} style={{ left: x(t.ts) }} />
                  ))}
                {lane === "uni" &&
                  rp.ghosts.map((g) => (
                    <span key={g.orderId} className={`rp-ghost ${g.at <= pos ? "on" : ""} ${g.refunded ? "dead" : ""}`} style={{ left: x(g.at) }} title={`Order #${g.orderId} would fill here`}>
                      {g.refunded ? <I n="x" s={10} /> : null}
                    </span>
                  ))}
                {rp.events
                  .filter((e) => e.lane === lane)
                  .map((e) => (
                    <a
                      key={e.key}
                      href={e.tx ? txUrl(lane, e.tx) : undefined}
                      target="_blank"
                      rel="noreferrer"
                      className={`rp-ev k-${e.kind} ${e.t <= pos ? "on" : ""} ${e.t <= pos && pos - e.t < 0.8 ? "now" : ""}`}
                      style={{ left: x(e.t) }}
                      title={`${e.title} · ${fmtOff(e.t - rp.zero)}${e.block ? ` · block ${e.block}` : ""}`}
                    >
                      <i />
                    </a>
                  ))}
              </div>
            ))}
            <svg className="rp-wires" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
              {answer && react && answer.lane !== react.lane && <Wire x1={xn(answer.t)} y1={Y[answer.lane]} x2={xn(react.t)} y2={Y.lasna} p={prog(answer, react)} cls="w1" />}
              {react && <Wire x1={xn(react.t)} y1={Y.lasna} x2={xn(close.t)} y2={Y.uni} p={prog(react, close)} cls="w2" />}
              {rp.ghosts.map((g) => {
                const q = queued.find((e) => e.orderId === g.orderId);
                if (!q) return null;
                const p = Math.max(0, Math.min(1, (pos - q.t) / Math.max(0.01, g.at - q.t)));
                return <Wire key={g.orderId} x1={xn(q.t)} y1={Y.uni + 9} x2={xn(g.at)} y2={Y.uni + 9} p={p} cls={`w3 ${g.refunded && pos >= close.t ? "dead" : ""}`} />;
              })}
            </svg>
            <span className="rp-head-line" style={{ left: x(pos) }} />
          </div>
        </div>

        <div className="rp-ctl">
          <button className="btn primary rp-pp" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
            <I n={playing ? "pause" : pos >= rp.end - 0.05 ? "undo" : "play"} s={16} />
          </button>
          <input
            type="range"
            className="rp-scrub"
            min={rp.start}
            max={rp.end}
            step={0.01}
            value={pos}
            onChange={(e) => {
              setPlaying(false);
              setPos(Number(e.target.value));
            }}
            onPointerUp={() => remember(pos)}
            aria-label="Scrub"
          />
          <div className="seg sm rp-speed">
            {SPEEDS.map((s) => (
              <button
                key={s}
                className={speed === s ? "on" : ""}
                onClick={() => {
                  setSpeed(s);
                  remember(pos, s);
                }}
              >
                {s}×
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="grid g-8-4">
        <div className="card">
          <div className="card-head">
            <h3>Every event, in order</h3>
            <span className="muted">block timestamps</span>
          </div>
          <ol className="rp-log">
            {rp.events.map((e) => (
              <li
                key={e.key}
                className={`${e.t <= pos ? "on" : ""} ${latest?.key === e.key ? "cur" : ""}`}
                style={{ ["--c" as string]: CHAINS[e.lane].color }}
                onClick={() => {
                  setPlaying(false);
                  setPos(e.t);
                  remember(e.t);
                }}
              >
                <span className="mono rp-off">{fmtOff(e.t - rp.zero)}</span>
                <ChainDot k={e.lane} />
                <span className="rp-lt">
                  <b>{e.title}</b>
                  <em>{e.detail}</em>
                </span>
                {e.tx ? (
                  <a className="mono txl" href={txUrl(e.lane, e.tx)} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()}>
                    {e.block ? `#${e.block}` : `${e.tx.slice(0, 6)}…`} <I n="ne" s={10} />
                  </a>
                ) : (
                  <span />
                )}
              </li>
            ))}
          </ol>
        </div>
        <aside className="card rp-sum">
          <h3>The race</h3>
          <div className="rp-big">
            <b className="mono">{yes ? (rp.closeS ?? "–") : close.ts - m.deadline}</b>
            <span>s</span>
          </div>
          <span className="muted">{yes ? "Answer on Base → market closed on Unichain" : "Deadline → closed NO on Unichain"}</span>
          <div className="rp-legs">
            {answer && react && (
              <div>
                <ChainDot k="lasna" /> {yes ? "Base → Lasna" : "Deadline → Cron"} <b className="mono">{Math.max(0, react.ts - answer.ts)} s</b>
              </div>
            )}
            {react && (
              <div>
                <ChainDot k="uni" /> Lasna → Unichain <b className="mono">{Math.max(0, close.ts - react.ts)} s</b>
              </div>
            )}
          </div>
          <div className="rp-orders">
            <div>
              <b className="mono">{queued.length}</b>
              <span>queued</span>
            </div>
            <div className="y">
              <b className="mono">{filled}</b>
              <span>filled</span>
            </div>
            <div className="n">
              <b className="mono">{refunded}</b>
              <span>refunded</span>
            </div>
          </div>
          <span className="foot-note">
            {refunded
              ? `An order sent before the close would have filled after it. The ${m.orderDelay} s delay let the close land first, so it got its money back.`
              : queued.length
                ? "Orders in this window filled before the close."
                : "No orders arrived around this close."}
          </span>
        </aside>
      </section>
    </div>
  );
}

function Wire({ x1, y1, x2, y2, p, cls }: { x1: number; y1: number; x2: number; y2: number; p: number; cls: string }) {
  if (p <= 0) return null;
  return <line x1={x1} y1={y1} x2={x1 + (x2 - x1) * p} y2={y1 + (y2 - y1) * p} className={cls} />;
}

function BackLink() {
  return (
    <Link to="/app/replay" className="back">
      <I n="left" s={14} /> Replays
    </Link>
  );
}
