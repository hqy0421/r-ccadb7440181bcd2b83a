import { availableCommands, commandInfo } from "../editor/commands.js";
import { InputOrigin, describeInput } from "../capture/input.js";
import { element, labelControl, button, optionsFor } from "./dom.js";

const groups = [
  ["Text", ["split", "join"]],
  ["Structure", ["heading", "note", "moveUp", "moveDown", "duplicate", "remove"]],
  ["History", ["undo", "redo"]]
];

export class EditorPane {
  #session;
  #callbacks;
  #origin;
  #buttons = new Map();
  #select;
  #textarea;
  #trail;
  #selection;
  #query;
  #results;
  #searchIndex = null;
  #disabled = false;

  constructor(container, session, callbacks) {
    this.#session = session;
    this.#callbacks = callbacks;
    this.#origin = new InputOrigin(performance);
    this.#select = element("select", { id: "block-select" });
    this.#textarea = element("textarea", {
      id: "block-text",
      rows: 5,
      spellcheck: false,
      data: { control: "manuscript-text" }
    });
    this.#trail = element("p", { className: "trail" });
    this.#selection = element("output", { className: "selection" });
    this.#query = element("input", { type: "search", placeholder: "Find words in this draft" });
    this.#results = element("ul", { className: "search-results" });
    const toolbar = element("div", { className: "edit-tools" });
    for (const [name, kinds] of groups) {
      const group = element("div", { role: "group", "aria-label": name });
      for (const kind of kinds) {
        const info = commandInfo(kind);
        const control = button(info.label, event => this.#invoke(kind, event), {
          data: { control: kind }
        });
        group.append(control);
        this.#buttons.set(kind, control);
      }
      toolbar.append(group);
    }
    const search = element("details", {},
      element("summary", { text: "Find a passage" }),
      labelControl("Words", this.#query),
      this.#results
    );
    container.append(
      labelControl("Active block", this.#select),
      this.#trail,
      labelControl("Manuscript text", this.#textarea),
      this.#selection,
      toolbar,
      search
    );
    this.#listen();
    this.refresh();
  }

  #listen() {
    this.#select.addEventListener("change", () => {
      this.focusBlock(this.#select.value);
    });
    this.#textarea.addEventListener("keydown", event => {
      this.#origin.key(event);
      if (event.isComposing || !(event.ctrlKey || event.metaKey)) {
        return;
      }
      const key = event.key.toLowerCase();
      let command;
      if (key === "z") {
        command = event.shiftKey ? "redo" : "undo";
      } else if (key === "y") {
        command = "redo";
      } else if (key === "enter") {
        command = "split";
      } else {
        return;
      }
      event.preventDefault();
      this.#invoke(command, event);
    });
    this.#textarea.addEventListener("beforeinput", event => this.#origin.before(event));
    this.#textarea.addEventListener("blur", () => this.#origin.reset());
    this.#textarea.addEventListener("keyup", () => this.#origin.reset());
    this.#textarea.addEventListener("input", event => {
      const input = this.#origin.consume(event);
      this.#callbacks.edit({
        kind: "replace",
        text: this.#textarea.value,
        target: this.#session.focus
      }, input);
    });
    for (const type of ["select", "keyup", "click"]) {
      this.#textarea.addEventListener(type, () => this.#describeSelection());
    }
    this.#query.addEventListener("input", () => this.#search());
  }

  #invoke(kind, event) {
    if (this.#disabled || this.#buttons.get(kind)?.disabled) {
      return;
    }
    const command = {
      kind,
      target: this.#session.focus,
      start: this.#textarea.selectionStart,
      end: this.#textarea.selectionEnd
    };
    this.#origin.reset();
    this.#callbacks.edit(command, describeInput(event, performance));
  }

  #describeSelection() {
    const start = this.#textarea.selectionStart;
    const end = this.#textarea.selectionEnd;
    const length = this.#textarea.value.length;
    this.#selection.textContent = start === end
      ? "Cursor " + start + " / " + length
      : "Selected " + (end - start) + " of " + length + " UTF-16 units";
  }

  setIndex(index) {
    this.#searchIndex = index;
    this.#breadcrumb();
    this.#search();
  }

  #breadcrumb() {
    const path = this.#searchIndex?.breadcrumb(this.#session.focus) ?? [];
    this.#trail.textContent = path.length ? path.join(" / ") : "Document opening";
  }

  #search() {
    const query = this.#query.value.trim();
    this.#results.replaceChildren();
    if (!query || !this.#searchIndex) {
      return;
    }
    const hits = this.#searchIndex.search(query);
    if (!hits.length) {
      this.#results.append(element("li", { text: "No matching passage" }));
    }
    for (const hit of hits) {
      const block = this.#session.document.blocks.find(item => item.id === hit.blockId);
      if (!block) {
        continue;
      }
      const excerpt = block.text.slice(Math.max(0, hit.start - 16), hit.end + 32);
      const control = button(hit.number + " · " + excerpt, () => {
        this.focusBlock(hit.blockId);
        this.#textarea.focus();
        this.#textarea.setSelectionRange(hit.start, hit.end);
        this.#describeSelection();
      });
      this.#results.append(element("li", {}, control));
    }
  }

  focusBlock(id) {
    this.#session.select(id);
    this.refresh();
    this.#callbacks.select(id);
  }

  setLocked(locked) {
    this.#disabled = locked;
    this.refresh();
  }

  refresh(edit = null) {
    const document = this.#session.document;
    const focus = this.#session.focus;
    const block = document.blocks.find(item => item.id === focus);
    const values = document.blocks.map((item, i) => [
      item.id,
      (i + 1) + " · " + (item.text.trim().slice(0, 58) || "(empty " + item.kind + ")")
    ]);
    optionsFor(this.#select, values, focus);
    if (this.#textarea.value !== block.text) {
      this.#textarea.value = block.text;
    }
    if (Number.isInteger(edit?.caret)) {
      this.#textarea.focus();
      this.#textarea.setSelectionRange(edit.caret, edit.caret);
    }
    const history = this.#session.history;
    const enabled = availableCommands(document, focus, history);
    for (const [kind, control] of this.#buttons) {
      control.disabled = this.#disabled || !enabled[kind];
      if (kind === "undo" || kind === "redo") {
        const label = kind === "undo" ? history.undoLabel : history.redoLabel;
        control.title = label ?? "History is empty";
      }
    }
    this.#textarea.disabled = this.#disabled;
    this.#select.disabled = this.#disabled;
    this.#breadcrumb();
    this.#describeSelection();
  }
}
