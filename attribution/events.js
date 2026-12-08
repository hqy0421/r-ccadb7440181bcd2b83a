function priority(native, input) {
  if (native.name !== input.name) {
    return null;
  }
  if (native.control && input.control && native.control !== input.control) {
    return null;
  }
  const distance = Math.abs(native.start - input.time);
  if (distance > 2) {
    return null;
  }
  return distance;
}

export function bindEvents(operations, records) {
  const events = records.filter(record => record.type === "event");
  const buckets = new Map();
  for (const [index, entry] of events.entries()) {
    const bucket = Math.floor(entry.start / 4);
    if (!buckets.has(bucket)) {
      buckets.set(bucket, []);
    }
    buckets.get(bucket).push(index);
  }
  const pairs = [];
  for (const op of operations) {
    if (!op.input.trusted || op.input.clock !== "dom") {
      continue;
    }
    const bucket = Math.floor(op.input.time / 4);
    for (const key of [bucket - 1, bucket, bucket + 1]) {
      for (const index of buckets.get(key) ?? []) {
        const distance = priority(events[index], op.input);
        if (distance !== null) {
          pairs.push({ op: op.id, index, distance });
        }
      }
    }
  }
  pairs.sort((a, b) => a.distance - b.distance || a.op - b.op || a.index - b.index);
  const taken = new Set();
  const byOperation = new Map();
  for (const pair of pairs) {
    if (taken.has(pair.index) || byOperation.has(pair.op)) {
      continue;
    }
    taken.add(pair.index);
    byOperation.set(pair.op, events[pair.index]);
  }
  return {
    byOperation,
    unmatched: events.filter((_, index) => !taken.has(index))
  };
}

export function nativePhases(entry) {
  if (!entry) {
    return null;
  }
  const inputDelay = Math.max(0, entry.processingStart - entry.start);
  const processing = Math.max(0, entry.processingEnd - entry.processingStart);
  const remainder = entry.duration - inputDelay - processing;
  return {
    interaction: entry.interactionId,
    inputDelay,
    processing,
    duration: entry.duration,
    presentationEstimate: Math.max(0, remainder)
  };
}

export function previewPhases(op) {
  const receipt = op.receipt;
  const ready = receipt?.status === "frame" && receipt.revision === op.after;
  const input = Math.min(op.dispatch, op.input.time);
  const elapsed = ready ? Math.max(0, receipt.observed - input) : null;
  return {
    input,
    dispatchLag: op.dispatch - input,
    handler: Math.max(0, op.committed - op.dispatch),
    waiting: ready ? Math.max(0, receipt.renderStart - op.committed) : null,
    rendering: ready ? Math.max(0, receipt.applied - receipt.renderStart) : null,
    frameGap: ready ? Math.max(0, receipt.nextFrame - receipt.firstFrame) : null,
    afterApply: ready ? Math.max(0, receipt.observed - receipt.applied) : null,
    elapsed,
    ready
  };
}
