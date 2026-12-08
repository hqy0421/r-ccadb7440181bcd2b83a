import { EditingSession } from "../editor/session.js";
import { readManuscript } from "../editor/manuscript.js";
import { PreviewFrames } from "../capture/frames.js";
import { CaptureRecorder } from "../capture/recorder.js";
import { analyseCapture } from "../attribution/report.js";
import { evaluateBudget } from "../release/gate.js";
import { issueEdition, editionFilename } from "../release/edition.js";
import { CaptureLibrary } from "../archive/library.js";
import { EditorPane } from "./editor-pane.js";
import { ManuscriptPreview } from "./preview.js";
import { EvidencePane } from "./evidence-pane.js";
import { BudgetPane } from "./budget-pane.js";
import { LibraryPane } from "./library-pane.js";
import { button, element, section, optionsFor, announce, labelControl, downloadJson } from "./dom.js";

const manuscripts = [
  ["field-notes", "Field notes · short draft"],
  ["survey-ledger", "Survey ledger · long proof"]
];

async function loadDraft(id) {
  if (!manuscripts.some(([name]) => name === id)) {
    throw new Error("Unknown sample manuscript");
  }
  const response = await fetch("./samples/" + id + ".json");
  if (!response.ok) {
    throw new Error("Unable to load sample manuscript");
  }
  return readManuscript(await response.json());
}

export class Workbench {
  #root;
  #session;
  #recorder = new CaptureRecorder();
  #frames;
  #editor;
  #preview;
  #evidence;
  #budget;
  #archive;
  #library = new CaptureLibrary();
  #sealed = null;
  #report = null;
  #busy = false;
  #sample;
  #label;
  #start;
  #finish;
  #message;
  #status;
  #title;
  #editArea;
  #proofArea;
  #nativeRequired;

