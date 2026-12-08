const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

export function words(text) {
  const found = [];
  for (const part of segmenter.segment(text)) {
    if (part.isWordLike) {
      found.push({
        term: part.segment.normalize("NFKC").toLocaleLowerCase(),
        start: part.index,
        end: part.index + part.segment.length
      });
    }
  }
  return found;
}

export class ManuscriptIndex {
  #locations = new Map();
  #outline = [];
  #sections = new Map();
  #wordCount = 0;

  constructor(document) {
    let ancestry = [];
    for (const [index, block] of document.blocks.entries()) {
      if (block.kind === "heading") {
        ancestry = ancestry.filter(item => item.depth < block.depth);
        const heading = {
          id: block.id,
          title: block.text.trim() || "Untitled section",
          depth: block.depth,
          number: index + 1,
          parent: ancestry.at(-1)?.id ?? null
        };
        this.#outline.push(heading);
        ancestry.push(heading);
      }
      this.#sections.set(block.id, ancestry.map(item => item.id));
      const tokens = words(block.text);
      this.#wordCount += tokens.length;
      for (const token of tokens) {
        let postings = this.#locations.get(token.term);
        if (!postings) {
          postings = [];
          this.#locations.set(token.term, postings);
        }
        postings.push({
          blockId: block.id,
          number: index + 1,
          start: token.start,
          end: token.end
        });
      }
    }
  }

  get outline() {
    return this.#outline.slice();
  }

  get statistics() {
    return {
      words: this.#wordCount,
      vocabulary: this.#locations.size,
      headings: this.#outline.length
    };
  }

  breadcrumb(blockId) {
    const ids = new Set(this.#sections.get(blockId));
    return this.#outline.filter(heading => ids.has(heading.id)).map(heading => heading.title);
  }

  search(query, limit = 30) {
    const terms = [...new Set(words(query).map(token => token.term))];
    if (!terms.length) {
      return [];
    }
    const first = this.#locations.get(terms[0]) ?? [];
    const required = terms.slice(1).map(term => {
      return new Set((this.#locations.get(term) ?? []).map(hit => hit.blockId));
    });
    const selected = new Map();
    for (const hit of first) {
      if (!required.every(set => set.has(hit.blockId))) {
        continue;
      }
      if (!selected.has(hit.blockId)) {
        selected.set(hit.blockId, { ...hit, occurrences: 0 });
      }
      selected.get(hit.blockId).occurrences++;
    }
    return [...selected.values()]
      .sort((a, b) => b.occurrences - a.occurrences || a.number - b.number)
      .slice(0, limit);
  }
}
