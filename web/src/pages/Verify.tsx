import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ChainDot, Empty, I, LoopTrail, Ring, Skeleton } from "../components/viz";
import { addrUrl, CHAINS, DEP, txUrl } from "../lib/chain";
import { ANSWER_UPDATED, OPS, fetchMarket, resolutionTrail, type Market, type ResolutionTrail } from "../lib/markets";
import { verifyMarket, type Report } from "../lib/verify";

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const isBench = (m: Market) => !!DEP && m.spec.source.toLowerCase() === ((DEP.base as Record<string, string>).benchFeed ?? "").toLowerCase();
const title = (m: Market) =>
  isBench(m) ? `Benchmark round: ETH/USD ${OPS[m.spec.op]} $${(Number(m.spec.threshold) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 0 })}` : m.question;
const same = (a?: string, b?: string) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

function fieldName(i: number, topicCount: number) {
  if (i < topicCount) return i === 0 ? "topic0" : `topic${i}`;
  return `data[${i - topicCount}]`;
}

export default function VerifyPage() {
  const { id } = useParams();
  const [m, setM] = useState<Market | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rep, setRep] = useState<Report | null>(null);
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState(0);
  const [trail, setTrail] = useState<ResolutionTrail>();

  useEffect(() => {
    fetchMarket(Number(id)).then(setM).catch((e) => setErr((e as Error).message.split("\n")[0]));
  }, [id]);

  useEffect(() => {
    if (!m || m.status !== "Resolved") return;
    let on = true;
    setRunning(true);
    setRep(null);
    resolutionTrail(m).then((t) => on && setTrail(t)).catch(() => {});
    verifyMarket(m, (r) => on && setRep({ ...r, checks: [...r.checks] }))
      .catch((e) => on && setErr((e as Error).message.split("\n")[0]))
      .finally(() => on && setRunning(false));
    return () => {
      on = false;
    };
  }, [m, run]);

  if (err && !m) return <div className="page"><div className="notice err">RPC error: {err}</div></div>;
  if (!m)
    return (
      <div className="page">
        <Skeleton h={90} />
        <Skeleton h={360} />
      </div>
    );
  if (m.status !== "Resolved")
    return (
      <div className="page">
        <Link to={`/app/markets/${m.id}`} className="back">
          <I n="left" s={14} /> Market #{m.id}
        </Link>
        <div className="card">
          <Empty icon="proof" text="This market is still open. Verify unlocks once Reactive closes it." action={<Link to={`/app/markets/${m.id}`} className="btn sm">Back to market</Link>} />
        </div>
      </div>
    );

  const checks = rep?.checks ?? [];
  const decided = checks.filter((c) => c.ok !== null);
  const passed = checks.filter((c) => c.ok === true).length;
  const allOk = !running && decided.length > 0 && passed === decided.length;
  const anyBad = checks.some((c) => c.ok === false);
  const yes = m.outcome === "YES";
  const log = rep?.log;
  const price = m.spec.topic0 === ANSWER_UPDATED && m.spec.field === 1;
  const words = log ? [...log.topics, ...Array.from({ length: (log.data.length - 2) / 64 }, (_, i) => "0x" + log.data.slice(2 + i * 64, 66 + i * 64))] : [];
  const usedIdx = log ? (log.field >= 1 && log.field <= 3 ? log.field : log.field >= 4 ? log.topics.length + log.field - 4 : -1) : -1;

  return (
    <div className="page">
      <Link to={`/app/markets/${m.id}`} className="back">
        <I n="left" s={14} /> Market #{m.id}
      </Link>

      <section className="ticker vf-head">
        <div className="tk-main">
          <span className={`vf-seal ${running ? "run" : allOk ? "ok" : anyBad ? "bad" : ""}`}>
            <I n={running ? "clock" : allOk ? "check" : anyBad ? "x" : "proof"} s={20} />
          </span>
          <div>
            <h2>{title(m)}</h2>
            <span className="muted">
              Closed <b className={yes ? "y" : "n"}>{m.outcome}</b> · re-checked from raw chain data in your browser
            </span>
          </div>
        </div>
        <div className="vf-ring">
          <Ring value={passed} total={Math.max(decided.length, 1)} color={anyBad ? "var(--no)" : "var(--yes)"} label={running ? "checking" : "checks pass"} size={92} />
        </div>
      </section>

      <section className="grid g-7-5">
        <div className="card">
          <div className="card-head">
            <h3>{yes ? "Does the Base log really say YES?" : "Was there really no answer?"}</h3>
            <button className="btn sm" disabled={running} onClick={() => setRun((x) => x + 1)}>
              <I n="clock" s={14} /> {running ? "Checking…" : "Run again"}
            </button>
          </div>
          {!checks.length ? (
            <Skeleton h={44} n={6} />
          ) : (
            <ol className="vf-list">
              {checks.map((c, i) => (
                <li key={i} className={c.ok === true ? "ok" : c.ok === false ? "bad" : "wait"}>
                  <span className="vf-ico">
                    <I n={c.ok === true ? "check" : c.ok === false ? "x" : "clock"} s={14} />
                  </span>
                  <div className="vf-body">
                    <b>{c.label}</b>
                    {(c.got || c.want) && (
                      <span className="mono">
                        {c.got}
                        {c.want && !same(c.want, c.got) && <em> · want {c.want}</em>}
                      </span>
                    )}
                  </div>
                  {c.link && (
                    <a href={txUrl(c.link.chain, c.link.tx)} target="_blank" rel="noreferrer" className="vf-link" style={{ ["--c" as string]: CHAINS[c.link.chain].color }}>
                      <ChainDot k={c.link.chain} /> tx <I n="ne" s={11} />
                    </a>
                  )}
                </li>
              ))}
            </ol>
          )}
          {rep?.scan && (
            <div className="vf-scan">
              <div className="vf-scan-bar">
                <i style={{ width: `${(rep.scan.done / rep.scan.total) * 100}%` }} />
              </div>
              <span className="mono">
                {rep.scan.done.toLocaleString("en-US")} / {rep.scan.total.toLocaleString("en-US")} Base blocks · {rep.scan.logs} logs · {rep.scan.matches} matched
              </span>
            </div>
          )}
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h3>The loop</h3>
              <span className={`chip ${yes ? "yes" : "no"}`}>{m.outcome}</span>
            </div>
            <LoopTrail vertical legs={yes ? (trail?.legs ?? [undefined, undefined]) : [undefined, undefined]} txs={rep?.txs} live={3} />
          </div>
          <div className="card">
            <div className="card-head">
              <h3>The rule</h3>
              <a className="link-sm" href={addrUrl("base", m.spec.source)} target="_blank" rel="noreferrer">
                Source <I n="ne" s={11} />
              </a>
            </div>
            <dl className="vf-rule">
              <dt>Chain</dt>
              <dd>
                <ChainDot k="base" label />
              </dd>
              <dt>Contract</dt>
              <dd className="mono">{short(m.spec.source)}</dd>
              <dt>Field</dt>
              <dd className="mono">{m.spec.field === 0 ? "event exists" : m.spec.field <= 3 ? `topic${m.spec.field}` : `data[${m.spec.field - 4}]`}</dd>
              <dt>Wins YES if</dt>
              <dd className="mono hot">
                {OPS[m.spec.op]} {price ? `$${(Number(m.spec.threshold) / 1e8).toLocaleString("en-US")}` : m.spec.threshold.toString()}
              </dd>
              <dt>Deadline</dt>
              <dd className="mono">{new Date(m.deadline * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</dd>
            </dl>
          </div>
        </div>
      </section>

      {log && (
        <section className="card">
          <div className="card-head">
            <h3>The raw log</h3>
            <span className="muted mono">
              Base block {log.block.toLocaleString("en-US")} · log #{log.logIndex}
            </span>
          </div>
          <div className="vf-words">
            {words.map((w, i) => (
              <div key={i} className={`vf-word ${i === usedIdx ? "used" : ""} ${i === 0 ? "sig" : ""}`}>
                <span className="vf-wk">{fieldName(i, log.topics.length)}</span>
                <code className="mono">{w}</code>
                {i === usedIdx && (
                  <span className="vf-wv mono">
                    = {price ? `$${(Number(BigInt.asIntN(256, BigInt(w))) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 2 })}` : BigInt.asIntN(256, BigInt(w)).toString()}
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      {err && <div className="notice err">{err}</div>}
    </div>
  );
}
