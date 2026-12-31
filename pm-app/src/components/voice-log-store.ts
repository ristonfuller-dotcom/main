"use client";

// Recordings for the daily log, kept on this phone (IndexedDB) from the first second he
// talks until the log is saved: a dropped signal, a closed page or a dead battery doesn't
// lose them. The sound is written a second at a time, so a cut-off recording keeps all but
// its last moment. If the browser won't store anything, memory is used and kept is false.
import type { Take } from "@/lib/voice-log";

export type TakeStore = {
  /** False when recordings only last as long as this page. */
  kept: boolean;
  put(t: Take): Promise<void>;
  get(id: string): Promise<Take | undefined>;
  all(ownerId: string): Promise<Take[]>;
  addPart(id: string, n: number, bytes: ArrayBuffer): Promise<void>;
  sound(t: Take): Promise<Blob>;
  remove(id: string): Promise<void>;
};

const DB = "jm-voice-log";
const byAge = (a: Take, b: Take) => a.startedAt - b.startedAt;

const done = (tx: IDBTransaction) =>
  new Promise<void>((ok, no) => {
    tx.oncomplete = () => ok();
    tx.onerror = tx.onabort = () => no(tx.error ?? new Error("Storage failed"));
  });
const got = <T,>(r: IDBRequest<T>) =>
  new Promise<T>((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });

function open(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const r = window.indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("takes", { keyPath: "id" });
      r.result.createObjectStore("parts"); // key: [take id, number]
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
    r.onblocked = () => no(new Error("blocked"));
  });
}

const partsOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

function onDisk(db: IDBDatabase): TakeStore {
  const write = (names: string[], fn: (tx: IDBTransaction) => void) => {
    const tx = db.transaction(names, "readwrite");
    fn(tx);
    return done(tx);
  };
  return {
    kept: true,
    put: (t) => write(["takes"], (tx) => void tx.objectStore("takes").put(t)),
    get: (id) => got(db.transaction("takes").objectStore("takes").get(id) as IDBRequest<Take | undefined>),
    all: async (ownerId) => (await got(db.transaction("takes").objectStore("takes").getAll() as IDBRequest<Take[]>)).filter((t) => t.ownerId === ownerId).sort(byAge),
    addPart: (id, n, bytes) => write(["parts"], (tx) => void tx.objectStore("parts").put(bytes, [id, n])),
    sound: async (t) => new Blob(await got(db.transaction("parts").objectStore("parts").getAll(partsOf(t.id)) as IDBRequest<ArrayBuffer[]>), { type: t.mime }),
    remove: (id) =>
      write(["takes", "parts"], (tx) => {
        tx.objectStore("takes").delete(id);
        tx.objectStore("parts").delete(partsOf(id));
      }),
  };
}

function inMemory(): TakeStore {
  const takes = new Map<string, Take>();
  const parts = new Map<string, ArrayBuffer[]>();
  return {
    kept: false,
    put: async (t) => void takes.set(t.id, t),
    get: async (id) => takes.get(id),
    all: async (ownerId) => [...takes.values()].filter((t) => t.ownerId === ownerId).sort(byAge),
    addPart: async (id, n, bytes) => {
      const list = parts.get(id) ?? [];
      list[n] = bytes;
      parts.set(id, list);
    },
    sound: async (t) => new Blob((parts.get(t.id) ?? []).filter(Boolean), { type: t.mime }),
    remove: async (id) => {
      takes.delete(id);
      parts.delete(id);
    },
  };
}

let store: Promise<TakeStore> | null = null;
export function takeStore(): Promise<TakeStore> {
  return (store ??= open().then(onDisk, () => inMemory()));
}
