import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Provider, useDispatch, useSelector } from "react-redux";
import {
  BrowserRouter,
  NavLink,
  Navigate,
  Route,
  Routes,
  useSearchParams,
} from "react-router-dom";
import {
  store,
  setSession,
  clearSession,
  setRole,
  setHearingId,
  hydrate,
  noteNewerVersion,
  clearNewerVersion,
  setSseStatus,
  setSelectedPermits,
  setAnalysis,
  setPlanResult,
  setWordResult,
  setWorkerState,
  setJobs,
  setError,
  setBusy,
  setOnline,
} from "./store";
import {
  getMeta,
  setMeta,
  putOp,
  removeOp,
  listOpsFor,
  saveSnapshot,
  loadSnapshot,
} from "./queue";
import {
  canonicalizeCharter,
  exportCanonicalJson,
  resolveOrSet,
  safeReplaceCharter,
} from "../src/engine/index.ts";
import { DependencyGraphView, StateGraphView } from "./components/Graphs";
import { SplitDocket } from "./components/SplitDocket";
import { RulingCard } from "./components/RulingCard";
import { AppealPanel } from "./components/AppealPanel";
import "./style.css";

function DownloadButton({ filename, data, label = "Export JSON" }) {
  return (
    <a
      className="btn-link"
      download={filename}
      href={
        "data:application/json;charset=utf-8," +
        encodeURIComponent(JSON.stringify(data, null, 2))
      }
    >
      {label}
    </a>
  );
}

function useEngineWorker() {
  const workerRef = useRef(null);
  const reqIdRef = useRef(0);
  const callbacksRef = useRef(new Map());
  const dispatch = useDispatch();

  useEffect(() => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (e) => {
      const { requestId, ok, result, error, progress, info, cancelled } =
        e.data || {};
      if (progress) {
        dispatch(setWorkerState({ busy: true, progress: info }));
        return;
      }
      const cb = callbacksRef.current.get(requestId);
      if (!cb) return;
      callbacksRef.current.delete(requestId);
      if (requestId === reqIdRef.current) {
        dispatch(setWorkerState({ busy: false, progress: null }));
      }
      if (cancelled) cb.reject(new Error("Superseded by newer request"));
      else if (ok) cb.resolve(result);
      else cb.reject(new Error(error || "Worker failure"));
    };
    workerRef.current = worker;
    return () => worker.terminate();
  }, [dispatch]);

  const runTask = useCallback(
    (task, payload) => {
      const requestId = ++reqIdRef.current;
      dispatch(setWorkerState({ busy: true, progress: null }));
      return new Promise((resolve, reject) => {
        callbacksRef.current.set(requestId, { resolve, reject });
        workerRef.current?.postMessage({ requestId, task, payload });
      });
    },
    [dispatch],
  );

  return runTask;
}

