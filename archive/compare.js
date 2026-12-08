import { analyseCapture } from "../attribution/report.js";

function delta(before, after) {
  if (!Number.isFinite(before) || !Number.isFinite(after)) {
    return { before, after, change: null, ratio: null };
  }
  return {
    before,
    after,
    change: after - before,
    ratio: before > 0 ? after / before : null
  };
}

function commandMix(rows, owner) {
  const mix = new Map();
  for (const row of rows) {
    if (row.owner === owner) {
      mix.set(row.kind, (mix.get(row.kind) ?? 0) + 1);
    }
  }
  return [...mix.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function compareRuns(saved, live) {
  const reference = analyseCapture(saved);
  const candidate = analyseCapture(live);
  const owners = new Set([...reference.owners, ...candidate.owners].map(item => item.owner));
  const changes = [];
  for (const owner of owners) {
    const before = reference.owners.find(entry => entry.owner === owner);
    const after = candidate.owners.find(entry => entry.owner === owner);
    const referenceMix = commandMix(reference.rows, owner);
    const candidateMix = commandMix(candidate.rows, owner);
    changes.push({
      owner,
      samples: delta(before?.complete ?? 0, after?.complete ?? 0),
      latency: delta(before?.latency.p95 ?? null, after?.latency.p95 ?? null),
      exclusive: delta(before?.exclusive.max ?? null, after?.exclusive.max ?? null),
      shared: delta(before?.shared.max ?? null, after?.shared.max ?? null),
      referenceMix,
      candidateMix
    });
  }
  return {
    reference: reference.id,
    candidate: candidate.id,
    sameManuscript: reference.documentId === candidate.documentId,
    duration: delta(saved.end - saved.start, live.end - live.start),
    changes
  };
}

export function compareDocuments(reference, candidate) {
  const old = new Map(reference.blocks.map((block, index) => [block.id, { block, index }]));
  const differences = [];
  for (const [index, block] of candidate.blocks.entries()) {
    const previous = old.get(block.id);
    if (!previous) {
      differences.push({ kind: "added", id: block.id, index });
      continue;
    }
    old.delete(block.id);
    const fields = [];
    for (const key of ["text", "kind", "depth"]) {
      if (block[key] !== previous.block[key]) {
        fields.push(key);
      }
    }
    if (fields.length || previous.index !== index) {
      differences.push({
        kind: fields.length ? "revised" : "moved",
        id: block.id,
        fields,
        from: previous.index,
        index
      });
    }
  }
  for (const [id, previous] of old) {
    differences.push({ kind: "removed", id, from: previous.index });
  }
  return differences;
}
