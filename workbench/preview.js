import { ManuscriptIndex } from "../editor/outline.js";
import { element, button } from "./dom.js";

export class ManuscriptPreview {
  #body;
  #outline;
  #meta;
  #index = null;
  #blocks = new Map();
  #focus = null;
  #select;
  #onIndex;
  #revision = null;

  constructor(container, select, onIndex) {
    this.#select = select;
    this.#onIndex = onIndex;
    this.#body = element("article", {
      className: "proof",
      "aria-label": "Typeset manuscript",
      id: "proof"
    });
    this.#outline = element("ol", { className: "outline" });
    this.#meta = element("p", { className: "proof-meta" });
    this.#body.addEventListener("click", event => {
      const id = event.target.closest("[data-block]")?.dataset.block;
      if (id) {
        this.#select(id);
      }
    });
    container.append(
      this.#meta,
      element("details", {},
        element("summary", { text: "Section outline" }),
        this.#outline
      ),
      this.#body
    );
  }

  mark(id) {
    const previous = this.#blocks.get(this.#focus);
    previous?.classList.remove("active-block");
    this.#focus = id;
    this.#blocks.get(id)?.classList.add("active-block");
  }

  #renderOutline() {
    const headings = this.#index.outline;
    this.#outline.replaceChildren();
    if (!headings.length) {
      this.#outline.append(element("li", { text: "No section headings" }));
      return;
    }
    for (const heading of headings) {
      const control = button(heading.title, () => {
        this.#select(heading.id);
        this.#blocks.get(heading.id)?.scrollIntoView({ block: "nearest" });
      });
      const item = element("li", { data: { depth: heading.depth } }, control);
      this.#outline.append(item);
    }
  }

  apply(document) {
    this.#index = new ManuscriptIndex(document);
    const fragment = new DocumentFragment();
    const blocks = new Map();
    for (const block of document.blocks) {
      let tag = "p";
      if (block.kind === "heading") {
        tag = "h" + (block.depth + 1);
      } else if (block.kind === "note") {
        tag = "blockquote";
      }
      const node = element(tag, {
        text: block.text || " ",
        data: { block: block.id }
      });
      if (block.id === this.#focus) {
        node.classList.add("active-block");
      }
      blocks.set(block.id, node);
      fragment.append(node);
    }
    this.#body.replaceChildren(fragment);
    this.#blocks = blocks;
    this.#revision = document.revision;
    this.#body.dataset.revision = String(this.#revision);
    this.#renderOutline();
    this.#onIndex(this.#index);
    const stats = this.#index.statistics;
    this.#meta.textContent = [
      "Revision " + this.#revision,
      stats.words + " words",
      stats.headings + " headings",
      stats.vocabulary + " distinct words"
    ].join(" · ");
    return {
      revision: this.#revision,
      blocks: blocks.size,
      words: stats.words,
      headings: stats.headings
    };
  }
}
