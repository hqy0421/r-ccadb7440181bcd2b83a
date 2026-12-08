import { NativeTimeline } from "./native.js";
import { evaluateSeal, sealRecording, DEFAULT_NATIVE_DEADLINE_MS } from "./seal.js";

function positiveOption(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export { evaluateSeal, sealRecording } from "./seal.js";

export class CaptureRecorder {
  #clock;
  #timeline;
  #run = null;
  #pending = new Map();
  #nativeLimit;
  #editLimit;
  #nativeDeadline;
  #wait;
  #sealSubscribers = new Set();

  constructor({
    clock = performance,
    timeline = new NativeTimeline(),
    nativeLimit = 12000,
    editLimit = 4000,
    nativeDeadline = DEFAULT_NATIVE_DEADLINE_MS,
    deadline = null,
    sealTimeout = null,
    nativeWait = null,
    wait = null,
    sleep = null
  } = {}) {
    this.#clock = clock;
    this.#timeline = timeline;
    this.#nativeLimit = nativeLimit;
    this.#editLimit = editLimit;
    this.#nativeDeadline = positiveOption(
      nativeDeadline ?? deadline ?? sealTimeout ?? nativeWait,
      DEFAULT_NATIVE_DEADLINE_MS
    );
    this.#wait = typeof wait === "function" ? wait
      : typeof sleep === "function" ? sleep : null;
  }

  get state() {
    return this.#run?.state ?? "idle";
  }

  get seal() {
    return this.#run?.seal ?? null;
  }

  #notifyEvidence() {
    for (const notify of this.#sealSubscribers) {
      try {
        notify();
      } catch {
        // A subscriber must not break evidence collection.
      }
    }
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
      excludedAfterClose: 0,
      cutoff: null,
      seal: null,
      operations: [],
      native: []
    };
    this.#run = run;
    run.capabilities = this.#timeline.start(start, row => {
      // The finish click fixes the cutoff. Evidence that only arrives after the
      // grace wait is still collected when its event happened at/before the
      // cutoff (late preview/native delivery); rows whose own event is after
      // the click belong to the next recording and never enter this volume.
      if (run.cutoff !== null && Number.isFinite(row.start) && row.start > run.cutoff) {
        run.excludedAfterClose++;
        this.#notifyEvidence();
        return;
      }
      if (run.native.length >= this.#nativeLimit) {
        run.omittedNative++;
      } else {
        run.native.push(row);
      }
      this.#notifyEvidence();
    });
    return run.id;
  }

  begin(input, command, document, options = {}) {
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
    const nativeRequired = options.nativeRequired === true ||
      options.requireNative === true || options.verifyNative === true;
    return {
      run: run.id,
      id: run.operations.length + 1,
      input: { ...input },
      dispatch: this.#clock.now(),
      kind: command.kind,
      before: document.revision,
      target: command.target,
      blockCount: document.blocks.length,
      targetLength: document.blocks[position]?.text.length ?? null,
      nativeRequired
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
    this.#notifyEvidence();
  }

  // Designate an already committed edit for native-event acceptance. Accepts
  // the commit key ({ run, id }) or a bare operation id. Only the active
  // recording may be marked; a sealed volume is frozen.
  designate(keyOrId, required = true) {
    const run = this.#run;
    if (!run || (run.state !== "recording" && run.state !== "finishing")) {
      return null;
    }
    const isKey = typeof keyOrId === "object" && keyOrId !== null;
    const id = isKey ? keyOrId.id : keyOrId;
    if (isKey && keyOrId.run && keyOrId.run !== run.id) {
      return null;
    }
    const row = run.operations.find(operation => operation.id === id);
    if (!row) {
      return null;
    }
    row.nativeRequired = required !== false;
    this.#notifyEvidence();
    return { run: run.id, id: row.id, nativeRequired: row.nativeRequired };
  }

  // Aliases for callers using the verification vocabulary.
  requireNative(keyOrId, required = true) {
    return this.designate(keyOrId, required);
  }

  markNativeRequired(keyOrId, required = true) {
    return this.designate(keyOrId, required);
  }

  sealVerdict() {
    return this.#run ? evaluateSeal(this.#run) : null;
  }

  async finish(frames, options = {}) {
    if (this.state !== "recording") {
      throw new Error("No active recording to finish");
    }
    const run = this.#run;
    run.state = "finishing";
    // The boundary is the instant the owner clicked finish, not the later
    // moment the observers are stopped or the deadline expires.
    run.cutoff = this.#clock.now();
    const deadlineMs = positiveOption(
      options.nativeDeadline ?? options.deadline ?? options.sealTimeout ??
        options.nativeWait ?? options.evidenceTimeout ?? options.waitMs,
      this.#nativeDeadline
    );
    const wait = typeof options.wait === "function" ? options.wait
      : typeof options.sleep === "function" ? options.sleep : this.#wait;
    try {
      await frames.settle();
      this.#timeline.drain();
      const seal = await sealRecording(run, {
        deadlineMs,
        wait,
        drain: () => this.#timeline.drain(),
        subscribe: notify => {
          this.#sealSubscribers.add(notify);
          return () => this.#sealSubscribers.delete(notify);
        }
      });
      run.seal = seal;
    } finally {
      run.dropped = this.#timeline.stop();
      run.end = this.#clock.now();
      run.state = "sealed";
      this.#pending.clear();
      this.#sealSubscribers.clear();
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
