import assert from "node:assert/strict";
import { test } from "node:test";
import { CaptureRecorder } from "../capture/recorder.js";
import { PreviewFrames } from "../capture/frames.js";
import { NativeTimeline } from "../capture/native.js";
import { InputOrigin, describeInput } from "../capture/input.js";
import { bindEvents, nativePhases } from "../attribution/events.js";
import { partitionTasks } from "../attribution/intervals.js";

function trusted(name, timeStamp, target) {
  return { type: name, timeStamp, target, isTrusted: true };
}

test("input source is retained only for an eligible event on the same control", () => {
  const clock = { now: () => 350, timeOrigin: 10000 };
  const editor = { dataset: { control: "text" } };
  const other = { dataset: { control: "other" } };
  const origin = new InputOrigin(clock);
  origin.key(trusted("keydown", 10300, editor));
  origin.before(trusted("beforeinput", 310, editor));
  const start = origin.consume(trusted("input", 320, editor));
  assert.equal(start.name, "keydown");
  assert.equal(start.time, 300);
  assert.equal(start.control, "text");
  assert.equal(origin.consume(trusted("input", 322, editor)).name, "input");
  origin.key(trusted("keydown", 330, other));
  assert.equal(origin.consume(trusted("input", 340, editor)).name, "input");
  assert.equal(describeInput(trusted("keydown", 400, editor), clock).clock, "dispatch");
});

test("preview confirms a revision on the next animation callback and bounds an absent callback", async () => {
  const queue = new Map();
  let id = 0;
  let now = 0;
  const frames = new PreviewFrames({
    request: callback => { queue.set(++id, callback); return id; },
    cancel: handle => queue.delete(handle),
    clock: { now: () => now }
  });
  const fire = (key, time) => {
    now = time;
    const callback = queue.get(key);
    queue.delete(key);
    callback(time);
  };
  const receipts = [];
  frames.schedule({ revision: 3 }, doc => ({ displayed: doc.revision }), receipt => receipts.push(receipt));
  fire(1, 12);
  assert.equal(receipts.length, 0);
  fire(2, 23);
  assert.equal(await frames.settle(), true);
  assert.deepEqual(receipts[0], {
    revision: 3, status: "frame", queued: 0, firstFrame: 12, renderStart: 12, applied: 12,
    nextFrame: 23, observed: 23, detail: { displayed: 3 }
  });
  frames.schedule({ revision: 4 }, () => { throw new Error("render failure"); },
    receipt => receipts.push(receipt));
  fire(3, 30);
  assert.equal(receipts[1].status, "render-error");
  frames.schedule({ revision: 5 }, () => ({}), receipt => receipts.push(receipt));
  assert.equal(await frames.settle(1), false);
  frames.dispose();
  assert.equal(queue.size, 0);
});

test("native observers drain, scope previous tasks and keep loss visible", () => {
  const pipes = [];
  class Stub {
    static supportedEntryTypes = ["event", "longtask"];
    constructor(notify) {
      this.notify = notify;
      this.rows = [];
      pipes.push(this);
    }
    observe({ type, durationThreshold }) {
      this.type = type;
      if (type === "event") assert.equal(durationThreshold, 16);
    }
    takeRecords() { return this.rows.splice(0); }
    disconnect() { this.closed = true; }
  }
  const native = new NativeTimeline(Stub);
  const events = [];
  assert.deepEqual(native.start(100, row => events.push(row)), {
    event: true, longtask: true, "long-animation-frame": false
  });
  const [eventPipe, taskPipe] = pipes;
  eventPipe.notify({ getEntries: () => [] }, eventPipe, { droppedEntriesCount: 3 });
  taskPipe.rows.push({ name: "self", startTime: 25, duration: 50 });
  taskPipe.rows.push({ name: "self", startTime: 80, duration: 50 });
  assert.deepEqual(native.stop(), { event: 3 });
  assert.deepEqual(events, [{ type: "longtask", name: "self", start: 80, duration: 50, containers: [] }]);
  assert.ok(pipes.every(pipe => pipe.closed));
});

test("recorder skips no-ops and accepts only the matching revision receipt", async () => {
  let now = 50;
  let observe;
  const recorder = new CaptureRecorder({
    clock: { timeOrigin: 1000, now: () => now },
    nativeLimit: 1,
    timeline: {
      start: (time, callback) => { observe = callback; return { event: true, longtask: true }; },
      drain() {},
      stop: () => ({ event: 2 })
    }
  });
  const document = { id: "draft", title: "Draft", revision: 10, blocks: [{ id: "block", text: "one" }] };
  recorder.start(document);
  const command = { kind: "replace", target: "block" };
  const input = { name: "keydown", time: 50, trusted: true };
  recorder.commit(recorder.begin(input, command, document), null);
  now = 55;
  const key = recorder.commit(recorder.begin(input, command, document), {
    ...command, owner: "writing", touched: ["block"], document: { ...document, revision: 11 }
  });
  assert.equal(key.id, 1);
  recorder.acknowledge(key, { revision: 12, status: "frame" });
  assert.equal(recorder.snapshot().operations[0].receipt, null);
  observe({ type: "longtask" });
  observe({ type: "longtask" });
  const run = await recorder.finish({ settle: () => {
    recorder.acknowledge(key, { revision: 11, status: "frame" });
  } });
  assert.equal(run.state, "sealed");
  assert.equal(run.omittedNative, 1);
  assert.equal(run.lastRevision, 11);
  assert.equal(run.operations[0].receipt.revision, 11);
});

test("task splitting conserves the busy timeline even with duplicate task evidence", () => {
  const result = partitionTasks(
    [{ start: 5, end: 30 }, { start: 20, end: 30 }, { start: 45, end: 60 }],
    [{ id: 1, start: 10, end: 22 }, { id: 2, start: 16, end: 52 }]
  );
  assert.equal(result.exclusive, 21);
  assert.equal(result.shared, 6);
  assert.equal(result.unclaimed, 13);
  assert.equal(result.accounts.get(1).exclusive, 6);
  assert.equal(result.accounts.get(2).exclusive, 15);
});

test("event binding keeps each native event unique and ignores a different control", () => {
  const op = (id, control) => ({ id, input: { name: "click", time: 10, trusted: true, clock: "dom", control } });
  const native = { type: "event", name: "click", start: 10, control: "tool",
    interactionId: 22, duration: 24, processingStart: 12, processingEnd: 14 };
  const { byOperation } = bindEvents([op(1, "editor"), op(2, "tool"), op(3, "tool")], [native]);
  assert.equal(byOperation.size, 1);
  assert.deepEqual(nativePhases(byOperation.get(2)), {
    interaction: 22, inputDelay: 2, processing: 2, duration: 24, presentationEstimate: 20
  });
});
