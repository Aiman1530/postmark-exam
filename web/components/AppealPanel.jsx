import React, { useEffect, useState } from "react";
import { analyseCharter, parseCharter } from "../../src/engine/index.ts";
import { saveAppeal, listAppeals, deleteAppeal } from "../queue";

export function AppealPanel({ baseCharter, hearingId }) {
  const [modifiedSource, setModifiedSource] = useState("");
  const [prediction, setPrediction] = useState("accepted");
  const [reason, setReason] = useState("");
  const [records, setRecords] = useState([]);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (baseCharter && !modifiedSource) {
      setModifiedSource(JSON.stringify(baseCharter, null, 2));
    }
  }, [baseCharter]);

  useEffect(() => {
    listAppeals().then((r) => setRecords((r || []).reverse())).catch(() => null);
  }, []);

  if (!baseCharter) return null;

  const recordPrediction = async () => {
    setErr("");
    if (!reason.trim()) {
      setErr("Provide a concise reason before recording the prediction.");
      return;
    }
    const parsed = parseCharter(modifiedSource);
    if (!parsed.ok || !parsed.charter) {
      setErr(parsed.diagnostics[0]?.message || "Modified charter is invalid.");
      return;
    }
    const entry = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      hearingId,
      prediction,
      reason: reason.trim(),
      oldCharter: baseCharter,
      newCharter: parsed.charter,
      locked: true,
      result: null,
    };
    await saveAppeal(entry);
    setRecords((prev) => [entry, ...prev]);
    setReason("");
  };

  const runComparison = async (entry) => {
    const oldRes = analyseCharter(entry.oldCharter, []);
    const newRes = analyseCharter(entry.newCharter, []);
    const actualOutcome = newRes.accepted
      ? "accepted"
      : newRes.runs.some((r) => r.cycle)
        ? "cycle"
        : newRes.runs.some((r) => r.alarms.length)
          ? "alarm"
          : "bad_terminal";
    const updated = {
      ...entry,
      result: {
        executedAt: new Date().toISOString(),
        predictionMatched: entry.prediction === actualOutcome,
        actualOutcome,
        oldSummary: {
          title: oldRes.title,
          accepted: oldRes.accepted,
          classification: oldRes.classification,
          fixedCount: oldRes.fixed.length,
          maxRunLength: oldRes.maxRunLength,
        },
        newSummary: {
          title: newRes.title,
          accepted: newRes.accepted,
          classification: newRes.classification,
          fixedCount: newRes.fixed.length,
          maxRunLength: newRes.maxRunLength,
        },
        rulesAdded: entry.newCharter.rules.filter(
          (r) => !entry.oldCharter.rules.includes(r),
        ),
        rulesRemoved: entry.oldCharter.rules.filter(
          (r) => !entry.newCharter.rules.includes(r),
        ),
      },
    };
    await saveAppeal(updated);
    setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  };

  const exportBundle = (entry) => {
    // Clean bundle: strictly NO credentials or session tokens
    const bundle = {
      schema: "postmark-appeal-bundle/v1",
      exportedAt: new Date().toISOString(),
      hearingId: entry.hearingId,
      prediction: entry.prediction,
      reason: entry.reason,
      oldCharter: entry.oldCharter,
      newCharter: entry.newCharter,
      comparison: entry.result,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `appeal-${entry.hearingId}-${entry.id.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="card appeal-panel">
      <h2>Part D · Appeal Readiness Panel</h2>
      <p className="hint">
        Record an <strong>immutable prediction</strong> before running a modified
        charter, then compare outcomes side-by-side and export a clean bundle (zero credentials).
      </p>

      <div className="two-col">
        <label>
          Modified charter JSON
          <textarea
            rows={10}
            className="mono"
            value={modifiedSource}
            onChange={(e) => setModifiedSource(e.target.value)}
          />
        </label>
        <div>
          <label>
            Predicted outcome
            <select
              value={prediction}
              onChange={(e) => setPrediction(e.target.value)}
            >
              <option value="accepted">Passes operational review</option>
              <option value="bad_terminal">Fails with bad terminal</option>
              <option value="alarm">Fails with alarm breach</option>
              <option value="cycle">Fails with cycle</option>
            </select>
          </label>
          <label>
            Reason for prediction
            <textarea
              rows={4}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explain why the modified rule/permit changes groundedness or reachability…"
            />
          </label>
          {err && <div role="alert" className="alert-err">{err}</div>}
          <button type="button" className="btn-primary" onClick={recordPrediction}>
            Lock prediction
          </button>
        </div>
      </div>

      {records.length > 0 && (
        <div className="appeal-list">
          <h3>Recorded Appeals ({records.length})</h3>
          {records.map((entry) => (
            <article key={entry.id} className="appeal-item">
              <div className="section-head">
                <strong>
                  🔒 {entry.hearingId} · predicted <code>{entry.prediction}</code>
                </strong>
                <div>
                  {!entry.result && (
                    <button type="button" onClick={() => runComparison(entry)}>
                      Run modified case
                    </button>
                  )}
                  <button type="button" onClick={() => exportBundle(entry)}>
                    Export appeal JSON
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteAppeal(entry.id);
                      setRecords((p) => p.filter((x) => x.id !== entry.id));
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
              <p>{entry.reason}</p>
              {entry.result && (
                <div className="two-col diff-box">
                  <div>
                    <strong>Before ({entry.result.oldSummary.classification})</strong>
                    <div>Accepted: {String(entry.result.oldSummary.accepted)}</div>
                    <div>Fixed registers: {entry.result.oldSummary.fixedCount}</div>
                    <div>Max run: {entry.result.oldSummary.maxRunLength ?? "∞ / fail"}</div>
                  </div>
                  <div>
                    <strong>
                      After ({entry.result.newSummary.classification}){" "}
                      <span
                        className={`pill ${
                          entry.result.predictionMatched ? "pill-ok" : "pill-warn"
                        }`}
                      >
                        {entry.result.predictionMatched
                          ? "Prediction matched"
                          : `Actual: ${entry.result.actualOutcome}`}
                      </span>
                    </strong>
                    <div>Accepted: {String(entry.result.newSummary.accepted)}</div>
                    <div>Fixed registers: {entry.result.newSummary.fixedCount}</div>
                    <div>Max run: {entry.result.newSummary.maxRunLength ?? "∞ / fail"}</div>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
