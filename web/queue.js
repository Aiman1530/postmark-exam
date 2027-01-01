const DB_NAME = "postmark-v2";
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("ops")) {
        const ops = db.createObjectStore("ops", { keyPath: "tag" });
        ops.createIndex("hearing_role", ["hearing", "role"], { unique: false });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("snapshots")) {
        db.createObjectStore("snapshots", { keyPath: "hearing" });
      }
      if (!db.objectStoreNames.contains("appeals")) {
        db.createObjectStore("appeals", { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function runTx(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = fn(tx.objectStore(storeName));
    tx.oncomplete = () => {
      db.close();
      resolve(req ? req.result : undefined);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Op record shape:
 * { tag, hearing, role, status: "unsent" | "acknowledged" | "rejected", error?, payload, createdAt }
 */
export const putOp = (row) => runTx("ops", "readwrite", (s) => s.put(row));
export const removeOp = (tag) => runTx("ops", "readwrite", (s) => s.delete(tag));
export const listAllOps = () => runTx("ops", "readonly", (s) => s.getAll());
export const listOpsFor = async (hearing, role) => {
  const all = (await listAllOps()) || [];
  return all.filter((x) => x.hearing === hearing && x.role === role);
};

export const setMeta = (key, value) =>
  runTx("meta", "readwrite", (s) => s.put({ key, value }));
export const getMeta = async (key) => {
  const rec = await runTx("meta", "readonly", (s) => s.get(key));
  return rec ? rec.value : null;
};

export const saveSnapshot = (hearing, data) =>
  runTx("snapshots", "readwrite", (s) =>
    s.put({ hearing, data, savedAt: new Date().toISOString() }),
  );
export const loadSnapshot = async (hearing) => {
  const rec = await runTx("snapshots", "readonly", (s) => s.get(hearing));
  return rec ? rec.data : null;
};

export const saveAppeal = (appeal) =>
  runTx("appeals", "readwrite", (s) => s.put(appeal));
export const listAppeals = () =>
  runTx("appeals", "readonly", (s) => s.getAll());
export const deleteAppeal = (id) =>
  runTx("appeals", "readwrite", (s) => s.delete(id));
