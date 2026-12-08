import { presetPolicy, profileNames, policyFields, readPolicy } from "../release/policy.js";
import { explainReason } from "../release/gate.js";
import { element, optionsFor, dataTable, button, labelControl, ms } from "./dom.js";

export class BudgetPane {
  #profile;
  #form;
  #owner;
  #fields = new Map();
  #decision;
  #observed;
  #issue;
  #policy;
  #change;
  #error;

  constructor(container, change, issue, error) {
    this.#change = change;
    this.#error = error;
    this.#profile = element("select", { id: "budget-profile" });
    optionsFor(this.#profile, profileNames().map(row => [row.id, row.name]), "editorial");
    this.#policy = presetPolicy("editorial");
    this.#owner = element("select");
    optionsFor(this.#owner, Object.keys(this.#policy.owners).map(name => [name, name]), "writing");
    this.#form = element("form", { className: "budget-form" });
    this.#form.append(labelControl("Owner", this.#owner));
    for (const [key, label] of Object.entries(policyFields)) {
      const input = element("input", {
        type: "number",
        min: 0,
        max: key === "minimum" ? 4000 : 60000,
        step: key === "minimum" ? 1 : "any",
        required: "",
        name: key
      });
      this.#fields.set(key, input);
      this.#form.append(labelControl(label, input));
    }
    this.#form.append(element("button", { type: "submit", text: "Apply limits" }));
    this.#profile.addEventListener("change", () => {
      this.#policy = presetPolicy(this.#profile.value);
      this.#fill();
      this.#change();
    });
    this.#owner.addEventListener("change", () => this.#fill());
    this.#form.addEventListener("submit", event => {
      event.preventDefault();
      this.#apply();
    });
    this.#decision = element("div", { id: "decision", "aria-live": "polite" });
    this.#observed = element("div");
    this.#issue = button("Issue edition", issue, { id: "issue", className: "primary", disabled: true });
    container.append(
      labelControl("Release profile", this.#profile),
      element("details", {},
        element("summary", { text: "Adjust owner limits" }),
        this.#form
      ),
      this.#decision,
      this.#observed,
      this.#issue
    );
    this.#fill();
  }

  get policy() {
    return structuredClone(this.#policy);
  }

  #fill() {
    const limits = this.#policy.owners[this.#owner.value];
    for (const [field, input] of this.#fields) {
      input.value = String(limits[field]);
    }
  }

  #apply() {
    const next = structuredClone(this.#policy);
    for (const [field, input] of this.#fields) {
      next.owners[this.#owner.value][field] = input.valueAsNumber;
    }
    next.name = this.#profile.selectedOptions[0].textContent + " (adjusted)";
    try {
      this.#policy = readPolicy(next);
      this.#change();
    } catch (error) {
      this.#error(error.message);
    }
  }

  update(decision, report, locked) {
    const names = { pass: "Ready to issue", hold: "More evidence required", block: "Over budget" };
    this.#decision.dataset.status = decision.status;
    const reasons = element("ul");
    for (const reason of decision.reasons) {
      reasons.append(element("li", { text: explainReason(reason) }));
    }
    this.#decision.replaceChildren(
      element("h3", { text: names[decision.status] }),
      element("p", { text: decision.policy + " · revision " + decision.revision }),
      reasons
    );
    const rows = (report?.owners ?? []).map(summary => [
      summary.owner,
      summary.complete + " / " + summary.count,
      ms(summary.latency.p95),
      ms(summary.exclusive.max),
      ms(summary.shared.max)
    ]);
    this.#observed.replaceChildren(dataTable(
      ["Owner", "Confirmed", "Result p95", "Peak exclusive", "Peak shared"], rows
    ));
    this.#issue.disabled = locked || decision.status !== "pass";
    this.#profile.disabled = locked;
    for (const control of this.#form.elements) {
      control.disabled = locked;
    }
  }
}
