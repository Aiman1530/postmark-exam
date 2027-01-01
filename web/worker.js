/**
 * Dedicated Web Worker running pure charter engine computations
 * off the main UI thread, with cooperative cancellation for superseded runs.
 */
import {
  analyseCharter,
  compileRules,
  decodeWord,
  evaluateWord,
  parseCharter,
  canonicalizeCharter,
  searchPermits,
} from "../src/engine/index.ts";

let activeRequestId = 0;

self.onmessage = (event) => {
  const { requestId, task, payload } = event.data || {};
  activeRequestId = requestId;

  const isCancelled = () => requestId !== activeRequestId;

  try {
    if (task === "parse") {
      const res = parseCharter(payload.source);
      const canonical = res.ok && res.charter ? canonicalizeCharter(res.charter) : null;
      self.postMessage({ requestId, ok: true, result: { ...res, canonical } });
      return;
    }

    if (task === "analyse") {
      const result = analyseCharter(payload.charter, payload.permits || []);
      if (isCancelled()) return;
      self.postMessage({ requestId, ok: true, result });
      return;
    }

    if (task === "word") {
      const rules = compileRules(payload.charter, payload.permits || []);
      const active = decodeWord(payload.charter, payload.bits);
      const result = evaluateWord(payload.charter, active, rules, true);
      if (isCancelled()) return;
      self.postMessage({ requestId, ok: true, result });
      return;
    }

    if (task === "plan") {
      const result = searchPermits(payload.charter, {
        shouldCancel: isCancelled,
        onProgress: (progress) => {
          if (!isCancelled()) {
            self.postMessage({ requestId, progress: true, info: progress });
          }
        },
      });
      if (isCancelled() || result.cancelled) {
        self.postMessage({ requestId, cancelled: true });
        return;
      }
      self.postMessage({ requestId, ok: true, result });
      return;
    }

    self.postMessage({ requestId, ok: false, error: `Unknown worker task: ${task}` });
  } catch (e) {
    self.postMessage({
      requestId,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    });
  }
};
