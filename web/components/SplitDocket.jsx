import React, { useMemo, useState } from "react";
import {
  compileRules,
  decodeWord,
  evaluateWord,
  flipLetter,
  keyOf,
} from "../../src/engine/index.ts";

export function SplitDocket({ charter, officialTrace }) {
  const [forkBits, setForkBits] = useState([]);

  const baseTrace = officialTrace && officialTrace.length > 0
    ? officialTrace
    : charter
      ? [keyOf(charter, charter.starts[0] || [])]
      : [];

  const rehearsalTrace = forkBits.length > 0 ? forkBits : baseTrace;
  const currentBits = rehearsalTrace[rehearsalTrace.length - 1];

  const evalInfo = useMemo(() => {
    if (!charter || !currentBits) return null;
    const rules = compileRules(charter, []);
    return evaluateWord(charter, decodeWord(charter, currentBits), rules, true);
  }, [charter, currentBits]);

  const diff = useMemo(() => {
    let commonPrefix = 0;
    const minLen = Math.min(baseTrace.length, rehearsalTrace.length);
    while (
      commonPrefix < minLen &&
      baseTrace[commonPrefix] === rehearsalTrace[commonPrefix]
    ) {
      commonPrefix++;
    }
    const diverged =
      commonPrefix < baseTrace.length || commonPrefix < rehearsalTrace.length;

    const officialSet = new Set(baseTrace);
    let earliestCommon = null;
    for (let i = commonPrefix; i < rehearsalTrace.length; i++) {
      if (officialSet.has(rehearsalTrace[i])) {
        earliestCommon = rehearsalTrace[i];
        break;
      }
    }
    return { commonPrefix, diverged, earliestCommon };
  }, [baseTrace, rehearsalTrace]);

  if (!charter) return null;

  const forkStep = (letter) => {
    const active = decodeWord(charter, currentBits);
    const nextBits = keyOf(charter, flipLetter(charter, active, letter));
    setForkBits([...rehearsalTrace, nextBits]);
  };

  return (
    <section className="card split-docket">
      <div className="section-head">
        <h2>Split Docket</h2>
        <div>
          <button
            type="button"
            onClick={() => setForkBits([...baseTrace])}
          >
            Reset fork to official
          </button>
          {rehearsalTrace.length > 1 && (
            <button
              type="button"
              onClick={() => setForkBits(rehearsalTrace.slice(0, -1))}
            >
              Undo fork step
            </button>
          )}
        </div>
      </div>

      <div className="diff-metrics">
        <span>
          Common prefix: <strong>{diff.commonPrefix}</strong> state(s)
        </span>
        <span>
          Divergence:{" "}
          <strong>
            {diff.diverged ? `step ${diff.commonPrefix}` : "identical"}
          </strong>
        </span>
        <span>
          Earliest reconvergence:{" "}
          <code>{diff.earliestCommon || "—"}</code>
        </span>
      </div>

      <div className="two-col">
        <div>
          <h3>Official Trace ({baseTrace.length})</h3>
          <ol className="trace-list">
            {baseTrace.map((b, i) => (
              <li
                key={i}
                className={i < diff.commonPrefix ? "trace-same" : "trace-diff"}
              >
                <span className="mono">{b}</span>{" "}
                <span className="hint">
                  {i < diff.commonPrefix ? "≡ common" : "≠ official"}
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h3>Private Rehearsal Fork ({rehearsalTrace.length})</h3>
          <ol className="trace-list">
            {rehearsalTrace.map((b, i) => (
              <li
                key={i}
                className={i < diff.commonPrefix ? "trace-same" : "trace-fork"}
              >
                <span className="mono">{b}</span>{" "}
                <span className="hint">
                  {i < diff.commonPrefix ? "≡ common" : "⎇ forked"}
                </span>
              </li>
            ))}
          </ol>
          {evalInfo && evalInfo.enabled.length > 0 && (
            <div className="fork-actions">
              <span className="hint">Rehearse flip:</span>
              {evalInfo.enabled.map((l) => (
                <button key={l} type="button" onClick={() => forkStep(l)}>
                  Flip {l}
                </button>
              ))}
            </div>
          )}
          {evalInfo && evalInfo.enabled.length === 0 && (
            <p className="hint">■ Rehearsal reached a terminal register.</p>
          )}
        </div>
      </div>
    </section>
  );
}
