import { bindEvents, nativePhases, previewPhases } from "./events.js";
import { distribution, intersect, partitionTasks } from "./intervals.js";

export function ownerSummary(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.owner)) {
      groups.set(row.owner, []);
    }
    groups.get(row.owner).push(row);
  }
  const summaries = [];
  for (const [owner, items] of groups) {
    const complete = items.filter(item => item.complete);
    summaries.push({
      owner,
      count: items.length,
      complete: complete.length,
      latency: distribution(complete.map(item => item.elapsed)),
      handler: distribution(items.map(item => item.handler)),
      exclusive: distribution(items.map(item => item.exclusive)),
      shared: distribution(items.map(item => item.shared)),
      matched: items.filter(item => item.native !== null).length
    });
  }
  return summaries.sort((a, b) => a.owner.localeCompare(b.owner));
}

function animationLinks(window, animations) {
  const result = [];
  for (const entry of animations) {
    const overlap = intersect(window, {
      start: entry.start,
      end: entry.start + entry.duration
    });
    if (overlap) {
      result.push({
        start: entry.start,
        overlap: overlap.end - overlap.start,
        blocking: entry.blocking,
        scripts: entry.scripts.length
      });
    }
  }
  return result;
}

export function analyseCapture(run) {
  const bindings = bindEvents(run.operations, run.native);
  const windows = run.operations.map(op => ({
    id: op.id,
    start: Math.max(run.start, Math.min(op.input.time, op.dispatch)),
    end: op.receipt?.status === "frame" ? op.receipt.observed : op.committed
  }));
  const nativeTasks = run.native.filter(row => row.type === "longtask");
  const tasks = nativeTasks
    .map(row => intersect(
      { start: row.start, end: row.start + row.duration },
      { start: run.start, end: run.end ?? Infinity }
    ))
    .filter(Boolean);
  const cost = partitionTasks(tasks, windows);
  const animations = run.native.filter(row => row.type === "long-animation-frame");
  const rows = run.operations.map((op, index) => {
    const phases = previewPhases(op);
    const account = cost.accounts.get(op.id);
    const native = nativePhases(bindings.byOperation.get(op.id));
    return {
      id: op.id,
      owner: op.owner,
      kind: op.kind,
      target: op.target,
      touched: op.touched.slice(),
      revision: op.after,
      event: op.input.name,
      trusted: op.input.trusted,
      nativeRequired: op.nativeRequired === true,
      complete: phases.ready && op.input.trusted,
      nativeVerified: op.nativeRequired === true && native !== null,
      elapsed: phases.elapsed,
      handler: phases.handler,
      exclusive: account.exclusive,
      shared: account.shared,
      phases,
      native,
      animations: animationLinks(windows[index], animations)
    };
  });
  return {
    id: run.id,
    documentId: run.documentId,
    lastRevision: run.lastRevision,
    state: run.state,
    seal: run.seal ?? null,
    cutoff: Number.isFinite(run.cutoff) ? run.cutoff : null,
    excludedAfterClose: run.excludedAfterClose ?? 0,
    start: run.start,
    end: run.end,
    capabilities: { ...run.capabilities },
    lost: run.omittedNative + run.omittedEdits + Object.values(run.dropped).reduce((a, b) => a + b, 0),
    rows,
    owners: ownerSummary(rows),
    totals: {
      operations: rows.length,
      matched: bindings.byOperation.size,
      unmatched: bindings.unmatched.length,
      tasks: tasks.length,
      animations: animations.length,
      exclusive: cost.exclusive,
      shared: cost.shared,
      unclaimed: cost.unclaimed
    }
  };
}
