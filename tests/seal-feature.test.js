import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CaptureRecorder } from "../capture/recorder.js";
import { evaluateSeal } from "../capture/seal.js";
import { analyseCapture } from "../attribution/report.js";
import { evaluateBudget, explainReason } from "../release/gate.js";
import { presetPolicy } from "../release/policy.js";
import { archiveRecord } from "../archive/evidence.js";

function setup({ designated = true, receipt = true, clockStart = 1000 } = {}) {
  let now = clockStart;
  let emit = () => {};
  const timeline = {
    start: (_origin, callback) => {
      emit = callback;
      return { event: true, longtask: true, "long-animation-frame": false };
    },
    drain() {},
    stop: () => ({})
  };
  const recorder = new CaptureRecorder({
    clock: { timeOrigin: 10000, now: () => now },
    timeline,
    nativeDeadline: 40
  });
  const document = { id: "draft", title: "Draft", revision: 0, blocks: [{ id: "block", text: "one" }] };
  const runId = recorder.start(document, "Seal walkthrough");
  const input = { name: "input", time: clockStart, trusted: true, clock: "dom", control: "text" };
  const ticket = recorder.begin(input, { kind: "replace", target: "block" }, document, {
    nativeRequired: designated
  });
  const key = recorder.commit(ticket, {
    kind: "replace",
    target: "block",
    owner: "writing",
    touched: ["block"],
    document: { ...document, revision: 1, blocks: [{ id: "block", text: "two" }] }
  });
  if (receipt) {
    recorder.acknowledge(key, {
      status: "frame", revision: 1, queued: clockStart,
      firstFrame: clockStart + 4, renderStart: clockStart + 5, applied: clockStart + 6,
      nextFrame: clockStart + 10, observed: clockStart + 10
    });
  }
  return {
    recorder,
    key,
    runId,
    setNow: value => { now = value; },
    emit: row => emit(row),
    frames: { settle: async () => {} },
    nativeEvent: overrides => ({
      type: "event", name: "input", start: clockStart + 1, duration: 20,
      processingStart: clockStart + 3, processingEnd: clockStart + 8,
      interactionId: 42, control: "text", ...overrides
    }),
    manuscript: {
      id: "draft", title: "Draft", revision: 1,
      blocks: [{ id: "block", kind: "paragraph", depth: 0, text: "two" }]
    }
  };
}

test("evaluateSeal treats a recording without designations as ordinary and complete", () => {
  const verdict = evaluateSeal({ operations: [{ id: 1 }], native: [], cutoff: 9 });
  assert.equal(verdict.verdict, "ordinary");
  assert.equal(verdict.status, "ordinary");
  assert.equal(verdict.complete, true);
  assert.deepEqual(verdict.required, []);
  assert.deepEqual(verdict.pending, []);
});

test("evaluateSeal requires the native binding and a matching preview receipt for designated edits", () => {
  const run = {
    cutoff: 1100,
    operations: [{
      id: 1, after: 1, nativeRequired: true,
      input: { name: "input", time: 1000, trusted: true, clock: "dom", control: "text" },
      receipt: { status: "frame", revision: 1 }
    }],
    native: []
  };
  let verdict = evaluateSeal(run);
  assert.equal(verdict.verdict, "pending-supplement");
  assert.equal(verdict.result, "pending");
  assert.deepEqual(verdict.pending, [1]);
  assert.deepEqual(verdict.missing[0].reasons, ["native-event"]);

  run.native.push({
    type: "event", name: "input", start: 1001, duration: 20,
    processingStart: 1003, processingEnd: 1008, interactionId: 42, control: "text"
  });
  verdict = evaluateSeal(run);
  assert.equal(verdict.verdict, "verified");
  assert.equal(verdict.result, "complete");
  assert.deepEqual(verdict.verified, [1]);

  run.operations[0].receipt = { status: "frame", revision: 2 };
  verdict = evaluateSeal(run);
  assert.equal(verdict.verdict, "pending-supplement");
  assert.ok(verdict.missing[0].reasons.includes("preview-receipt"));
});

test("an ordinary recording with no designated edits finishes without waiting on the deadline", async () => {
  const ctx = setup({ designated: false });
  ctx.setNow(1100);
  const run = await ctx.recorder.finish(ctx.frames, {
    wait: () => {
      throw new Error("ordinary recordings must not wait for native evidence");
    }
  });
  assert.equal(run.state, "sealed");
  assert.equal(run.seal.verdict, "ordinary");
  assert.equal(run.operations[0].nativeRequired, false);
  assert.equal(run.operations[0].receipt.status, "frame");
});

test("pre-click edit evidence arriving after the preview receipt is admitted and seals verified", async () => {
  const ctx = setup({ designated: true });
  ctx.setNow(1100);
  let releaseDeadline;
  const deadlineGate = new Promise(resolve => { releaseDeadline = resolve; });
  const finished = ctx.recorder.finish(ctx.frames, { wait: () => deadlineGate, nativeDeadline: 50 });
  await delay(10);
  // The native Event Timing entry for the edit (started at 1001, before the
  // 1100 finish click) is delivered while the seal is waiting.
  ctx.emit(ctx.nativeEvent());
  const run = await finished;
  releaseDeadline();
  assert.equal(run.seal.verdict, "verified");
  assert.equal(run.seal.timedOut, false);
  assert.deepEqual(run.seal.verified, [1]);
  assert.equal(run.native.length, 1);
  assert.equal(run.native[0].interactionId, 42);
  const report = analyseCapture(run);
  assert.equal(report.rows[0].nativeRequired, true);
  assert.equal(report.rows[0].nativeVerified, true);
  const decision = evaluateBudget(report, presetPolicy("editorial"), { id: "draft", revision: 1 });
  assert.equal(decision.status, "pass", JSON.stringify(decision.reasons));
});