function OfficeApp() {
  const dispatch = useDispatch();
  const auth = useSelector((s) => s.auth);
  const hearing = useSelector((s) => s.hearing);
  const lab = useSelector((s) => s.lab);
  const ui = useSelector((s) => s.ui);
  const runWorker = useEngineWorker();

  const [searchParams, setSearchParams] = useSearchParams();
  const urlHearing = searchParams.get("hearing") || "";
  const urlAt = searchParams.get("at") ?? "";
  const urlLetter = searchParams.get("letter") || "";

  const [password, setPassword] = useState("");
  const [loginHearing, setLoginHearing] = useState(urlHearing || hearing.id || "quay");
  const [startIdx, setStartIdx] = useState(0);
  const [noteText, setNoteText] = useState("");
  const [opsState, setOpsState] = useState({
    unsent: [],
    acknowledged: [],
    rejected: [],
  });
  const [editorText, setEditorText] = useState("");
  const [editorDiagnostics, setEditorDiagnostics] = useState([]);
  const [lastAcceptedCharter, setLastAcceptedCharter] = useState(null);
  const [wordInput, setWordInput] = useState("");
  const [activeRunIdx, setActiveRunIdx] = useState(0);

  const hearingId = urlHearing || hearing.id || "quay";
  const selectedAt = urlAt;
  const selectedLetter = urlLetter;

  const updateParams = useCallback(
    (patch) => {
      const next = new URLSearchParams(searchParams);
      for (const [k, v] of Object.entries(patch)) {
        if (v === "" || v === null || v === undefined) next.delete(k);
        else next.set(k, String(v));
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // Register Service Worker + online/offline tracking
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => null);
    }
    const onOnline = () => dispatch(setOnline(true));
    const onOffline = () => dispatch(setOnline(false));
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    getMeta("lastHearing").then((last) => {
      if (last && !urlHearing) {
        setLoginHearing(last);
        dispatch(setHearingId(last));
      }
    });
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [dispatch]);

  // Authenticated fetch with automatic refresh token rotation
  const api = useCallback(
    async (path, data, overrideToken) => {
      const doFetch = (tok) =>
        fetch("/" + path, {
          method: data ? "POST" : "GET",
          headers: {
            ...(tok ? { Authorization: "Bearer " + tok } : {}),
            "Content-Type": "application/json",
          },
          body: data ? JSON.stringify(data) : undefined,
        });

      let res = await doFetch(overrideToken ?? auth.token);
      if (res.status === 401 && auth.refreshToken && !path.startsWith("login") && !path.startsWith("refresh")) {
        const refRes = await fetch("/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken: auth.refreshToken }),
        });
        if (refRes.ok) {
          const rotated = await refRes.json();
          dispatch(setSession(rotated));
          res = await doFetch(rotated.token);
        } else {
          dispatch(clearSession());
          throw new Error("Session expired; please sign in again.");
        }
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.message || `HTTP ${res.status}`);
      }
      return json;
    },
    [auth.token, auth.refreshToken, dispatch],
  );

  const runTask = useCallback(
    async (fn) => {
      dispatch(setBusy(true));
      dispatch(setError(""));
      try {
        await fn();
      } catch (e) {
        dispatch(setError(e instanceof Error ? e.message : String(e)));
      } finally {
        dispatch(setBusy(false));
      }
    },
    [dispatch],
  );

  const refreshOps = useCallback(async () => {
    const all = await listOpsFor(hearingId, auth.role);
    setOpsState({
      unsent: all.filter((x) => x.status === "unsent"),
      acknowledged: all.filter((x) => x.status === "acknowledged"),
      rejected: all.filter((x) => x.status === "rejected"),
    });
  }, [hearingId, auth.role]);

  const refresh = useCallback(
    async (forcedAt = selectedAt) => {
      if (!auth.token) return;
      const base = `api/hearing/${hearingId}`;
      try {
        const [st, charter, events, notes, bulletins, coverage, ruling, replay, jobs] =
          await Promise.all([
            api(base + (forcedAt === "" ? "" : `?at=${forcedAt}`)),
            api("api/charter"),
            api(`${base}/events`),
            api(`${base}/notes`),
            api(`${base}/bulletins`),
            api(`${base}/bulletins/coverage`),
            api(`${base}/ruling${forcedAt === "" ? "" : `?at=${forcedAt}`}`),
            api(`${base}/replay`),
            api(`${base}/jobs`),
          ]);
        dispatch(
          hydrate({
            id: hearingId,
            state: st,
            charter,
            events,
            notes,
            bulletins,
            coverage,
            ruling,
            replay,
          }),
        );
        dispatch(setJobs(jobs));
        if (forcedAt === "") dispatch(clearNewerVersion());
        if (!lastAcceptedCharter) {
          setLastAcceptedCharter(charter);
          setEditorText(JSON.stringify(charter, null, 2));
        }
        await saveSnapshot(hearingId, {
          state: st,
          charter,
          events,
          notes,
          bulletins,
          coverage,
          ruling,
          replay,
        });
        await setMeta("lastHearing", hearingId);
      } catch (e) {
        // Offline reload fallback from IndexedDB
        const cached = await loadSnapshot(hearingId);
        if (cached) {
          dispatch(hydrate({ id: hearingId, ...cached }));
          dispatch(
            setError(`Offline mode: showing cached record for "${hearingId}".`),
          );
        } else {
          throw e;
        }
      }
      await refreshOps();
    },
    [auth.token, hearingId, selectedAt, api, dispatch, lastAcceptedCharter, refreshOps],
  );

  // Initial load + reload on hearing/at change
  useEffect(() => {
    if (!auth.token) return;
    runTask(() => refresh(selectedAt));
  }, [auth.token, hearingId, selectedAt]);

  // Live SSE feed with monotonic resume + non-hijacking "pinned view" badge
  useEffect(() => {
    if (!auth.token || !ui.online) return;
    const after = hearing.lastSseVersion || hearing.state?.version || 0;
    const es = new EventSource(
      `/api/hearing/${hearingId}/feed?after=${after}&token=${encodeURIComponent(auth.token)}`,
    );
    dispatch(setSseStatus("connected"));
    es.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if (typeof data.version === "number") {
          dispatch(noteNewerVersion({ version: data.version }));
        }
      } catch {
        // ignore malformed frame
      }
    };
    es.onerror = () => dispatch(setSseStatus("reconnecting"));
    return () => {
      es.close();
      dispatch(setSseStatus("idle"));
    };
  }, [auth.token, hearingId, ui.online, dispatch]);

  // Sync offline CRDT queue
  const syncNotes = useCallback(async () => {
    const all = await listOpsFor(hearingId, auth.role);
    const unsent = all.filter((x) => x.status === "unsent");
    for (const row of unsent) {
      try {
        await api(`api/hearing/${hearingId}/notes`, row.payload);
        await putOp({ ...row, status: "acknowledged", error: undefined });
      } catch (e) {
        await putOp({
          ...row,
          status: "rejected",
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    await refreshOps();
    await refresh();
  }, [hearingId, auth.role, api, refreshOps, refresh]);

  useEffect(() => {
    if (auth.token && ui.online) {
      syncNotes().catch(() => null);
    }
  }, [ui.online, auth.token]);

  // Merge server notes + local unsent ops via pure OR-Set CRDT
  const mergedVisibleNotes = useMemo(() => {
    const serverOps = (hearing.notes?.rows || []).map((r) => ({
      ...r.payload,
      actor: r.actor,
    }));
    const localUnsent = opsState.unsent.map((r) => ({
      ...r.payload,
      actor: r.role,
    }));
    return resolveOrSet([...serverOps, ...localUnsent]);
  }, [hearing.notes, opsState.unsent]);

  const annotate = async (text, op) => {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 90) {
      dispatch(setError("Annotation (trimmed) must be 1–90 characters."));
      return;
    }
    const tag = crypto.randomUUID();
    const seen =
      op === "remove"
        ? mergedVisibleNotes
            .filter((n) => n.text === trimmed)
            .flatMap((n) => n.tags || [n.tag])
        : [];
    const payload = {
      tag,
      version: hearing.state?.version ?? 0,
      text: trimmed,
      op,
      seen,
    };
    await putOp({
      tag,
      hearing: hearingId,
      role: auth.role,
      status: "unsent",
      payload,
      createdAt: new Date().toISOString(),
    });
    setNoteText("");
    await refreshOps();
    if (ui.online) await syncNotes();
  };

  const sendCommand = (action, extra = {}) =>
    runTask(async () => {
      await api(`api/hearing/${hearingId}`, {
        action,
        ...extra,
        key: crypto.randomUUID(),
        version: hearing.state.version,
      });
      await refresh("");
    });

  const handleLogin = (e) => {
    e.preventDefault();
    runTask(async () => {
      const cleanId = loginHearing.trim().toLowerCase();
      if (!/^[a-z0-9-]{1,40}$/.test(cleanId)) {
        throw new Error("Hearing ID must be 1–40 lowercase letters, digits, or hyphens.");
      }
      const res = await api("login", { name: auth.role, password }, "");
      setPassword("");
      dispatch(setSession(res));
      dispatch(setHearingId(cleanId));
      updateParams({ hearing: cleanId, at: "" });
    });
  };

  const handleLogout = () =>
    runTask(async () => {
      try {
        await api("logout", {});
      } catch {
        // ignore if already revoked
      }
      dispatch(clearSession());
    });

  const handleRunAnalysis = (permits = lab.selectedPermits) =>
    runTask(async () => {
      const c = lastAcceptedCharter || hearing.charter;
      const res = await runWorker("analyse", { charter: c, permits });
      dispatch(setAnalysis(res));
      setActiveRunIdx(0);
    });

  const handleRunPlan = () =>
    runTask(async () => {
      const c = lastAcceptedCharter || hearing.charter;
      const res = await runWorker("plan", { charter: c });
      dispatch(setPlanResult(res));
    });

  const handleInspectWord = () =>
    runTask(async () => {
      const c = lastAcceptedCharter || hearing.charter;
      const bits = wordInput.trim() || hearing.state?.bits || "0".repeat(c.letters.length);
      const res = await runWorker("word", {
        charter: c,
        bits,
        permits: lab.selectedPermits,
      });
      dispatch(setWordResult(res));
    });

  const handleValidateCharter = () => {
    const base = lastAcceptedCharter || hearing.charter;
    const res = safeReplaceCharter(base, editorText);
    setEditorDiagnostics(res.parse.diagnostics);
    if (res.updated) {
      setLastAcceptedCharter(res.accepted);
      dispatch(setError(""));
    } else {
      dispatch(
        setError(
          `Charter rejected (${res.parse.diagnostics.length} diagnostic(s)); previous accepted charter preserved.`,
        ),
      );
    }
  };

  // Unauthenticated view
  if (!auth.token) {
    return (
      <main className="login-shell">
        <div className="login-card">
          <div className="eyebrow">OFFICE OF TOMORROW · POSTMARK v2</div>
          <h1>Postmark</h1>
          <p className="subtitle">
            Temporal correspondence tribunal, proof laboratory & fault-tolerant hearing desk.
          </p>
          <form onSubmit={handleLogin}>
            <label>
              Desk role
              <select
                value={auth.role}
                onChange={(e) => dispatch(setRole(e.target.value))}
              >
                <option value="clerk">clerk — Open & deliver</option>
                <option value="inspector">inspector — Seal & annotate</option>
                <option value="judge">judge — Publish ruling</option>
              </select>
            </label>
            <label>
              Passphrase
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </label>
            <label>
              Hearing identifier
              <input
                value={loginHearing}
                onChange={(e) => setLoginHearing(e.target.value)}
                pattern="[a-z0-9-]{1,40}"
                placeholder="quay-harbour"
                required
              />
            </label>
            <button type="submit" className="btn-primary" disabled={ui.busy}>
              {ui.busy ? "Authenticating…" : "Enter office"}
            </button>
          </form>
          {ui.error && (
            <div role="alert" className="alert-err">
              {ui.error}
            </div>
          )}
          <p className="hint">
            Local profile defaults: <code>clerk-local</code>,{" "}
            <code>inspector-local</code>, <code>judge-local</code>.
          </p>
        </div>
      </main>
    );
  }

  const s = hearing.state;
  const charter = lastAcceptedCharter || hearing.charter;

  return (
    <div className="shell">
      <header className="topbar no-print">
        <div className="brand">
          <span className="eyebrow">POSTMARK / OFFICE OF TOMORROW</span>
          <div className="brand-meta">
            <strong>{hearingId}</strong> ·{" "}
            <span className="pill pill-role">{auth.role}</span> ·{" "}
            <span className={`pill ${ui.online ? "pill-ok" : "pill-warn"}`}>
              {ui.online ? "● Online" : "○ Offline"}
            </span>{" "}
            <span className="hint">
              SSE: {hearing.sseStatus}
              {hearing.sseGaps > 0 ? ` · gaps: ${hearing.sseGaps}` : ""}
              {hearing.sseDuplicates > 0 ? ` · dedup: ${hearing.sseDuplicates}` : ""}
            </span>
          </div>
        </div>
        <div className="topbar-actions">
          <select
            aria-label="Time travel version"
            value={selectedAt}
            onChange={(e) => updateParams({ at: e.target.value })}
          >
            <option value="">Live head</option>
            {[0, ...hearing.events.map((ev) => ev.version)].map((v) => (
              <option key={v} value={v}>
                Version {v}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => runTask(() => refresh(selectedAt))}>
            Refresh
          </button>
          <button type="button" onClick={handleLogout}>
            Sign out
          </button>
        </div>
      </header>

      <nav className="main-nav no-print" aria-label="Primary">
        {[
          ["/register", "Register"],
          ["/editor", "Editor"],
          ["/laboratory", "Laboratory"],
          ["/margins", `Margins (${mergedVisibleNotes.length})`],
          ["/journal", "Journal"],
        ].map(([to, label]) => (
          <NavLink
            key={to}
            to={{ pathname: to, search: searchParams.toString() }}
            className={({ isActive }) => (isActive ? "nav-active" : "")}
          >
            {label}
          </NavLink>
        ))}
      </nav>

      {hearing.newerVersion > 0 && (
        <div className="pinned-banner no-print" role="status">
          <span>
            📌 Pinned view at v{s?.version ?? 0} — newer decision{" "}
            <strong>v{hearing.newerVersion}</strong> is available.
          </span>
          <button
            type="button"
            onClick={() => {
              updateParams({ at: "" });
              runTask(() => refresh(""));
            }}
          >
            Jump to latest
          </button>
        </div>
      )}

      {ui.error && (
        <div role="alert" className="alert-err">
          {ui.error}
        </div>
      )}

      {!s || !charter ? (
        <main className="card">Loading hearing record…</main>
      ) : (
        <main className="workspace">
          <section className="hero-strip">
            <div>
              <h1>{charter.title}</h1>
              <div className="hero-stats">
                <span className="pill pill-neutral">
                  {s.phase} · v{s.version}
                </span>
                <span className="pill pill-neutral">
                  Deliveries: {Math.max(0, (s.trace?.length || 1) - 1)}
                </span>
                <code className="word-badge">{s.bits}</code>
                <span className={`pill ${s.alarm ? "pill-err" : "pill-ok"}`}>
                  {s.alarm ? "▲ Alarm Breach" : "✓ Alarm Clear"}
                </span>
                {selectedAt !== "" && (
                  <span className="pill pill-warn">Historical view</span>
                )}
              </div>
            </div>
          </section>

          <Routes>
            <Route path="/" element={<Navigate to="/register" replace />} />

            {/* /register */}
            <Route
              path="/register"
              element={
                <>
                  <section className="card">
                    <div className="section-head">
                      <h2>Register Letters</h2>
                      <fieldset className="inline-actions" disabled={ui.busy || selectedAt !== ""}>
                        {auth.role === "clerk" && s.phase === "Closed" && (
                          <>
                            <select
                              aria-label="Starting register"
                              value={startIdx}
                              onChange={(e) => setStartIdx(Number(e.target.value))}
                            >
                              {charter.starts.map((st, idx) => (
                                <option key={idx} value={idx}>
                                  Start #{idx}: {st.join(", ") || "Empty"}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={() => sendCommand("open", { start: startIdx })}
                            >
                              Open hearing
                            </button>
                          </>
                        )}
                        {auth.role === "inspector" && s.phase === "Active" && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => sendCommand("seal")}
                          >
                            Seal transcript
                          </button>
                        )}
                        {auth.role === "judge" && s.phase === "Sealed" && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => sendCommand("publish")}
                          >
                            Publish finding
                          </button>
                        )}
                      </fieldset>
                    </div>

                    <div className="letter-grid">
                      {charter.letters.map((l) => {
                        const on = s.letters.includes(l);
                        const canFlip = s.enabled.includes(l) && s.phase === "Active";
                        const isSelected = selectedLetter === l;
                        return (
                          <article
                            key={l}
                            className={`letter-card ${on ? "letter-on" : ""} ${
                              isSelected ? "letter-sel" : ""
                            }`}
                            onClick={() =>
                              updateParams({ letter: isSelected ? "" : l })
                            }
                          >
                            <div className="letter-head">
                              <strong>{l}</strong>
                              <span>{on ? "● 1" : "○ 0"}</span>
                            </div>
                            <div className="hint">
                              {on ? "Present" : "Absent"}
                              {canFlip ? " · Enabled" : ""}
                            </div>
                            {canFlip && (
                              <button
                                type="button"
                                disabled={
                                  auth.role !== "clerk" || ui.busy || selectedAt !== ""
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  sendCommand("deliver", { letter: l });
                                }}
                              >
                                Flip {l}
                              </button>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </section>

                  <div className="two-col">
                    <section className="card">
                      <h2>Standing Orders</h2>
                      <ul className="code-list">
                        {charter.rules.map((r) => {
                          const fires = s.firingRules?.includes(r.split(":")[0]);
                          return (
                            <li key={r} className={fires ? "rule-firing" : ""}>
                              <code>{r}</code>{" "}
                              <span className="hint">
                                {fires ? "● fires" : "○ blocked"}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                    <section className="card">
                      <h2>Grounding & Proof Status</h2>
                      <p>
                        Unexplained:{" "}
                        <code>
                          {s.proof?.unexplained?.join(", ") || "None (grounded)"}
                        </code>
                      </p>
                      {s.proof?.support && (
                        <p>
                          Minimal support ({s.proof.support.cardinality}):{" "}
                          <code>
                            {s.proof.support.ruleIds.join(", ") || "∅"}
                          </code>
                        </p>
                      )}
                      {s.proof?.circularSet && (
                        <p className="alert-inline">
                          Circular ungrounded set:{" "}
                          <code>{s.proof.circularSet.letters.join(", ")}</code>
                        </p>
                      )}
                      <p className="hint">
                        Required: {charter.required.join(", ") || "—"} · Forbidden:{" "}
                        {charter.forbidden.join(", ") || "—"} · Alarm:{" "}
                        {charter.alarm.join(" & ")}
                      </p>
                    </section>
                  </div>

                  <SplitDocket charter={charter} officialTrace={s.trace} />
                  <RulingCard ruling={hearing.ruling} />
                </>
              }
            />

            {/* /editor */}
            <Route
              path="/editor"
              element={
                <section className="card">
                  <div className="section-head">
                    <h2>Charter Editor & Validator</h2>
                    <div>
                      <button type="button" onClick={handleValidateCharter}>
                        Validate & apply
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const canon = exportCanonicalJson(lastAcceptedCharter);
                          setEditorText(canon);
                          setEditorDiagnostics([]);
                        }}
                      >
                        Canonicalize
                      </button>
                      <DownloadButton
                        filename="charter-canonical.json"
                        data={canonicalizeCharter(lastAcceptedCharter)}
                        label="Export canonical JSON"
                      />
                    </div>
                  </div>
                  <p className="hint">
                    Invalid edits never overwrite the last accepted charter. Checks letters (2–12,{" "}
                    <code>TRUE</code> reserved), rules (≤24, 1–4 literals), duplicate/opposing literals,
                    disjoint required/forbidden, nonempty alarm, and permits (≤8, cost 1–9).
                  </p>
                  <textarea
                    rows={16}
                    className="mono editor-area"
                    value={editorText}
                    onChange={(e) => setEditorText(e.target.value)}
                    aria-label="Charter JSON editor"
                  />
                  {editorDiagnostics.length > 0 ? (
                    <div className="diag-list" role="alert">
                      <h3>Diagnostics ({editorDiagnostics.length})</h3>
                      <ul>
                        {editorDiagnostics.map((d, i) => (
                          <li key={i}>
                            <code>{d.code}</code> (line {d.location.line}, col{" "}
                            {d.location.col}, {d.location.field}): {d.message}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="pill pill-ok">
                      ✓ Valid — last accepted charter: {lastAcceptedCharter.title}
                    </p>
                  )}
                </section>
              }
            />

            {/* /laboratory */}
            <Route
              path="/laboratory"
              element={
                <>
                  <section className="card">
                    <div className="section-head">
                      <h2>Permit Laboratory (Web Worker)</h2>
                      {lab.workerBusy && (
                        <span className="pill pill-warn">
                          Computing…{" "}
                          {lab.workerProgress
                            ? `${lab.workerProgress.mask}/${lab.workerProgress.total}`
                            : ""}
                        </span>
                      )}
                    </div>
                    <div className="permit-grid">
                      {charter.permits.map((p) => {
                        const active = lab.selectedPermits.includes(p.id);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              dispatch(
                                setSelectedPermits(
                                  active
                                    ? lab.selectedPermits.filter((x) => x !== p.id)
                                    : [...lab.selectedPermits, p.id],
                                ),
                              )
                            }
                          >
                            <strong>{p.id}</strong> ·{" "}
                            {p.add ? `+${p.add}` : `cut ${p.cut}`} · cost {p.cost}
                          </button>
                        );
                      })}
                    </div>
                    <div className="action-row">
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => handleRunAnalysis()}
                      >
                        Explore graph & proofs
                      </button>
                      <button type="button" onClick={handleRunPlan}>
                        Mayor&apos;s Sealed Pouch
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          runTask(async () => {
                            await api(`api/hearing/${hearingId}/jobs`, {});
                            dispatch(
                              setJobs(await api(`api/hearing/${hearingId}/jobs`)),
                            );
                          })
                        }
                      >
                        Launch async fenced job
                      </button>
                    </div>

                    <div className="word-check">
                      <input
                        className="mono"
                        value={wordInput}
                        onChange={(e) => setWordInput(e.target.value)}
                        placeholder={s.bits}
                        aria-label="Register bit word to inspect"
                      />
                      <button type="button" onClick={handleInspectWord}>
                        Inspect word
                      </button>
                    </div>

                    {lab.wordResult && (
                      <pre className="json-box">
                        {JSON.stringify(
                          {
                            bits: lab.wordResult.bits,
                            firingRules: lab.wordResult.firingRules,
                            enabled: lab.wordResult.enabledDetails,
                            terminal: lab.wordResult.terminal,
                            alarm: lab.wordResult.alarm,
                            goal: lab.wordResult.goal,
                            proof: lab.wordResult.proof,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    )}

                    {lab.planResult && (
                      <div className="plan-box">
                        <h3>
                          Sealed Pouch Results ·{" "}
                          {lab.planResult.evaluatedRuleSets} rule sets in{" "}
                          {lab.planResult.runtimeMs} ms
                        </h3>
                        {lab.planResult.plans.length === 0 ? (
                          <p className="alert-inline">
                            No single-permit-resilient plan satisfies all starts.
                          </p>
                        ) : (
                          <div className="table-scroll">
                            <table>
                              <thead>
                                <tr>
                                  <th>Permits</th>
                                  <th>Cost</th>
                                  <th>Max Run</th>
                                  <th>Count</th>
                                  <th>Action</th>
                                </tr>
                              </thead>
                              <tbody>
                                {lab.planResult.plans.map((p) => (
                                  <tr key={p.ids.join(",")}>
                                    <td><code>{p.ids.join(" + ") || "none"}</code></td>
                                    <td>{p.cost}</td>
                                    <td>{p.maxRunLength}</td>
                                    <td>{p.permitCount}</td>
                                    <td>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          dispatch(setSelectedPermits(p.ids));
                                          handleRunAnalysis(p.ids);
                                        }}
                                      >
                                        Load
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}

                    {lab.jobs.length > 0 && (
                      <div className="jobs-box">
                        <h3>Server Analysis Jobs (Leased + Fenced)</h3>
                        {lab.jobs.slice(0, 5).map((j) => (
                          <div key={j.id} className="job-row">
                            <code>{j.id.slice(0, 8)}</code> ·{" "}
                            <span className="pill pill-neutral">{j.status}</span> ·{" "}
                            {j.nextMask}/{j.totalMasks} · fence #{j.fencingToken}
                            {(j.status === "queued" || j.status === "running") && (
                              <button
                                type="button"
                                onClick={() =>
                                  runTask(async () => {
                                    await api(
                                      `api/hearing/${hearingId}/jobs/${j.id}/cancel`,
                                      {},
                                    );
                                    dispatch(
                                      setJobs(
                                        await api(`api/hearing/${hearingId}/jobs`),
                                      ),
                                    );
                                  })
                                }
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {lab.analysis && (
                    <>
                      <section className="card">
                        <div className="section-head">
                          <h2>
                            Authorship & Proofs ·{" "}
                            <span className="pill pill-neutral">
                              {lab.analysis.classification}
                            </span>
                          </h2>
                          <DownloadButton
                            filename={`analysis-${hearingId}.json`}
                            data={lab.analysis}
                          />
                        </div>
                        <div className="table-scroll">
                          <table>
                            <thead>
                              <tr>
                                <th>Fixed Word</th>
                                <th>Status</th>
                                <th>Minimal Support / Circular Set</th>
                              </tr>
                            </thead>
                            <tbody>
                              {lab.analysis.fixed.map((f) => (
                                <tr key={f.bits}>
                                  <td><code>{f.bits}</code></td>
                                  <td>
                                    {f.proof.unexplained.length === 0 ? (
                                      <span className="pill pill-ok">✓ Grounded</span>
                                    ) : (
                                      <span className="pill pill-err">✕ Ungrounded</span>
                                    )}
                                  </td>
                                  <td>
                                    {f.proof.unexplained.length === 0
                                      ? `Rules: ${f.proof.support?.ruleIds.join(", ") || "∅"}`
                                      : `Circular U: ${f.proof.circularSet?.letters.join(", ")}`}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </section>

                      <section className="card">
                        <DependencyGraphView
                          depGraph={lab.analysis.depGraph}
                          selectedLetter={selectedLetter}
                          onSelectLetter={(l) =>
                            updateParams({ letter: selectedLetter === l ? "" : l })
                          }
                        />
                      </section>

                      <section className="card">
                        <div className="tabs">
                          {lab.analysis.runs.map((r, i) => (
                            <button
                              key={i}
                              type="button"
                              aria-pressed={activeRunIdx === i}
                              onClick={() => setActiveRunIdx(i)}
                            >
                              Start #{i} ({r.states.length} st)
                            </button>
                          ))}
                        </div>
                        <StateGraphView
                          run={lab.analysis.runs[activeRunIdx]}
                          letters={charter.letters}
                        />
                      </section>
                    </>
                  )}

                  <AppealPanel baseCharter={charter} hearingId={hearingId} />
                </>
              }
            />

            {/* /margins */}
            <Route
              path="/margins"
              element={
                <section className="card">
                  <div className="section-head">
                    <h2>Margin Annotations (OR-Set CRDT)</h2>
                    <button type="button" onClick={() => runTask(syncNotes)}>
                      Sync queue
                    </button>
                  </div>
                  <p className="hint">
                    1–90 chars, trimmed, case-preserved, unique add tags, observed-tag removals,
                    no wall-clock tie-breaking. Bound to user <code>{auth.role}</code> & hearing{" "}
                    <code>{hearingId}</code>.
                  </p>
                  <div className="note-composer">
                    <input
                      value={noteText}
                      maxLength={90}
                      onChange={(e) => setNoteText(e.target.value)}
                      placeholder="Write a margin annotation…"
                      aria-label="New annotation text"
                    />
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!noteText.trim()}
                      onClick={() => runTask(() => annotate(noteText, "add"))}
                    >
                      Add note
                    </button>
                  </div>

                  <h3>Visible OR-Set ({mergedVisibleNotes.length})</h3>
                  {mergedVisibleNotes.length === 0 ? (
                    <p className="hint">No active annotations.</p>
                  ) : (
                    <ul className="note-list">
                      {mergedVisibleNotes.map((n) => (
                        <li key={n.tag}>
                          <span>
                            <code>v{n.version}</code> · {n.text}{" "}
                            <span className="hint">
                              ({n.tags?.length || 1} tag{(n.tags?.length || 1) > 1 ? "s" : ""})
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => runTask(() => annotate(n.text, "remove"))}
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="three-col queue-grid">
                    <div>
                      <h4>Unsent ({opsState.unsent.length})</h4>
                      {opsState.unsent.map((o) => (
                        <div key={o.tag} className="op-chip op-unsent">
                          {o.payload.op}: {o.payload.text}
                        </div>
                      ))}
                    </div>
                    <div>
                      <h4>Acknowledged ({opsState.acknowledged.length})</h4>
                      {opsState.acknowledged.slice(0, 10).map((o) => (
                        <div key={o.tag} className="op-chip op-ack">
                          {o.payload.op}: {o.payload.text}
                        </div>
                      ))}
                    </div>
                    <div>
                      <h4>Rejected ({opsState.rejected.length})</h4>
                      {opsState.rejected.map((o) => (
                        <div key={o.tag} className="op-chip op-rej">
                          {o.payload.op}: {o.payload.text} ({o.error})
                          <button
                            type="button"
                            onClick={async () => {
                              await removeOp(o.tag);
                              await refreshOps();
                            }}
                          >
                            Dismiss
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              }
            />

            {/* /journal */}
            <Route
              path="/journal"
              element={
                <>
                  <section className="card">
                    <div className="section-head">
                      <h2>Press Publication Coverage</h2>
                      <DownloadButton
                        filename={`journal-${hearingId}.json`}
                        data={hearing.events}
                      />
                    </div>
                    {hearing.coverage && (
                      <div className="diff-metrics">
                        <span>
                          Contiguous prefix:{" "}
                          <strong>{hearing.coverage.longestContiguousPrefix}</strong>
                        </span>
                        <span>
                          Highest stored:{" "}
                          <strong>{hearing.coverage.highestStoredVersion}</strong>
                        </span>
                        <span>
                          Oldest gap:{" "}
                          <strong>{hearing.coverage.oldestGap ?? "None"}</strong>
                        </span>
                        <span>
                          Replay:{" "}
                          <strong className={hearing.replay?.valid ? "txt-ok" : "txt-err"}>
                            {hearing.replay?.valid ? "✓ Verified" : "✕ Mismatch"}
                          </strong>
                        </span>
                      </div>
                    )}
                    <div className="table-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Version</th>
                            <th>Actor</th>
                            <th>Command</th>
                            <th>Register</th>
                            <th>Bulletin</th>
                          </tr>
                        </thead>
                        <tbody>
                          {hearing.events.map((ev) => {
                            const hasBul = hearing.bulletins.some(
                              (b) => b.version === ev.version,
                            );
                            return (
                              <tr key={ev.version}>
                                <td>
                                  <button
                                    type="button"
                                    onClick={() => updateParams({ at: ev.version })}
                                  >
                                    v{ev.version}
                                  </button>
                                </td>
                                <td>{ev.actor}</td>
                                <td>
                                  <code>
                                    {ev.command.action}{" "}
                                    {ev.command.letter || ""}
                                  </code>
                                </td>
                                <td>
                                  <code>
                                    {ev.snapshot.letters.join(", ") || "empty"}
                                  </code>
                                </td>
                                <td>{hasBul ? "■ Published" : "○ Pending"}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                  <RulingCard ruling={hearing.ruling} />
                </>
              }
            />
          </Routes>
        </main>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")).render(
  <Provider store={store}>
    <BrowserRouter>
      <OfficeApp />
    </BrowserRouter>
  </Provider>,
);
