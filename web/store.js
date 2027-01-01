import { configureStore, createSlice } from "@reduxjs/toolkit";

const authSlice = createSlice({
  name: "auth",
  initialState: {
    role: "clerk",
    token: "",
    refreshToken: "",
    sid: "",
  },
  reducers: {
    setSession: (s, { payload }) => {
      s.role = payload.role;
      s.token = payload.token;
      s.refreshToken = payload.refreshToken || "";
      s.sid = payload.sid || "";
    },
    clearSession: (s) => {
      s.token = "";
      s.refreshToken = "";
      s.sid = "";
    },
    setRole: (s, { payload }) => {
      s.role = payload;
    },
  },
});

const hearingSlice = createSlice({
  name: "hearing",
  initialState: {
    id: "quay",
    state: null,
    charter: null,
    events: [],
    notes: { rows: [], visible: [] },
    bulletins: [],
    coverage: null,
    ruling: null,
    replay: null,
    newerVersion: 0,
    lastSseVersion: 0,
    sseStatus: "idle",
    sseGaps: 0,
    sseDuplicates: 0,
  },
  reducers: {
    setHearingId: (s, { payload }) => {
      s.id = payload;
      s.newerVersion = 0;
      s.lastSseVersion = 0;
      s.sseGaps = 0;
      s.sseDuplicates = 0;
    },
    hydrate: (s, { payload }) => {
      Object.assign(s, payload);
    },
    noteNewerVersion: (s, { payload }) => {
      const { version } = payload;
      if (version <= s.lastSseVersion) {
        s.sseDuplicates += 1;
        return;
      }
      if (s.lastSseVersion > 0 && version > s.lastSseVersion + 1) {
        s.sseGaps += version - s.lastSseVersion - 1;
      }
      s.lastSseVersion = version;
      if (s.state && version > s.state.version) {
        s.newerVersion = Math.max(s.newerVersion, version);
      }
    },
    clearNewerVersion: (s) => {
      s.newerVersion = 0;
    },
    setSseStatus: (s, { payload }) => {
      s.sseStatus = payload;
    },
  },
});

const labSlice = createSlice({
  name: "lab",
  initialState: {
    selectedPermits: [],
    analysis: null,
    planResult: null,
    wordResult: null,
    workerBusy: false,
    workerProgress: null,
    jobs: [],
  },
  reducers: {
    setSelectedPermits: (s, { payload }) => {
      s.selectedPermits = payload;
    },
    setAnalysis: (s, { payload }) => {
      s.analysis = payload;
    },
    setPlanResult: (s, { payload }) => {
      s.planResult = payload;
    },
    setWordResult: (s, { payload }) => {
      s.wordResult = payload;
    },
    setWorkerState: (s, { payload }) => {
      s.workerBusy = payload.busy;
      s.workerProgress = payload.progress ?? null;
    },
    setJobs: (s, { payload }) => {
      s.jobs = payload;
    },
  },
});

const uiSlice = createSlice({
  name: "ui",
  initialState: {
    error: "",
    busy: false,
    online: typeof navigator !== "undefined" ? navigator.onLine : true,
  },
  reducers: {
    setError: (s, { payload }) => {
      s.error = payload;
    },
    setBusy: (s, { payload }) => {
      s.busy = payload;
    },
    setOnline: (s, { payload }) => {
      s.online = payload;
    },
  },
});

export const { setSession, clearSession, setRole } = authSlice.actions;
export const {
  setHearingId,
  hydrate,
  noteNewerVersion,
  clearNewerVersion,
  setSseStatus,
} = hearingSlice.actions;
export const {
  setSelectedPermits,
  setAnalysis,
  setPlanResult,
  setWordResult,
  setWorkerState,
  setJobs,
} = labSlice.actions;
export const { setError, setBusy, setOnline } = uiSlice.actions;

export const store = configureStore({
  reducer: {
    auth: authSlice.reducer,
    hearing: hearingSlice.reducer,
    lab: labSlice.reducer,
    ui: uiSlice.reducer,
  },
});