test("a designated edit with no native evidence when the deadline elapses issues pending-supplement", async () => {
  const ctx = setup({ designated: true });
  ctx.setNow(1100);
  const run = await ctx.recorder.finish(ctx.frames, { wait: () => Promise.resolve(), nativeDeadline: 1 });
  assert.equal(run.state, "sealed");
  assert.equal(run.seal.verdict, "pending-supplement");
  assert.equal(run.seal.timedOut, true);
  assert.equal(run.seal.complete, false);
  assert.deepEqual(run.seal.pending, [1]);
  assert.deepEqual(run.seal.missing[0].reasons, ["native-event"]);

  const report = analyseCapture(run);
  assert.equal(report.seal.verdict, "pending-supplement");
  assert.equal(report.rows[0].nativeVerified, false);
  const decision = evaluateBudget(report, presetPolicy("editorial"), { id: "draft", revision: 1 });
  assert.equal(decision.status, "hold");
  const finding = decision.reasons.find(reason => reason.code === "native-verification-pending");
  assert.ok(finding, "expected the native-verification-pending hold");
  assert.deepEqual(finding.ids, [1]);
  assert.match(explainReason(finding), /pending supplementary recording/);

  const record = archiveRecord(run, ctx.manuscript, presetPolicy("rehearsal"));
  assert.equal(record.summary.seal, "pending-supplement");
  assert.equal(record.summary.nativeRequired, 1);
  assert.equal(record.summary.nativePending, 1);
  assert.equal(record.summary.status, "hold");
  assert.equal(record.run.seal.verdict, "pending-supplement");
});

test("the cutoff keeps pre-click late evidence but excludes events whose own time is after finish", async () => {
  const ctx = setup({ designated: true });
  ctx.setNow(1100);
  let releaseDeadline;
  const deadlineGate = new Promise(resolve => { releaseDeadline = resolve; });
  const finished = ctx.recorder.finish(ctx.frames, { wait: () => deadlineGate, nativeDeadline: 50 });
  await delay(10);
  // Late delivery for an event that occurred before the click: admitted.
  ctx.emit(ctx.nativeEvent({ start: 1001 }));
  // New events belonging to inputs after the click: rejected from this volume.
  ctx.emit({
    type: "event", name: "input", start: 1150, duration: 18,
    processingStart: 1152, processingEnd: 1156, interactionId: 99, control: "text"
  });
  ctx.emit({ type: "longtask", name: "self", start: 1200, duration: 12, containers: [] });
  const run = await finished;
  releaseDeadline();
  assert.equal(run.seal.verdict, "verified");
  assert.equal(run.excludedAfterClose, 2);
  assert.equal(run.native.length, 1);
  assert.equal(run.native[0].interactionId, 42);
  assert.ok(!run.native.some(row => row.interactionId === 99));
});

test("designation can be toggled on committed edits and is frozen once sealed", async () => {
  const ctx = setup({ designated: false });
  assert.equal(ctx.recorder.designate(ctx.key, true)?.nativeRequired, true);
  assert.deepEqual(ctx.recorder.sealVerdict().required, [1]);
  assert.equal(ctx.recorder.designate(1, false)?.nativeRequired, false);
  assert.deepEqual(ctx.recorder.sealVerdict().required, []);
  assert.equal(ctx.recorder.designate(ctx.key, true)?.id, 1);
  assert.equal(ctx.recorder.designate({ run: "other-run", id: 1 }), null);

  ctx.emit(ctx.nativeEvent());
  ctx.setNow(1100);
  const run = await ctx.recorder.finish(ctx.frames, { wait: () => Promise.resolve() });
  assert.equal(run.seal.verdict, "verified");
  assert.equal(ctx.recorder.designate(1, false), null);
  const lateTicket = ctx.recorder.begin(
    { name: "input", time: 1101, trusted: true, clock: "dom" },
    { kind: "replace", target: "block" },
    ctx.manuscript
  );
  assert.equal(lateTicket, null);
});

test("archive accepts a verified seal and indexes its verdict", async () => {
  const ctx = setup({ designated: true });
  ctx.emit(ctx.nativeEvent());
  ctx.setNow(1100);
  const run = await ctx.recorder.finish(ctx.frames, { wait: () => Promise.resolve() });
  // Evidence already present at the first evaluation, so no waiting occurs.
  assert.equal(run.seal.verdict, "verified");
  const record = archiveRecord(run, ctx.manuscript, presetPolicy("rehearsal"));
  assert.equal(record.summary.seal, "verified");
  assert.equal(record.summary.nativeRequired, 1);
  assert.equal(record.summary.nativePending, 0);
  assert.equal(record.summary.status, "pass");
});
