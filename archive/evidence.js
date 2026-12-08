import { readManuscript } from "../editor/manuscript.js";
import { commandInfo } from "../editor/commands.js";
import { readPolicy } from "../release/policy.js";
import { analyseCapture } from "../attribution/report.js";
import { evaluateBudget } from "../release/gate.js";

function finite(value, name, minimum = 0) {
  if (!Number.isFinite(value) || value < minimum) {
    throw new TypeError("Invalid evidence field " + name);
  }
}

function integer(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError("Invalid evidence count " + name);
  }
}

function checkNative(entry) {
  finite(entry.start, "start");
  finite(entry.duration, "duration");
  switch (entry.type) {
    case "event":
      finite(entry.processingStart, "processingStart", entry.start);
      finite(entry.processingEnd, "processingEnd", entry.processingStart);
      integer(entry.interactionId, "interactionId");
      if (typeof entry.name !== "string") {
        throw new Error("Missing native event type");
      }
      break;
    case "longtask":
      if (!Array.isArray(entry.containers)) {
        throw new Error("Missing task attribution list");
      }
      break;
    case "long-animation-frame":
      if (!Array.isArray(entry.scripts)) {
        throw new Error("Missing animation script list");
      }
      for (const script of entry.scripts) {
        finite(script.start, "script.start");
        finite(script.duration, "script.duration");
      }
      break;
    default:
      throw new Error("Unknown native evidence kind");
  }
}

function checkOperation(operation, ordinal, run) {
  if (operation.run !== run.id || operation.id !== ordinal) {
    throw new Error("Operation key does not belong to this recording");
  }
  const info = commandInfo(operation.kind);
  if (operation.owner !== info.owner) {
    throw new Error("Unknown owner for the recorded command");
  }
  integer(operation.before, "before");
  if (operation.after !== operation.before + 1) {
    throw new Error("Invalid revision step");
  }
  if (!Array.isArray(operation.touched) || !operation.touched.length) {
    throw new Error("An edit must identify changed blocks");
  }
  finite(operation.input.time, "input.time");
  finite(operation.dispatch, "dispatch", run.start);
  finite(operation.committed, "committed", operation.dispatch);
  if (typeof operation.input.trusted !== "boolean") {
    throw new Error("Missing trusted input flag");
  }
  const receipt = operation.receipt;
  if (!receipt) {
    return;
  }
  if (receipt.revision !== operation.after) {
    throw new Error("Preview revision differs from edit revision");
  }
  if (receipt.status === "render-error") {
    return;
  }
  if (receipt.status !== "frame") {
    throw new Error("Unknown preview receipt");
  }
  finite(receipt.queued, "queued", operation.committed);
  finite(receipt.firstFrame, "firstFrame");
  finite(receipt.renderStart, "renderStart", receipt.queued);
  finite(receipt.applied, "applied", receipt.renderStart);
  finite(receipt.nextFrame, "nextFrame", receipt.firstFrame);
  finite(receipt.observed, "observed", receipt.applied);
}

export function inspectEvidence(run) {
  if (run?.version !== 1 || run.state !== "sealed" || typeof run.id !== "string") {
    throw new Error("A sealed v1 recording is required");
  }
  finite(run.start, "run.start");
  finite(run.end, "run.end", run.start);
  finite(run.origin, "time origin");
  integer(run.omittedEdits, "omittedEdits");
  integer(run.omittedNative, "omittedNative");
  if (!Array.isArray(run.operations) || !Array.isArray(run.native)) {
    throw new Error("Missing raw evidence");
  }
  if (run.operations.length > 4000 || run.native.length > 12000) {
    throw new RangeError("Recording exceeds archive capacity");
  }
  let revision = run.firstRevision;
  for (const [index, operation] of run.operations.entries()) {
    checkOperation(operation, index + 1, run);
    if (operation.before !== revision) {
      throw new Error("Gap in retained operations");
    }
    revision = operation.after;
  }
  if (revision + run.omittedEdits !== run.lastRevision) {
    throw new Error("Missing document changes");
  }
  for (const entry of run.native) {
    checkNative(entry);
  }
  for (const count of Object.values(run.dropped)) {
    integer(count, "dropped count");
  }
  return run;
}

export function archiveRecord(input, draft, limits) {
  const run = inspectEvidence(input);
  const document = readManuscript(draft);
  if (document.id !== run.documentId || document.revision !== run.lastRevision) {
    throw new Error("Seal the recording with its final document");
  }
  const policy = readPolicy(limits);
  const report = analyseCapture(run);
  const decision = evaluateBudget(report, policy, document);
  const seal = run.seal ? {
    verdict: run.seal.verdict,
    status: run.seal.status,
    complete: run.seal.complete,
    timedOut: run.seal.timedOut === true,
    required: run.seal.required ?? [],
    verified: run.seal.verified ?? [],
    pending: run.seal.pending ?? [],
    missing: run.seal.missing ?? []
  } : { verdict: "ordinary", status: "ordinary", complete: true, required: [], verified: [], pending: [], missing: [] };
  return {
    id: run.id,
    saved: Date.now(),
    run,
    document,
    policy,
    summary: {
      id: run.id,
      title: run.label,
      documentTitle: document.title,
      documentId: document.id,
      revision: document.revision,
      status: decision.status,
      seal: seal.verdict,
      sealComplete: seal.complete,
      nativeRequired: seal.required.length,
      nativePending: seal.pending.length,
      operations: report.rows.length,
      epoch: run.origin + run.start,
      duration: run.end - run.start,
      owners: report.owners.map(item => item.owner)
    }
  };
}
