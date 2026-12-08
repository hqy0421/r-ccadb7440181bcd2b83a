import { applyCommand, commandInfo } from "./commands.js";
import { positionOf, readManuscript } from "./manuscript.js";

export class EditingSession {
  #past = [];
  #future = [];
  #document;
  #focus;
  #limit;

  constructor(input, limit = 64) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 512) {
      throw new RangeError("History depth must be 1–512");
    }
    this.#document = readManuscript(input);
    this.#focus = this.#document.blocks[0].id;
    this.#limit = limit;
  }

  get document() {
    return this.#document;
  }

  get focus() {
    return this.#focus;
  }

  get history() {
    return {
      undoCount: this.#past.length,
      redoCount: this.#future.length,
      undoLabel: this.#label(this.#past),
      redoLabel: this.#label(this.#future)
    };
  }

  #label(stack) {
    const item = stack.at(-1);
    return item ? commandInfo(item.kind).label : null;
  }

  select(id) {
    positionOf(this.#document, id);
    this.#focus = id;
  }

  dispatch(command) {
    if (command.kind === "undo" || command.kind === "redo") {
      return this.#travel(command.kind);
    }
    const before = this.#document;
    const focusBefore = this.#focus;
    const edit = applyCommand(before, { target: focusBefore, ...command });
    if (!edit) {
      return null;
    }
    this.#past.push({
      kind: edit.kind,
      before,
      after: edit.document,
      focusBefore,
      focusAfter: edit.focus,
      touched: edit.touched
    });
    if (this.#past.length > this.#limit) {
      this.#past.shift();
    }
    this.#future.length = 0;
    this.#document = edit.document;
    this.#focus = edit.focus;
    return edit;
  }

  #travel(kind) {
    const backward = kind === "undo";
    const source = backward ? this.#past : this.#future;
    const destination = backward ? this.#future : this.#past;
    const item = source.at(-1);
    if (!item) {
      return null;
    }
    const saved = backward ? item.before : item.after;
    const revision = this.#document.revision + 1;
    const restored = readManuscript({ ...saved, revision });
    const focus = backward ? item.focusBefore : item.focusAfter;
    source.pop();
    destination.push(item);
    this.#document = restored;
    this.#focus = focus;
    return {
      document: restored,
      kind,
      owner: commandInfo(kind).owner,
      target: focus,
      touched: item.touched.slice(),
      focus,
      caret: null
    };
  }
}
