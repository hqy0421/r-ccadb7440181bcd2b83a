import { bindEvents } from "../attribution/events.js";

// Seal verdicts for a recording volume.
//
// ordinary:          no edit was designated for native-event acceptance, so the
//                    recording finishes on the old path without waiting.
// verified:          every designated edit has its complete evidence chain
//                    (trusted dom input, matching native Event Timing record and
//                    a revision-matching preview receipt) inside the deadline.
// pending-supplement: the deadline elapsed and at least one designated edit is
//                    still missing evidence; the volume is issued as a
//                    "pending supplementary recording" (待补录).
export const SEAL_VERDICT = Object.freeze({
  ORDINARY: "ordinary",
  VERIFIED: "verified",
  PENDING_SUPPLEMENT: "pending-supplement"
});

// Short alias vocabulary for callers/tests that speak of the seal status.
export const SEAL_STATUS = Object.freeze({
  ORDINARY: "ordinary",
  COMPLETE: "complete",
  PENDING: "pending",
  SUPPLEMENT: "pending-supplement"
});

export const SEAL_LABELS = Object.freeze({
  ordinary: "Ordinary recording",
  verified: "Native-event verification complete",
  complete: "Native-event verification complete",
  "pending-supplement": "Pending supplementary recording",
  pending: "Pending supplementary recording"
});

// Default bound for late native-event evidence after the finish click.
export const DEFAULT_NATIVE_DEADLINE_MS = 2000;

// Default waiter backed by a real timer; tests inject their own wait.
export function defaultWait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function positiveNumber(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function deadlineFrom(options) {
  return positiveNumber(
    options?.deadlineMs ?? options?.nativeDeadline ?? options?.deadline ??
      options?.sealTimeout ?? options?.nativeWait ?? options?.evidenceTimeout ??
      options?.waitMs ?? options?.graceMs,
    DEFAULT_NATIVE_DEADLINE_MS
  );
}

function waitFrom(options) {
  if (typeof options?.wait === "function") {
    return options.wait;
  }
  if (typeof options?.sleep === "function") {
    return options.sleep;
  }
  if (typeof options?.delay === "function") {
    return options.delay;
  }
  return defaultWait;
}

export function sealLabel(verdict) {
  return SEAL_LABELS[verdict] ?? (verdict ? String(verdict) : "Sealed recording");
}

export function isNativeRequired(operation) {
  return operation?.nativeRequired === true ||
    operation?.requireNative === true ||
    operation?.verifyNative === true;
}

// Evaluate the seal for the run against the evidence collected so far.
// Pure: never waits and never mutates the run.
export function evaluateSeal(run, options = {}) {
  const deadlineMs = deadlineFrom(options);
  const operations = Array.isArray(run?.operations) ? run.operations : [];
  const native = Array.isArray(run?.native) ? run.native : [];
  const required = operations.filter(isNativeRequired);
  const base = {
    version: 1,
    kind: "inputspan/seal-v1",
    deadlineMs,
    cutoff: Number.isFinite(run?.cutoff) ? run.cutoff : null,
    excludedAfterClose: Number.isSafeInteger(run?.excludedAfterClose) ? run.excludedAfterClose : 0
  };

  if (!required.length) {
    return {
      ...base,
      verdict: SEAL_VERDICT.ORDINARY,
      status: SEAL_VERDICT.ORDINARY,
      state: SEAL_VERDICT.ORDINARY,
      outcome: SEAL_VERDICT.ORDINARY,
      code: SEAL_VERDICT.ORDINARY,
      result: SEAL_STATUS.ORDINARY,
      complete: true,
      issued: true,
      supplementRequired: false,
      required: [],
      verified: [],
      pending: [],
      missing: []
    };
  }

  const bindings = bindEvents(operations, native);
  const verified = [];
  const missing = [];
  for (const op of required) {
    const nativeEvent = bindings.byOperation.get(op.id) ?? null;
    const receipt = op.receipt ?? null;
    const receiptReady = receipt?.status === "frame" && receipt.revision === op.after;
    const reasons = [];
    if (!nativeEvent) {
      reasons.push("native-event");
    }
    if (!receiptReady) {
      reasons.push("preview-receipt");
    }
    if (op.input?.trusted !== true || op.input?.clock !== "dom") {
      reasons.push("trusted-input");
    }
    if (!reasons.length) {
      verified.push(op.id);
    } else {
      missing.push({
        id: op.id,
        reasons,
        native: nativeEvent !== null,
        receipt: receiptReady
      });
    }
  }

  const complete = missing.length === 0;
  const verdict = complete ? SEAL_VERDICT.VERIFIED : SEAL_VERDICT.PENDING_SUPPLEMENT;
  return {
    ...base,
    verdict,
    status: verdict,
    state: verdict,
    outcome: complete ? "issued" : "pending-supplement",
    code: verdict,
    result: complete ? SEAL_STATUS.COMPLETE : SEAL_STATUS.PENDING,
    complete,
    issued: complete,
    supplementRequired: !complete,
    required: required.map(op => op.id),
    verified,
    pending: missing.map(item => item.id),
    missing
  };
}

// Aliases for callers that name the pure verdict differently.
export const sealVerdict = evaluateSeal;
export const createSealVerdict = evaluateSeal;

// Bounded wait for late evidence.
//
// The finish click has already fixed run.cutoff. Evidence rows timestamped at or
// before the cutoff may still be delivered by the native observers after the
// preview receipt; this loop drains the timeline and re-evaluates as soon as
// evidence arrives. It returns early with "verified" once every designated
// edit is complete, and otherwise returns "pending-supplement" when the deadline
// elapses. Record collection enforces the cutoff; this function only waits and
// evaluates.
export async function sealRecording(run, options = {}) {
  const deadlineMs = deadlineFrom(options);
  const wait = waitFrom(options);
  const drain = typeof options.drain === "function" ? options.drain : () => {};
  const subscribe = typeof options.subscribe === "function" ? options.subscribe : null;

  drain();
  let verdict = evaluateSeal(run, { deadlineMs });
  if (verdict.verdict === SEAL_VERDICT.ORDINARY || verdict.complete) {
    return { ...verdict, timedOut: false, waitedMs: 0 };
  }

  let deadlineReached = false;
  const deadlinePromise = Promise.resolve(wait(deadlineMs)).then(() => {
    deadlineReached = true;
  });

  let resolveWake = null;
  const dispatch = () => resolveWake?.();
  const unsubscribe = subscribe ? subscribe(dispatch) : null;

  try {
    for (;;) {
      drain();
      verdict = evaluateSeal(run, { deadlineMs });
      if (verdict.complete) {
        return { ...verdict, timedOut: false };
      }
      if (deadlineReached) {
        return { ...evaluateSeal(run, { deadlineMs }), timedOut: true };
      }
      const wake = new Promise(resolve => {
        resolveWake = resolve;
      });
      await Promise.race([wake, deadlinePromise]);
      resolveWake = null;
    }
  } finally {
    unsubscribe?.();
  }
}

export const settleSeal = sealRecording;
export const settleNativeEvidence = sealRecording;
