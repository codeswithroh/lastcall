import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Mark } from "../components/viz";
import { fetchMarket, marketTitle, type Market } from "../lib/markets";
import "./embed.css";

const APP = "https://lastcall-pink.vercel.app";

/** Compact live market card for iframes: /embed/:id */
export default function Embed() {
  const id = Number(useParams().id);
  const [m, setM] = useState<Market | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now() / 1000);

  useEffect(() => {
    document.body.classList.add("em-body");
    let on = true;
    const load = () =>
      fetchMarket(id)
        .then((x) => on && (setM(x), setErr(null)))
        .catch((e) => on && !m && setErr((e as Error).message.split("\n")[0]));
    load();
    const t = setInterval(load, 8000);
    const c = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => {
      on = false;
      clearInterval(t);
      clearInterval(c);
      document.body.classList.remove("em-body");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const href = `${APP}/app/markets/${id}`;
  if (!Number.isFinite(id) || id < 1) return <div className="em em-msg">Unknown market</div>;
  if (err) return <div className="em em-msg">Couldn't load market #{id}</div>;
  if (!m)
    return (
      <div className="em">
        <div className="em-skel" />
        <div className="em-skel short" />
        <div className="em-skel bar" />
      </div>
    );

  const s = Math.max(0, Math.floor(m.deadline - now));
  const left = s > 86400 ? `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h` : s > 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}m ${s % 60}s`;
  const yes = Math.round(m.yesPrice * 100);
  return (
    <a className="em" href={m.status === "Resolved" ? `${APP}/app/replay/${id}` : href} target="_blank" rel="noreferrer">
      <div className="em-top">
        <span className="em-brand">
          <Mark size={14} /> Lastcall
        </span>
        {m.status === "Resolved" ? (
          <span className={`em-chip ${m.outcome === "YES" ? "y" : "n"}`}>Closed {m.outcome}</span>
        ) : m.status === "Closed" ? (
          <span className="em-chip">Closing</span>
        ) : (
          <span className="em-chip live">
            <i /> {left}
          </span>
        )}
      </div>
      <b className="em-q">{marketTitle(m)}</b>
      <div className="em-bar">
        <span className="y" style={{ flexGrow: Math.max(6, yes) }}>
          YES <em>{yes}¢</em>
        </span>
        <span className="n" style={{ flexGrow: Math.max(6, 100 - yes) }}>
          NO <em>{100 - yes}¢</em>
        </span>
      </div>
      <div className="em-foot">
        <span>
          <i className="d b" />
          <i className="d r" />
          <i className="d u" /> Closes itself via Reactive
        </span>
        <span>{m.status === "Resolved" ? "Watch the replay →" : "Trade →"}</span>
      </div>
    </a>
  );
}
