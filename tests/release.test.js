import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { EditingSession } from "../editor/session.js";
import { inspectEvidence, archiveRecord } from "../archive/evidence.js";
import { compareRuns, compareDocuments } from "../archive/compare.js";
import { analyseCapture } from "../attribution/report.js";
import { presetPolicy } from "../release/policy.js";
import { evaluateBudget } from "../release/gate.js";
import { issueEdition, digestText, editionFilename } from "../release/edition.js";
import { openAssets } from "../host/assets.js";
import { serve } from "../host/server.js";
import { fileURLToPath } from "node:url";

const sample = JSON.parse(await readFile(new URL("../samples/field-notes.json", import.meta.url), "utf8"));
const draft = new EditingSession(sample).dispatch({ kind: "replace", text: "A rising tide" }).document;

function sealed(elapsed = 40) {
  return {
    version: 1, id: "measurement-" + elapsed, label: "Proof", state: "sealed", documentId: "field-notes",
    firstRevision: 0, lastRevision: 1, origin: 100, start: 10, end: 155,
    capabilities: { event: true, longtask: true }, omittedNative: 0, omittedEdits: 0, dropped: {},
    native: [],
    operations: [{
      id: 1, run: "measurement-" + elapsed, kind: "replace", owner: "writing", target: "arrival",
      touched: ["arrival"], before: 0, after: 1, dispatch: 22, committed: 26,
      input: { name: "keydown", trusted: true, time: 20, clock: "dom" },
      receipt: {
        status: "frame", revision: 1, queued: 26, firstFrame: 30, renderStart: 32,
        applied: 34, nextFrame: 20 + elapsed, observed: 20 + elapsed
      }
    }]
  };
}

test("release authorizes the current revision and fingerprints source evidence", async () => {
  const run = sealed();
  const policy = presetPolicy("editorial");
  const edition = await issueEdition(draft, run, policy);
  assert.equal(edition.approval.decision.status, "pass");
  assert.equal(edition.approval.evidenceDigest, await digestText(JSON.stringify(run)));
  assert.equal(edition.measurement.owners[0].latency.p95, 40);
  assert.match(edition.body, /A rising tide/);
  assert.match(editionFilename(edition), /^field-notes-r1-.*\.json$/);
  await assert.rejects(issueEdition({ ...draft, revision: 2 }, run, policy), /current draft differs/);
  const altered = { ...run, firstRevision: 1 };
  await assert.rejects(issueEdition(draft, altered, policy), /broken revision trail/);
});

test("a separate budget can block a measured edit while missing evidence only holds it", async () => {
  const policy = presetPolicy("editorial");
  policy.owners.writing.latency = 39;
  const run = sealed();
  assert.equal(evaluateBudget(analyseCapture(run), policy, draft).status, "block");
  await assert.rejects(issueEdition(draft, run, policy), /40\.0 ms exceeds 39 ms/);
  run.operations[0].receipt = null;
  const hold = evaluateBudget(analyseCapture(run), policy, draft);
  assert.equal(hold.status, "hold");
  assert.ok(hold.reasons.some(row => row.code === "unconfirmed-edit"));
  run.operations[0].receipt = sealed().operations[0].receipt;
  run.omittedNative = 1;
  assert.equal(evaluateBudget(analyseCapture(run), presetPolicy("editorial"), draft).status, "hold");
});

test("archive indexes the same decision and compares measurements without mutating them", () => {
  const baseline = sealed();
  const current = sealed(85);
  const policy = presetPolicy("editorial");
  const record = archiveRecord(baseline, draft, policy);
  assert.equal(record.summary.status, "pass");
  const measure = compareRuns(record.run, current);
  assert.deepEqual(measure.changes[0].latency, { before: 40, after: 85, change: 45, ratio: 2.125 });
  assert.deepEqual(compareDocuments(sample, draft), [
    { kind: "revised", id: "arrival", fields: ["text"], from: 0, index: 0 }
  ]);
  current.operations[0].receipt.revision++;
  assert.throws(() => inspectEvidence(current), /Preview revision/);
});

test("local server serves the known module graph and honors conditional reads", async () => {
  const source = fileURLToPath(new URL("../", import.meta.url));
  const files = await openAssets(source);
  assert.ok(files.get("/workbench/application.js").edges.includes("capture/recorder.js"));
  const app = await serve({ port: 0 });
  try {
    const index = await fetch(app.url + "/");
    assert.match(await index.text(), /InputSpan/);
    const path = app.url + "/capture/native.js";
    const head = await fetch(path, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.match(head.headers.get("content-type"), /javascript/);
    assert.equal(await head.text(), "");
    const unchanged = await fetch(path, { headers: { "If-None-Match": head.headers.get("etag") } });
    assert.equal(unchanged.status, 304);
    const absent = await fetch(app.url + "/unlisted-file.txt");
    assert.equal(absent.status, 404);
  } finally {
    await app.close();
  }
});
