import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { EditingSession } from "../editor/session.js";
import { readManuscript, selectionRange, plainEdition } from "../editor/manuscript.js";
import { ManuscriptIndex } from "../editor/outline.js";
import { availableCommands } from "../editor/commands.js";

const fieldNotes = JSON.parse(await readFile(new URL("../samples/field-notes.json", import.meta.url), "utf8"));

test("sample commands preserve the manuscript and revise the original stable targets", () => {
  const session = new EditingSession(fieldNotes);
  const before = session.document;
  session.select("tide");
  const move = session.dispatch({ kind: "moveDown" });
  assert.deepEqual(move.touched, ["tide", "staff"]);
  assert.equal(move.document.blocks[2].id, "tide");
  assert.equal(move.owner, "structure");
  assert.equal(move.document.revision, 1);
  assert.equal(before.blocks[1].id, "tide");
  assert.ok(Object.isFrozen(before.blocks[1]));
});

test("split, join and edition avoid splitting surrogate pairs", () => {
  const session = new EditingSession(fieldNotes);
  session.dispatch({ kind: "replace", text: "南🌊岸" });
  assert.throws(() => selectionRange("南🌊岸", 2, 2), /character/);
  const split = session.dispatch({ kind: "split", start: 3, end: 3 });
  assert.equal(split.document.blocks[0].text, "南🌊");
  assert.equal(split.document.blocks[1].text, "岸");
  assert.equal(split.caret, 0);
  assert.deepEqual(split.touched, ["arrival", split.focus]);
  const joined = session.dispatch({ kind: "join", target: "arrival" });
  assert.match(plainEdition(joined.document), /# 南🌊 岸/);
});

test("undo and redo create newer revisions and preserve the original contents", () => {
  const session = new EditingSession(fieldNotes, 2);
  const original = session.document;
  assert.equal(session.dispatch({ kind: "undo" }), null);
  assert.equal(session.dispatch({ kind: "replace", text: original.blocks[0].text }), null);
  const changed = session.dispatch({ kind: "replace", text: "Dawn" });
  assert.equal(session.history.undoLabel, "Revise text");
  const undone = session.dispatch({ kind: "undo" });
  assert.equal(undone.document.revision, 2);
  assert.deepEqual(undone.document, { ...original, revision: 2 });
  assert.equal(session.history.redoCount, 1);
  assert.deepEqual(session.dispatch({ kind: "redo" }).document, { ...changed.document, revision: 3 });
  session.dispatch({ kind: "undo" });
  session.dispatch({ kind: "note" });
  assert.equal(session.history.redoCount, 0);
  assert.equal(availableCommands(session.document, session.focus, session.history).moveUp, false);
});

test("outline keeps section ancestry and search uses all terms within one block", () => {
  const index = new ManuscriptIndex(readManuscript(fieldNotes));
  assert.deepEqual(index.breadcrumb("transect"), ["Arrival at the south inlet", "Return survey"]);
  assert.equal(index.outline.at(-1).parent, "arrival");
  assert.deepEqual(index.search("BAnk observations").map(hit => hit.blockId), ["transect"]);
  assert.deepEqual(index.search("silt staff"), []);
  assert.throws(() => readManuscript({ ...fieldNotes, blocks: [fieldNotes.blocks[0], fieldNotes.blocks[0]] }), /Duplicate/);
});
