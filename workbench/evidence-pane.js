import { commandInfo } from "../editor/commands.js";
import { sealLabel } from "../capture/seal.js";
import { dataTable, definition, element, labelControl, ms, optionsFor, button } from "./dom.js";

function sealBanner(seal) {
  if (!seal) {
    return element("p", { className: "seal-banner seal-banner--idle",
      text: "Finish the recording to seal the volume and check designated native events." });
  }
  const classes = ["seal-banner", "seal-banner--" + seal.verdict];
  const title = sealLabel(seal.verdict);
  let detail;
  if (seal.verdict === "ordinary") {
    detail = "No edit was designated for native-event acceptance; the recording ends on the standard path.";
  } else if (seal.verdict === "verified") {
    detail = "Complete native evidence within the time limit for edit" +
      (seal.verified.length === 1 ? " " : "s ") + seal.verified.join(", ") + ".";
  } else {
    const ids = seal.missing.map(item => "#" + item.id + " (" + item.reasons.join(", ") + ")").join("; ");
    detail = "Time limit elapsed without complete evidence for " +
      (seal.required.length === 1 ? "edit " : "edits ") + seal.pending.join(", ") +
      ". Issued as pending supplementary recording (待补录)." + (ids ? " Missing: " + ids : "");
  }
  return element("div", { className: classes.join(" "), role: "status", "data-seal": seal.verdict },
    element("strong", { text: title }),
    element("p", { text: detail })
  );
}

function auditCounts(report) {
  const totals = report.totals;
  return definition([
    ["Committed edits", totals.operations],
    ["Matched native events", totals.matched],
    ["Other timed events", totals.unmatched],
    ["Long tasks", totals.tasks],
    ["Long animation frames", totals.animations],
    ["Exclusive task time", ms(totals.exclusive)],
    ["Shared task time", ms(totals.shared)],
    ["Outside edit windows", ms(totals.unclaimed)]
  ]);
}

function phaseTable(row) {
  const phases = row.phases;
  const measures = [
    ["Input to dispatch", phases.dispatchLag],
    ["Manuscript handler", phases.handler],
    ["Wait for preview", phases.waiting],
    ["Apply preview", phases.rendering],
    ["Apply to next callback", phases.afterApply],
    ["Frame timestamp gap", phases.frameGap]
  ];
  return dataTable(["Application clock", "Interval"],
    measures.map(([name, value]) => [name, ms(value)]));
}

function eventDetails(row) {
  if (!row.native) {
    return element("p", {
      text: "No matching Event Timing entry. Chromium may omit short events."
    });
  }
  const native = row.native;
  return definition([
    ["Interaction ID", native.interaction || "Unassigned"],
    ["Input delay", ms(native.inputDelay)],
    ["Native processing", ms(native.processing)],
    ["Remaining event duration (estimate)", ms(native.presentationEstimate)],
    ["Quantized event duration", ms(native.duration)]
  ]);
}

function operationDetails(row, op) {
  const card = element("section", { className: "inspection" });
  const nativeState = row.nativeRequired
    ? (row.native ? "Verified by native event " + row.native.interaction : "Awaiting native event evidence")
    : "Not designated";
  card.append(
    element("h3", { text: "Edit " + row.id + " · " + commandInfo(row.kind).label }),
    definition([
      ["Owner", row.owner],
      ["Browser input", row.event],
      ["Trusted", row.trusted ? "Yes" : "No"],
      ["Native event check", nativeState],
      ["Target block", row.target],
      ["Changed blocks", row.touched.join(", ")],
      ["Revision", op.before + " → " + op.after],
      ["Result", op.receipt?.status ?? "No preview receipt"]
    ]),
    phaseTable(row),
    element("h4", { text: "Browser event" }),
    eventDetails(row)
  );
  if (row.animations.length) {
    card.append(dataTable(["Frame start", "Window overlap", "Frame blocking", "Scripts"],
      row.animations.map(frame => [ms(frame.start), ms(frame.overlap), ms(frame.blocking), frame.scripts]),
      "Long animation frames overlapping this edit"
    ));
  }
  return card;
}

