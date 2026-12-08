import { followingId, positionOf, readManuscript, selectionRange } from "./manuscript.js";

const catalogue = Object.freeze({
  replace: { label: "Revise text", owner: "writing" },
  split: { label: "Split at selection", owner: "writing" },
  join: { label: "Join with next", owner: "writing" },
  heading: { label: "Cycle heading", owner: "structure" },
  note: { label: "Toggle note", owner: "structure" },
  moveUp: { label: "Move earlier", owner: "structure" },
  moveDown: { label: "Move later", owner: "structure" },
  duplicate: { label: "Duplicate block", owner: "structure" },
  remove: { label: "Remove block", owner: "structure" },
  undo: { label: "Undo change", owner: "history" },
  redo: { label: "Redo change", owner: "history" }
});

export function commandInfo(kind) {
  if (!Object.hasOwn(catalogue, kind)) {
    throw new Error("Unknown manuscript command " + kind);
  }
  return catalogue[kind];
}

export function availableCommands(document, id, history) {
  const index = positionOf(document, id);
  const enabled = {};
  for (const kind of Object.keys(catalogue)) {
    enabled[kind] = true;
  }
  enabled.moveUp = index > 0;
  enabled.moveDown = index + 1 < document.blocks.length;
  enabled.join = enabled.moveDown;
  enabled.remove = document.blocks.length > 1;
  enabled.split = document.blocks.length < 4096;
  enabled.duplicate = enabled.split;
  enabled.undo = history.undoCount > 0;
  enabled.redo = history.redoCount > 0;
  return enabled;
}

export function applyCommand(document, command) {
  const { kind, target } = command;
  const info = commandInfo(kind);
  const index = positionOf(document, target);
  const blocks = document.blocks.slice();
  const block = blocks[index];
  let focus = target;
  let caret = null;
  const touched = new Set([target]);
  switch (kind) {
    case "replace": {
      if (command.text === block.text) {
        return null;
      }
      blocks[index] = { ...block, text: command.text };
      break;
    }
    case "split": {
      const [start, end] = selectionRange(block.text, command.start, command.end);
      focus = followingId(document);
      const second = {
        id: focus,
        kind: block.kind === "note" ? "note" : "paragraph",
        depth: 0,
        text: block.text.slice(end)
      };
      blocks.splice(index, 1, { ...block, text: block.text.slice(0, start) }, second);
      touched.add(focus);
      caret = 0;
      break;
    }
    case "join": {
      const next = blocks[index + 1];
      if (!next) {
        return null;
      }
      const separator = block.text && next.text ? " " : "";
      caret = block.text.length;
      const text = block.text + separator + next.text;
      blocks.splice(index, 2, { ...block, text });
      touched.add(next.id);
      break;
    }
    case "heading": {
      const depth = (block.depth + 1) % 4;
      const kind = depth ? "heading" : "paragraph";
      blocks[index] = { ...block, kind, depth };
      break;
    }
    case "note": {
      const kind = block.kind === "note" ? "paragraph" : "note";
      blocks[index] = { ...block, kind, depth: 0 };
      break;
    }
    case "moveUp":
    case "moveDown": {
      const other = kind === "moveUp" ? index - 1 : index + 1;
      if (other < 0 || other >= blocks.length) {
        return null;
      }
      touched.add(blocks[other].id);
      [blocks[index], blocks[other]] = [blocks[other], block];
      break;
    }
    case "duplicate": {
      focus = followingId(document);
      blocks.splice(index + 1, 0, { ...block, id: focus });
      touched.add(focus);
      break;
    }
    case "remove": {
      if (blocks.length === 1) {
        return null;
      }
      blocks.splice(index, 1);
      focus = blocks[Math.min(index, blocks.length - 1)].id;
      break;
    }
    default:
      throw new Error("History commands require the editing session");
  }
  return {
    document: readManuscript({ ...document, revision: document.revision + 1, blocks }),
    kind,
    owner: info.owner,
    target,
    touched: [...touched],
    focus,
    caret
  };
}
