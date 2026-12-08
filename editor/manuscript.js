const kinds = new Set(["paragraph", "heading", "note"]);
const idPattern = /^[a-z][a-z0-9-]{0,63}$/;

function identity(value, field) {
  if (typeof value !== "string" || !idPattern.test(value)) {
    throw new TypeError("Invalid " + field);
  }
  return value;
}

function boundedText(value, length, field) {
  if (typeof value !== "string" || value.length > length) {
    throw new TypeError("Invalid " + field);
  }
  return value.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

export function readBlock(value) {
  if (!value || !kinds.has(value.kind)) {
    throw new TypeError("Unknown manuscript block");
  }
  const depth = value.kind === "heading" ? value.depth : 0;
  if (!Number.isInteger(depth) || depth < 0 || depth > 3) {
    throw new RangeError("Invalid heading level");
  }
  if (value.kind === "heading" && depth === 0) {
    throw new RangeError("Heading level starts at one");
  }
  return Object.freeze({
    id: identity(value.id, "block id"),
    kind: value.kind,
    depth,
    text: boundedText(value.text, 65536, "block text")
  });
}

export function readManuscript(value) {
  if (!value || !Array.isArray(value.blocks) || !value.blocks.length || value.blocks.length > 4096) {
    throw new RangeError("A manuscript needs 1–4096 blocks");
  }
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw new RangeError("Invalid document revision");
  }
  const seen = new Set();
  let characters = 0;
  const blocks = value.blocks.map(input => {
    const block = readBlock(input);
    if (seen.has(block.id)) {
      throw new Error("Duplicate block id " + block.id);
    }
    seen.add(block.id);
    characters += block.text.length;
    return block;
  });
  if (characters > 2000000) {
    throw new RangeError("Manuscript exceeds two million characters");
  }
  return Object.freeze({
    id: identity(value.id, "manuscript id"),
    title: boundedText(value.title, 256, "manuscript title"),
    revision: value.revision,
    blocks: Object.freeze(blocks)
  });
}

export function positionOf(document, id) {
  const position = document.blocks.findIndex(block => block.id === id);
  if (position < 0) {
    throw new RangeError("Block no longer belongs to this manuscript");
  }
  return position;
}

export function followingId(document, prefix = "block") {
  const occupied = new Set(document.blocks.map(block => block.id));
  let suffix = document.blocks.length + 1;
  while (occupied.has(prefix + "-" + suffix)) {
    suffix++;
  }
  return prefix + "-" + suffix;
}

export function selectionRange(text, start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    throw new TypeError("Expected UTF-16 selection offsets");
  }
  if (start < 0 || start > end || end > text.length) {
    throw new RangeError("Selection outside the block");
  }
  for (const offset of [start, end]) {
    const before = text.charCodeAt(offset - 1);
    const after = text.charCodeAt(offset);
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
      throw new RangeError("Selection bisects a character");
    }
  }
  return [start, end];
}

export function plainEdition(document) {
  const lines = [document.title, ""];
  for (const block of document.blocks) {
    let prefix = "";
    if (block.kind === "heading") {
      prefix = "#".repeat(block.depth) + " ";
    } else if (block.kind === "note") {
      prefix = "> ";
    }
    lines.push(prefix + block.text, "");
  }
  return lines.join("\n");
}