function nativeTitle(record) {
  if (record.type === "event") {
    return record.name;
  }
  if (record.type === "longtask") {
    return record.name || "Main thread task";
  }
  return "Long animation frame";
}

function describeNative(record) {
  if (record.type === "event") {
    return definition([
      ["Control", record.control ?? "Unavailable"],
      ["Interaction", record.interactionId || "Unassigned"],
      ["Processing starts", ms(record.processingStart)],
      ["Processing ends", ms(record.processingEnd)]
    ]);
  }
  if (record.type === "longtask") {
    return dataTable(["Relation", "Container", "Element ID"],
      record.containers.map(item => [item.relation, item.kind, item.id]));
  }
  const scripts = record.scripts.map(script => [
    script.functionName || script.invoker || "Unnamed",
    script.path ?? "Unattributed",
    ms(script.start),
    ms(script.duration),
    ms(script.forcedStyle)
  ]);
  return element("div", {},
    definition([
      ["Blocking", ms(record.blocking)],
      ["Render starts", ms(record.renderStart)],
      ["Style/layout starts", ms(record.styleAndLayoutStart)]
    ]),
    dataTable(["Function / invoker", "Local script", "Start", "Duration", "Forced layout"], scripts)
  );
}

export class EvidencePane {
  #run = null;
  #report = null;
  #owner;
  #order;
  #records;
  #list;
  #summary;
  #seal;
  #detail;
  #nativeList;
  #toggleNative;
  #selected = null;
  #page = 0;
  #nativePage = 0;

