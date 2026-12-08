import { NativeTimeline } from "./native.js";

export class CaptureRecorder {
  #clock;
  #timeline;
  #run = null;
  #pending = new Map();
  #nativeLimit;
  #editLimit;

  constructor({
    clock = performance,
    timeline = new NativeTimeline(),
    nativeLimit = 12000,
    editLimit = 4000
  } = {}) {
    this.#clock = clock;
    this.#timeline = timeline;
    this.#nativeLimit = nativeLimit;
    this.#editLimit = editLimit;
  }

  get state() {
    return this.#run?.state ?? "idle";
  }

  start(document, label = "") {
    if (this.state === "recording" || this.state === "finishing") {
      throw new Error("Finish the current recording first");
    }
    this.#pending.clear();
    const start = this.#clock.now();
    const run = {
      version: 1,
      id: crypto.randomUUID(),
      label: label.trim().slice(0, 80) || document.title,
      origin: this.#clock.timeOrigin,
      documentId: document.id,
      firstRevision: document.revision,
      lastRevision: document.revision,
      start,
      end: null,
      state: "recording",
      capabilities: {},
      dropped: {},
      omittedNative: 0,
      omittedEdits: 0,
      operations: [],
      native: []
    };
    this.#run = run;
    run.capabilities = this.#timeline.start(start, row => {
      if (run.native.length >= this.#nativeLimit) {
        run.omittedNative++;
      } else {
        run.native.push(row);
      }
    });
    return run.id;
  }

  begin(input, command, document) {
    if (this.state !== "recording") {
      return null;
    }
    const run = this.#run;
    if (document.id !== run.documentId || document.revision !== run.lastRevision) {
      throw new Error("Recording lineage differs from the editor");
    }
    if (run.operations.length >= this.#editLimit) {
      return { overflow: true, run: run.id };
    }
    const position = document.blocks.findIndex(block => block.id === command.target);
    return {
      run: run.id,
      id: run.operations.length + 1,
      input: { ...input },
      dispatch: this.#clock.now(),
      kind: command.kind,
      before: document.revision,
      target: command.target,
      blockCount: document.blocks.length,
      targetLength: document.blocks[position]?.text.length ?? null
    };
  }

  commit(ticket, edit) {
    if (!ticket || !edit || this.state !== "recording" || this.#run.id !== ticket.run) {
      return null;
    }
    this.#run.lastRevision = edit.document.revision;
    if (ticket.overflow) {
      this.#run.omittedEdits++;
      return null;
    }
    const row = {
      ...ticket,
      after: edit.document.revision,
      owner: edit.owner,
      touched: edit.touched.slice(),
      committed: this.#clock.now(),
      receipt: null
    };
    this.#run.operations.push(row);
    this.#pending.set(row.id, row);
    return { run: ticket.run, id: row.id };
  }

  acknowledge(key, receipt) {
    if (!key || this.#run?.id !== key.run) {
      return;
    }
    const row = this.#pending.get(key.id);
    if (!row || receipt.revision !== row.after) {
      return;
    }
    row.receipt = { ...receipt };
    this.#pending.delete(key.id);
  }

  async finish(frames) {
    if (this.state !== "recording") {
      throw new Error("No active recording to finish");
    }
    const run = this.#run;
    run.state = "finishing";
    try {
      await frames.settle();
    } finally {
      run.dropped = this.#timeline.stop();
      run.end = this.#clock.now();
      run.state = "sealed";
      this.#pending.clear();
    }
    return this.snapshot();
  }

  snapshot() {
    if (!this.#run) {
      return null;
    }
    if (this.state === "recording") {
      this.#timeline.drain();
    }
    return structuredClone(this.#run);
  }
}
