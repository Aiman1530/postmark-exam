import React, { useEffect, useMemo, useState } from "react";

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const listener = (e) => setReduced(e.matches);
    mq.addEventListener?.("change", listener);
    return () => mq.removeEventListener?.("change", listener);
  }, []);
  return reduced;
}

export function DependencyGraphView({ depGraph, selectedLetter, onSelectLetter }) {
  const [mode, setMode] = useState("both");
  if (!depGraph) return null;

  const { nodes, edges, cyclicSccs } = depGraph;
  const cyclicNodes = new Set(cyclicSccs.flatMap((s) => s.nodes));
  const w = 680;
  const h = 360;
  const cx = w / 2;
  const cy = h / 2;
  const r = 132;

  const positions = useMemo(() => {
    const map = {};
    nodes.forEach((n, i) => {
      const ang = (2 * Math.PI * i) / Math.max(1, nodes.length) - Math.PI / 2;
      map[n] = { x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) };
    });
    return map;
  }, [nodes]);

  return (
    <div className="graph-panel">
      <div className="graph-toolbar">
        <h3>Dependency & SCC Graph</h3>
        <div className="segmented" role="group" aria-label="Dependency view mode">
          {["both", "graph", "table"].map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {m === "both" ? "Split" : m === "graph" ? "Diagram" : "Table"}
            </button>
          ))}
        </div>
      </div>

      <p className="hint">
        Legend: solid arrow <code>(+)</code> positive dependency · dashed arrow{" "}
        <code>(−)</code> negative dependency · double border <code>◎</code>{" "}
        cyclic SCC. {cyclicSccs.length} cyclic SCC(s) found.
      </p>

      {(mode === "both" || mode === "graph") && (
        <div className="svg-wrap">
          <svg
            viewBox={`0 0 ${w} ${h}`}
            role="img"
            aria-label={`Dependency graph with ${nodes.length} letters and ${edges.length} rule edges`}
          >
            <defs>
              <marker
                id="dep-pos"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M0,0 L8,4 L0,8 Z" fill="#1f6e52" />
              </marker>
              <marker
                id="dep-neg"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M0,0 L8,4 L0,8 Z" fill="#a33b20" />
              </marker>
            </defs>
            {edges.map((e, i) => {
              const p1 = positions[e.from];
              const p2 = positions[e.to];
              if (!p1 || !p2) return null;
              const isSelf = e.from === e.to;
              const highlighted =
                selectedLetter &&
                (e.from === selectedLetter || e.to === selectedLetter);
              const color = e.sign === "positive" ? "#1f6e52" : "#a33b20";
              if (isSelf) {
                return (
                  <path
                    key={i}
                    d={`M ${p1.x - 10} ${p1.y - 18} C ${p1.x - 36} ${p1.y - 54}, ${p1.x + 36} ${p1.y - 54}, ${p1.x + 10} ${p1.y - 18}`}
                    fill="none"
                    stroke={color}
                    strokeWidth={highlighted ? 2.8 : 1.6}
                    strokeDasharray={e.sign === "negative" ? "6 4" : undefined}
                    markerEnd={`url(#dep-${e.sign === "positive" ? "pos" : "neg"})`}
                  >
                    <title>
                      {e.ruleId}: {e.expression} ({e.sign})
                    </title>
                  </path>
                );
              }
              const dx = p2.x - p1.x;
              const dy = p2.y - p1.y;
              const dist = Math.hypot(dx, dy) || 1;
              const off = 28;
              const x1 = p1.x + (dx / dist) * off;
              const y1 = p1.y + (dy / dist) * off;
              const x2 = p2.x - (dx / dist) * off;
              const y2 = p2.y - (dy / dist) * off;
              const mx = (x1 + x2) / 2 - (dy / dist) * (e.sign === "negative" ? 18 : -10);
              const my = (y1 + y2) / 2 + (dx / dist) * (e.sign === "negative" ? 18 : -10);
              return (
                <path
                  key={i}
                  d={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`}
                  fill="none"
                  stroke={color}
                  strokeWidth={highlighted ? 2.8 : 1.5}
                  strokeOpacity={selectedLetter && !highlighted ? 0.25 : 0.9}
                  strokeDasharray={e.sign === "negative" ? "6 4" : undefined}
                  markerEnd={`url(#dep-${e.sign === "positive" ? "pos" : "neg"})`}
                >
                  <title>
                    {e.ruleId}: {e.expression} ({e.sign})
                  </title>
                </path>
              );
            })}
            {nodes.map((n) => {
              const p = positions[n];
              const isCyclic = cyclicNodes.has(n);
              const isSel = selectedLetter === n;
              return (
                <g
                  key={n}
                  transform={`translate(${p.x},${p.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Letter ${n}${isCyclic ? ", in cyclic SCC" : ""}`}
                  aria-pressed={isSel}
                  onClick={() => onSelectLetter?.(n)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectLetter?.(n);
                    }
                  }}
                  style={{ cursor: "pointer" }}
                >
                  {isCyclic && (
                    <circle
                      r={27}
                      fill="none"
                      stroke="#b5833e"
                      strokeWidth="2"
                      strokeDasharray="4 2"
                    />
                  )}
                  <circle
                    r={22}
                    fill={isSel ? "#132a28" : "#fffdf7"}
                    stroke={isSel ? "#b5833e" : isCyclic ? "#a33b20" : "#132a28"}
                    strokeWidth={isSel ? 3 : 2}
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="10"
                    fontWeight="700"
                    fontFamily="ui-monospace, monospace"
                    fill={isSel ? "#fff" : "#132a28"}
                  >
                    {n}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {(mode === "both" || mode === "table") && (
        <div className="table-scroll">
          <table>
            <caption className="sr-only">Rule dependency edges</caption>
            <thead>
              <tr>
                <th>From</th>
                <th>To</th>
                <th>Polarity</th>
                <th>Rule</th>
                <th>Expression</th>
                <th>SCC</th>
              </tr>
            </thead>
            <tbody>
              {edges.map((e, i) => {
                const scc = cyclicSccs.find(
                  (s) => s.nodes.includes(e.from) && s.nodes.includes(e.to),
                );
                return (
                  <tr
                    key={i}
                    className={
                      selectedLetter &&
                      (e.from === selectedLetter || e.to === selectedLetter)
                        ? "row-highlight"
                        : ""
                    }
                  >
                    <td><code>{e.from}</code></td>
                    <td><code>{e.to}</code></td>
                    <td>
                      <span className={`pill ${e.sign === "positive" ? "pill-ok" : "pill-warn"}`}>
                        {e.sign === "positive" ? "+ Pos" : "− Neg"}
                      </span>
                    </td>
                    <td><code>{e.ruleId}</code></td>
                    <td><code>{e.expression}</code></td>
                    <td>{scc ? `◎ [${scc.nodes.join(", ")}]` : "Acyclic"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function StateGraphView({ run, letters }) {
  const reducedMotion = useReducedMotion();
  const [stepIdx, setStepIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mode, setMode] = useState("both");

  const highlightPath = useMemo(() => {
    if (!run) return [];
    if (run.witness?.path?.length) return run.witness.path;
    if (run.terminationRank?.longestRunPath?.length)
      return run.terminationRank.longestRunPath;
    return [run.start];
  }, [run]);

  useEffect(() => {
    setStepIdx(0);
    setPlaying(false);
  }, [run?.start]);

  useEffect(() => {
    if (!playing || reducedMotion || highlightPath.length <= 1) return;
    const id = setInterval(() => {
      setStepIdx((prev) => {
        if (prev + 1 >= highlightPath.length) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 900);
    return () => clearInterval(id);
  }, [playing, reducedMotion, highlightPath.length]);

  if (!run) return null;

  const activeWord = highlightPath[stepIdx] ?? run.start;
  const maxShow = Math.min(run.states.length, 24);
  const shownStates = run.states.slice(0, maxShow);
  const shownSet = new Set(shownStates);
  const cols = Math.max(2, Math.min(5, Math.ceil(Math.sqrt(maxShow))));
  const w = Math.max(540, cols * 138 + 60);
  const rows = Math.ceil(maxShow / cols);
  const h = Math.max(220, rows * 96 + 50);

  const pos = {};
  shownStates.forEach((st, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    pos[st] = { x: 84 + col * 132, y: 56 + row * 88 };
  });

  const alarmSet = new Set(run.alarms);
  const termSet = new Set(run.terminal);
  const badSet = new Set(run.badTerminals);

  return (
    <div className="graph-panel">
      <div className="graph-toolbar">
        <h3>
          Start #{run.startIndex} · <code>{run.start}</code>{" "}
          <span className={`pill ${run.accepted ? "pill-ok" : "pill-err"}`}>
            {run.accepted ? "✓ PASS" : "✕ REVIEW"}
          </span>
        </h3>
        <div className="segmented" role="group" aria-label="State view mode">
          {["both", "graph", "table"].map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {m === "both" ? "Split" : m === "graph" ? "Diagram" : "Table"}
            </button>
          ))}
        </div>
      </div>

      <div className="anim-bar">
        <button
          type="button"
          onClick={() => {
            if (stepIdx + 1 >= highlightPath.length) setStepIdx(0);
            setPlaying((p) => !p);
          }}
          disabled={reducedMotion || highlightPath.length <= 1}
          title={reducedMotion ? "Animation disabled by prefers-reduced-motion" : ""}
        >
          {playing ? "Pause" : "Play trace"}
        </button>
        <button
          type="button"
          onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
          disabled={stepIdx === 0}
        >
          Prev step
        </button>
        <button
          type="button"
          onClick={() =>
            setStepIdx((i) => Math.min(highlightPath.length - 1, i + 1))
          }
          disabled={stepIdx >= highlightPath.length - 1}
        >
          Next step
        </button>
        <span className="mono">
          Step {stepIdx}/{Math.max(0, highlightPath.length - 1)} ·{" "}
          <strong>{activeWord}</strong> (
          {letters
            .filter((_, i) => activeWord[i] === "1")
            .join(", ") || "empty"}
          )
        </span>
      </div>

      {run.witness && (
        <div className="witness-box" role="status">
          <strong>▲ Shortest failure witness ({run.witness.kind}):</strong>{" "}
          {run.witness.reason}
          <div className="mono small">
            {run.witness.path.join(" → ")} ({run.witness.steps} step
            {run.witness.steps === 1 ? "" : "s"})
          </div>
        </div>
      )}

      {!run.witness && run.terminationRank && (
        <div className="rank-box" role="status">
          <strong>✓ Termination rank:</strong> max run length{" "}
          <strong>{run.terminationRank.longestRunLength}</strong>
          <div className="mono small">
            {run.terminationRank.longestRunPath.join(" → ")}
          </div>
        </div>
      )}

      {(mode === "both" || mode === "graph") && (
        <div className="svg-wrap">
          <svg
            viewBox={`0 0 ${w} ${h}`}
            role="img"
            aria-label={`State graph starting at ${run.start} with ${run.states.length} reachable states`}
          >
            <defs>
              <marker
                id="st-arr"
                markerWidth="7"
                markerHeight="7"
                refX="6"
                refY="3.5"
                orient="auto"
              >
                <path d="M0,0 L7,3.5 L0,7 Z" fill="#52605d" />
              </marker>
            </defs>
            {run.edges
              .filter((e) => shownSet.has(e.from) && shownSet.has(e.to))
              .map((e, i) => {
                const p1 = pos[e.from];
                const p2 = pos[e.to];
                const onPath =
                  highlightPath.includes(e.from) &&
                  highlightPath.includes(e.to) &&
                  highlightPath.indexOf(e.to) ===
                    highlightPath.indexOf(e.from) + 1;
                return (
                  <g key={i}>
                    <line
                      x1={p1.x}
                      y1={p1.y}
                      x2={p2.x}
                      y2={p2.y}
                      stroke={onPath ? "#a33b20" : "#8b928e"}
                      strokeWidth={onPath ? 2.6 : 1.2}
                      markerEnd="url(#st-arr)"
                    >
                      <title>
                        {e.from} → {e.to} ({e.direction === "add" ? "+" : "−"}
                        {e.letter})
                      </title>
                    </line>
                  </g>
                );
              })}
            {shownStates.map((st) => {
              const p = pos[st];
              const isCur = st === activeWord;
              const isAlarm = alarmSet.has(st);
              const isBad = badSet.has(st);
              const isTerm = termSet.has(st);
              const tag = isAlarm ? "!" : isBad ? "✕" : isTerm ? "■" : "";
              return (
                <g
                  key={st}
                  transform={`translate(${p.x},${p.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`State ${st}${isAlarm ? " alarm" : ""}${isTerm ? " terminal" : ""}`}
                  onClick={() => {
                    const idx = highlightPath.indexOf(st);
                    if (idx >= 0) setStepIdx(idx);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      const idx = highlightPath.indexOf(st);
                      if (idx >= 0) setStepIdx(idx);
                    }
                  }}
                  style={{ cursor: "pointer" }}
                >
                  <rect
                    x={-48}
                    y={-20}
                    width={96}
                    height={40}
                    rx={6}
                    fill={
                      isCur
                        ? "#132a28"
                        : isAlarm
                          ? "#fbe9e4"
                          : isTerm && !isBad
                            ? "#e5f3ec"
                            : "#fffdf7"
                    }
                    stroke={
                      isCur
                        ? "#b5833e"
                        : isAlarm || isBad
                          ? "#a33b20"
                          : isTerm
                            ? "#1f6e52"
                            : "#626b68"
                    }
                    strokeWidth={isCur ? 3 : isTerm ? 2.4 : 1.4}
                    strokeDasharray={isAlarm ? "5 2" : undefined}
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="11"
                    fontFamily="ui-monospace, monospace"
                    fontWeight={isCur ? "700" : "500"}
                    fill={isCur ? "#fff" : "#132a28"}
                  >
                    {tag ? `${tag} ${st}` : st}
                  </text>
                </g>
              );
            })}
          </svg>
          {run.states.length > maxShow && (
            <p className="hint">
              Showing first {maxShow} of {run.states.length} reachable states; see table for full list.
            </p>
          )}
        </div>
      )}

      {(mode === "both" || mode === "table") && (
        <div className="table-scroll">
          <table>
            <caption className="sr-only">Reachable transitions</caption>
            <thead>
              <tr>
                <th>From</th>
                <th>Flip</th>
                <th>To</th>
                <th>Flags</th>
              </tr>
            </thead>
            <tbody>
              {run.edges.slice(0, 80).map((e, i) => (
                <tr key={i} className={e.from === activeWord ? "row-highlight" : ""}>
                  <td><code>{e.from}</code></td>
                  <td>
                    <code>
                      {e.direction === "add" ? "+" : "−"}
                      {e.letter}
                    </code>
                  </td>
                  <td><code>{e.to}</code></td>
                  <td>
                    {alarmSet.has(e.to) ? "▲ Alarm " : ""}
                    {badSet.has(e.to) ? "✕ Bad terminal " : termSet.has(e.to) ? "■ Terminal " : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
