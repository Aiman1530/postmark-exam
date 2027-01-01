import React from "react";

export function RulingCard({ ruling }) {
  if (!ruling) return null;
  const okLen = ruling.wordCount <= 150;
  return (
    <section className="card ruling-card">
      <div className="section-head">
        <h2>Formal Ruling (≤150 words)</h2>
        <div className="no-print">
          <span className={`pill ${okLen ? "pill-ok" : "pill-err"}`}>
            {ruling.wordCount} / 150 words
          </span>
          <button type="button" onClick={() => window.print()}>
            Print ruling
          </button>
        </div>
      </div>
      <blockquote className="ruling-body">{ruling.text}</blockquote>
      <p className="hint">
        Hearing <code>{ruling.hearingId}</code> · Decision{" "}
        <code>v{ruling.version}</code>
      </p>
    </section>
  );
}
