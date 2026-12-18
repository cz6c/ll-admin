/**
 * 高清修复模型 IndexedDB 缓存
 * 职责：按 model.id 存取 ArrayBuffer（与下载 URL 无关）
 */

const DB_NAME = "super-resolution-models";
const DB_VERSION = 1;
const STORE = "models";

type CachedRow = { id: string; data: ArrayBuffer; cachedAt: number };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error || new Error("idb_open_failed"));
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
  });
}

/** 读取缓存；未命中返回 null */
export async function getCachedModel(id: string): Promise<ArrayBuffer | null> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(id);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const row = req.result as CachedRow | undefined;
        resolve(row?.data ?? null);
      };
    });
  } finally {
    db.close();
  }
}

/** 写入 / 覆盖缓存 */
export async function putCachedModel(id: string, data: ArrayBuffer): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const row: CachedRow = { id, data, cachedAt: Date.now() };
      const req = tx.objectStore(STORE).put(row);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** 是否已缓存（不读出整包字节） */
export async function hasCachedModel(id: string): Promise<boolean> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getKey(id);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result != null);
    });
  } finally {
    db.close();
  }
}

/** 删除单个模型缓存 */
export async function deleteCachedModel(id: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const req = tx.objectStore(STORE).delete(id);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
