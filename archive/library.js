import { archiveRecord } from "./evidence.js";

function resultOf(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Archive request failed"));
  });
}

function committed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Archive write interrupted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("Archive transaction failed"));
  });
}

export class CaptureLibrary {
  #factory;
  #connection = null;
  #opening = null;

  constructor(factory = globalThis.indexedDB) {
    this.#factory = factory;
  }

  async #database() {
    if (this.#connection) {
      return this.#connection;
    }
    if (this.#opening) {
      return this.#opening;
    }
    if (!this.#factory) {
      throw new Error("Local browser storage is unavailable");
    }
    this.#opening = new Promise((resolve, reject) => {
      const request = this.#factory.open("inputspan-editions", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("recordings", { keyPath: "id" });
        const directory = db.createObjectStore("directory", { keyPath: "id" });
        directory.createIndex("epoch", "epoch");
        const editions = db.createObjectStore("editions", { keyPath: "id" });
        editions.createIndex("recording", "measurement.runId");
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.#connection = null;
        };
        this.#connection = db;
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    });
    try {
      return await this.#opening;
    } finally {
      this.#opening = null;
    }
  }

  async save(run, document, policy) {
    const record = archiveRecord(run, document, policy);
    const db = await this.#database();
    const tx = db.transaction(["recordings", "directory"], "readwrite");
    const done = committed(tx);
    tx.objectStore("recordings").put(record);
    tx.objectStore("directory").put(record.summary);
    await done;
    return record.summary;
  }

  async list() {
    const db = await this.#database();
    const tx = db.transaction("directory", "readonly");
    const rows = await resultOf(tx.objectStore("directory").index("epoch").getAll());
    return rows.reverse();
  }

  async get(id) {
    const db = await this.#database();
    const tx = db.transaction("recordings", "readonly");
    const row = await resultOf(tx.objectStore("recordings").get(id));
    if (!row) {
      throw new Error("Recording no longer exists in this browser");
    }
    return row;
  }

  async fileEdition(edition) {
    const db = await this.#database();
    const tx = db.transaction(["recordings", "editions"], "readwrite");
    const done = committed(tx);
    const recording = await resultOf(tx.objectStore("recordings").getKey(edition.measurement.runId));
    if (!recording) {
      tx.abort();
      await done.catch(() => {});
      throw new Error("Archive the release evidence before issuing its edition");
    }
    tx.objectStore("editions").add(edition);
    await done;
  }

  async editionsFor(id) {
    const db = await this.#database();
    const tx = db.transaction("editions", "readonly");
    const editions = await resultOf(tx.objectStore("editions").index("recording").getAll(id));
    return editions.sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  }
}