  constructor(root, callbacks = {}) {
    this.#toggleNative = callbacks.toggleNative ?? null;
    this.#owner = element("select", { "aria-label": "Filter by owner" });
    this.#order = element("select", { "aria-label": "Sort edits" });
    optionsFor(this.#order, [
      ["sequence", "Edit order"],
      ["slowest", "Slowest result first"],
      ["shared", "Highest shared exposure"]
    ], "sequence");
    this.#records = element("select", { "aria-label": "Filter browser entries" });
    optionsFor(this.#records, [
      ["all", "All browser entries"],
      ["event", "Events"],
      ["longtask", "Long tasks"],
      ["long-animation-frame", "Long animation frames"]
    ], "all");
    this.#owner.addEventListener("change", () => this.#resetEdits());
    this.#order.addEventListener("change", () => this.#resetEdits());
    this.#records.addEventListener("change", () => {
      this.#nativePage = 0;
      this.#renderNative();
    });
    this.#summary = element("div");
    this.#seal = element("div");
    this.#list = element("div");
    this.#detail = element("div");
    this.#nativeList = element("div");
    root.append(
      this.#summary,
      this.#seal,
      element("div", { className: "filters" },
        labelControl("Owner", this.#owner),
        labelControl("Order", this.#order)
      ),
      this.#list,
      this.#detail,
      element("h3", { text: "Browser timeline" }),
      labelControl("Entry type", this.#records),
      this.#nativeList
    );
  }

  update(run, report) {
    if (this.#run?.id !== run?.id) {
      this.#page = 0;
      this.#nativePage = 0;
      this.#selected = null;
    }
    this.#run = run;
    this.#report = report;
    const owners = report?.owners.map(item => [item.owner, item.owner]) ?? [];
    const selected = owners.some(([owner]) => owner === this.#owner.value)
      ? this.#owner.value : "all";
    optionsFor(this.#owner, [["all", "All owners"], ...owners], selected);
    if (report) {
      this.#summary.replaceChildren(auditCounts(report));
    } else {
      this.#summary.textContent = "Record an edit to inspect its event and preview.";
    }
    this.#seal.replaceChildren(sealBanner(run?.seal ?? null));
    this.#renderEdits();
    this.#renderNative();
  }

  #resetEdits() {
    this.#page = 0;
    this.#selected = null;
    this.#renderEdits();
  }

  #pages(index, total, change) {
    const pages = Math.ceil(total / 20);
    if (pages < 2) {
      return element("span");
    }
    return element("div", { className: "pagination" },
      button("Previous", () => change(index - 1), { disabled: index === 0 }),
      element("span", { text: (index + 1) + " / " + pages }),
      button("Next", () => change(index + 1), { disabled: index + 1 >= pages })
    );
  }

  #renderEdits() {
    const owner = this.#owner.value;
    const rows = (this.#report?.rows ?? []).filter(row => owner === "all" || row.owner === owner);
    if (this.#order.value === "slowest") {
      rows.sort((a, b) => (b.elapsed ?? -1) - (a.elapsed ?? -1));
    } else if (this.#order.value === "shared") {
      rows.sort((a, b) => b.shared - a.shared || a.id - b.id);
    }
    const page = rows.slice(this.#page * 20, (this.#page + 1) * 20);
    if (!page.some(row => row.id === this.#selected)) {
      this.#selected = page[0]?.id;
    }
    const sealed = this.#run?.state === "sealed";
    const data = page.map(row => {
      const nativeCheck = element("input", {
        type: "checkbox",
        className: "native-require",
        id: "native-require-edit-" + row.id,
        checked: row.nativeRequired,
        disabled: sealed,
        "aria-label": "Require native-event verification for edit " + row.id,
        title: sealed
          ? (row.nativeRequired ? "Designated; seal verdict: " + (row.native ? "verified" : "pending supplement") : "Not designated")
          : "Designate this edit for native-event acceptance at finish"
      });
      nativeCheck.addEventListener("change", () => {
        this.#toggleNative?.(row.id, nativeCheck.checked);
      });
      const stateText = sealed
        ? (row.nativeRequired ? (row.native ? "Verified" : "Missing") : "—")
        : (row.nativeRequired ? "Required" : "Toggle");
      const cell = element("label", {
        className: "native-check-cell" + (row.nativeRequired ? " is-required" : ""),
        for: "native-require-edit-" + row.id
      }, nativeCheck, element("span", { text: stateText }));
      return [
        button("#" + row.id + " " + row.kind, () => {
          this.#selected = row.id;
          this.#displayDetail();
        }),
        row.owner,
        ms(row.elapsed),
        ms(row.exclusive),
        ms(row.shared),
        row.complete ? "Confirmed" : "Incomplete",
        cell
      ];
    });
    this.#list.replaceChildren(
      dataTable(["Edit", "Owner", "Result", "Exclusive", "Shared", "Evidence", "Native check"], data),
      this.#pages(this.#page, rows.length, next => {
        this.#page = next;
        this.#renderEdits();
      })
    );
    this.#displayDetail();
  }

  #displayDetail() {
    const row = this.#report?.rows.find(item => item.id === this.#selected);
    const op = this.#run?.operations.find(item => item.id === this.#selected);
    if (row && op) {
      this.#detail.replaceChildren(operationDetails(row, op));
    } else {
      this.#detail.replaceChildren();
    }
  }

  #renderNative() {
    const filter = this.#records.value;
    const records = (this.#run?.native ?? [])
      .filter(row => filter === "all" || row.type === filter)
      .sort((a, b) => a.start - b.start);
    const page = records.slice(this.#nativePage * 20, (this.#nativePage + 1) * 20);
    const items = page.map(record => {
      const title = [nativeTitle(record), ms(record.start), ms(record.duration)].join(" · ");
      const entry = element("details", {}, element("summary", { text: title }));
      entry.addEventListener("toggle", () => {
        if (entry.open && entry.children.length === 1) {
          entry.append(describeNative(record));
        }
      });
      return entry;
    });
    if (!items.length) {
      items.push(element("p", { text: "No entries for this selection" }));
    }
    this.#nativeList.replaceChildren(...items,
      this.#pages(this.#nativePage, records.length, next => {
        this.#nativePage = next;
        this.#renderNative();
      })
    );
  }
}