  constructor(root) {
    this.#root = root;
    this.#frames = new PreviewFrames({
      clock: performance,
      request: callback => requestAnimationFrame(callback),
      cancel: handle => cancelAnimationFrame(handle)
    });
  }

  async mount() {
    const draft = await loadDraft(manuscripts[0][0]);
    this.#sample = element("select", { id: "sample" });
    optionsFor(this.#sample, manuscripts, draft.id);
    this.#label = element("input", { id: "label", maxlength: 80, placeholder: "Optional recording name" });
    this.#nativeRequired = element("input", {
      type: "checkbox",
      id: "native-required",
      checked: false,
      "aria-label": "Designate new edits for native-event verification"
    });
    const nativeDefault = element("label", {
      className: "field field--native",
      for: "native-required",
      title: "When checked, every new edit is designated for native-event acceptance; at finish the seal waits for its native evidence up to the time limit."
    }, this.#nativeRequired, element("span", { text: "Require native-event check for new edits" }));
    this.#start = button("Start recording", () => this.#startRun(), { id: "start", className: "primary" });
    this.#finish = button("Finish recording", () => this.#seal(), { id: "finish" });
    this.#message = element("output", { id: "message", role: "status" });
    this.#status = element("span", { id: "state", className: "state" });
    this.#title = element("h2");
    this.#editArea = element("div");
    this.#proofArea = element("div");
    const evidence = element("div");
    const budget = element("div");
    const archive = element("div");
    this.#evidence = new EvidencePane(evidence, {
      toggleNative: (id, required) => this.#toggleNative(id, required)
    });
    this.#budget = new BudgetPane(budget, () => this.#update(), () => this.#issue(),
      message => this.#fail(new Error(message)));
    this.#archive = new LibraryPane(archive, this.#library,
      () => ({ run: this.#sealed, document: this.#session.document }),
      error => this.#fail(error));
    const capture = section("Capture",
      element("div", { className: "capture-controls" },
        labelControl("Manuscript", this.#sample),
        labelControl("Recording label", this.#label),
        nativeDefault,
        this.#start,
        this.#finish,
        this.#status
      ),
      this.#message
    );
    this.#root.replaceChildren(
      capture,
      element("div", { className: "split" },
        element("section", { className: "panel" }, this.#title, this.#editArea),
        section("Live proof", this.#proofArea)
      ),
      section("Release budget", budget),
      section("Interaction evidence", evidence),
      section("Local archive", archive)
    );
    this.#sample.addEventListener("change", () => this.#switchDraft());
    this.#openDraft(draft);
    await this.#archive.refresh().catch(error => this.#fail(error));
  }

  #openDraft(document) {
    this.#frames.dispose();
    this.#session = new EditingSession(document);
    this.#recorder = new CaptureRecorder();
    this.#sealed = null;
    this.#report = null;
    this.#editArea.replaceChildren();
    this.#proofArea.replaceChildren();
    this.#title.textContent = document.title;
    this.#editor = new EditorPane(this.#editArea, this.#session, {
      edit: (command, input) => this.#edit(command, input),
      select: id => this.#preview.mark(id)
    });
    this.#preview = new ManuscriptPreview(this.#proofArea,
      id => this.#editor.focusBlock(id),
      index => this.#editor.setIndex(index));
    this.#preview.mark(this.#session.focus);
    this.#preview.apply(document);
    this.#evidence.update(null, null);
    this.#update();
  }

  async #switchDraft() {
    if (this.#busy || this.#recorder.state === "recording") {
      return;
    }
    this.#busy = true;
    this.#update();
    try {
      const draft = await loadDraft(this.#sample.value);
      this.#openDraft(draft);
      announce(this.#message, "Opened " + draft.title);
    } catch (error) {
      this.#sample.value = this.#session.document.id;
      this.#fail(error);
    } finally {
      this.#busy = false;
      this.#update();
    }
  }

  #startRun() {
    if (this.#busy) {
      return;
    }
    this.#recorder.start(this.#session.document, this.#label.value);
    this.#sealed = null;
    this.#report = null;
    this.#message.dataset.seal = "";
    this.#evidence.update(null, null);
    announce(this.#message, "Recording manuscript changes");
    this.#update();
  }

  #refreshEvidence() {
    const run = this.#recorder.snapshot();
    this.#evidence.update(run, run ? analyseCapture(run) : null);
  }

  #toggleNative(id, required) {
    if (this.#busy) {
      return;
    }
    const result = this.#recorder.designate(id, required);
    if (!result) {
      return;
    }
    this.#refreshEvidence();
    announce(this.#message, required
      ? "Edit " + id + " designated for native-event verification"
      : "Edit " + id + " no longer requires native-event verification");
  }

  #edit(command, input) {
    if (this.#busy) {
      return;
    }
    try {
      const ticket = this.#recorder.begin(input, command, this.#session.document, {
        nativeRequired: this.#nativeRequired?.checked === true
      });
      const edit = this.#session.dispatch(command);
      if (!edit) {
        return;
      }
      this.#editor.refresh(edit);
      this.#preview.mark(edit.focus);
      const key = this.#recorder.commit(ticket, edit);
      this.#frames.schedule(edit.document,
        doc => this.#preview.apply(doc),
        receipt => this.#recorder.acknowledge(key, receipt));
      this.#refreshEvidence();
      if (this.#recorder.state !== "recording") {
        this.#update();
      }
    } catch (error) {
      this.#editor.refresh();
      this.#fail(error);
    }
  }

  async #seal() {
    if (this.#busy || this.#recorder.state !== "recording") {
      return;
    }
    this.#busy = true;
    this.#update();
    try {
      this.#sealed = await this.#recorder.finish(this.#frames);
      this.#report = analyseCapture(this.#sealed);
      this.#evidence.update(this.#sealed, this.#report);
      await this.#library.save(this.#sealed, this.#session.document, this.#budget.policy);
      await this.#archive.refresh();
      const seal = this.#sealed.seal ?? null;
      this.#message.dataset.seal = seal?.verdict ?? "ordinary";
      if (seal?.verdict === "pending-supplement") {
        announce(this.#message,
          "Sealed as pending supplementary recording (待补录) for designated edit" +
          (seal.pending.length === 1 ? " " : "s ") + seal.pending.join(", ") +
          "; the volume is archived and awaits the missing native evidence");
      } else if (seal?.verdict === "verified") {
        announce(this.#message,
          "Recording sealed with native-event verification for edit" +
          (seal.verified.length === 1 ? " " : "s ") + seal.verified.join(", ") +
          " and archived");
      } else {
        announce(this.#message, "Recording sealed and archived");
      }
    } catch (error) {
      this.#fail(error);
    } finally {
      this.#busy = false;
      this.#update();
    }
  }

  async #issue() {
    if (this.#busy) {
      return;
    }
    this.#busy = true;
    this.#update();
    try {
      const edition = await issueEdition(this.#session.document, this.#sealed, this.#budget.policy);
      await this.#library.fileEdition(edition);
      downloadJson(editionFilename(edition), edition);
      await this.#archive.refresh();
      announce(this.#message, "Issued revision " + edition.document.revision);
    } catch (error) {
      this.#fail(error);
    } finally {
      this.#busy = false;
      this.#update();
    }
  }

  #fail(error) {
    announce(this.#message, error.message ?? String(error), true);
  }

  #update() {
    const state = this.#recorder.state;
    const active = state === "recording" || state === "finishing";
    this.#sample.disabled = active || this.#busy;
    this.#start.disabled = active || this.#busy;
    this.#finish.disabled = state !== "recording" || this.#busy;
    this.#label.disabled = active || this.#busy;
    this.#nativeRequired.disabled = this.#busy;
    this.#status.textContent = state;
    this.#status.dataset.state = state;
    this.#editor.setLocked(this.#busy);
    const decision = evaluateBudget(this.#report, this.#budget.policy, this.#session.document);
    this.#budget.update(decision, this.#report, this.#busy);
  }
}
