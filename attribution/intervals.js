export function intersect(left, right) {
  const start = Math.max(left.start, right.start);
  const end = Math.min(left.end, right.end);
  return end > start ? { start, end } : null;
}

export function coalesce(intervals) {
  const sorted = intervals
    .filter(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const result = [];
  for (const item of sorted) {
    const tail = result.at(-1);
    if (tail && item.start <= tail.end) {
      tail.end = Math.max(tail.end, item.end);
    } else {
      result.push({ start: item.start, end: item.end });
    }
  }
  return result;
}

function addBoundary(points, time, action, value) {
  let point = points.get(time);
  if (!point) {
    point = { entering: [], exiting: [], busy: 0 };
    points.set(time, point);
  }
  if (action === "busy") {
    point.busy += value;
  } else {
    point[action].push(value);
  }
}

export function partitionTasks(tasks, windows) {
  const result = new Map();
  const points = new Map();
  for (const span of coalesce(tasks)) {
    addBoundary(points, span.start, "busy", 1);
    addBoundary(points, span.end, "busy", -1);
  }
  for (const window of windows) {
    result.set(window.id, { exclusive: 0, shared: 0 });
    if (window.end > window.start) {
      addBoundary(points, window.start, "entering", window.id);
      addBoundary(points, window.end, "exiting", window.id);
    }
  }
  const times = [...points.keys()].sort((a, b) => a - b);
  const active = new Set();
  let busy = 0;
  let unclaimed = 0;
  let shared = 0;
  let exclusive = 0;
  for (let i = 0; i < times.length - 1; i++) {
    const time = times[i];
    const point = points.get(time);
    for (const id of point.exiting) {
      active.delete(id);
    }
    for (const id of point.entering) {
      active.add(id);
    }
    busy += point.busy;
    if (!busy) {
      continue;
    }
    const duration = times[i + 1] - time;
    if (!active.size) {
      unclaimed += duration;
      continue;
    }
    const classification = active.size === 1 ? "exclusive" : "shared";
    if (classification === "shared") {
      shared += duration;
    } else {
      exclusive += duration;
    }
    for (const id of active) {
      const account = result.get(id);
      account[classification] += duration;
    }
  }
  return { accounts: result, exclusive, shared, unclaimed };
}

export function percentile(values, fraction) {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
    throw new RangeError("Expected a quantile from zero to one");
  }
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) {
    return null;
  }
  const rank = Math.max(0, Math.ceil(sorted.length * fraction) - 1);
  return sorted[rank];
}

export function distribution(values) {
  const observed = values.filter(Number.isFinite);
  if (!observed.length) {
    return { count: 0, min: null, median: null, p95: null, max: null };
  }
  return {
    count: observed.length,
    min: percentile(observed, 0),
    median: percentile(observed, 0.5),
    p95: percentile(observed, 0.95),
    max: percentile(observed, 1)
  };
}
