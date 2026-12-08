function scalar(value) {
  return Number.isFinite(value) ? value : null;
}

function eventRecord(entry) {
  const node = entry.target;
  return {
    type: "event",
    name: entry.name,
    start: entry.startTime,
    duration: entry.duration,
    processingStart: entry.processingStart,
    processingEnd: entry.processingEnd,
    interactionId: entry.interactionId || 0,
    control: node?.closest?.("[data-control]")?.dataset.control ?? null
  };
}

function taskRecord(entry) {
  return {
    type: "longtask",
    name: entry.name,
    start: entry.startTime,
    duration: entry.duration,
    containers: Array.from(entry.attribution ?? [], item => ({
      relation: item.name,
      kind: item.containerType,
      id: item.containerId || null
    }))
  };
}

function animationRecord(entry) {
  return {
    type: "long-animation-frame",
    start: entry.startTime,
    duration: entry.duration,
    blocking: scalar(entry.blockingDuration),
    renderStart: scalar(entry.renderStart),
    styleAndLayoutStart: scalar(entry.styleAndLayoutStart),
    firstUIEventTimestamp: scalar(entry.firstUIEventTimestamp),
    scripts: Array.from(entry.scripts ?? [], script => ({
      start: script.startTime,
      duration: script.duration,
      executionStart: scalar(script.executionStart),
      invoker: script.invoker ?? "",
      functionName: script.sourceFunctionName ?? "",
      path: localScriptPath(script.sourceURL),
      forcedStyle: scalar(script.forcedStyleAndLayoutDuration)
    }))
  };
}

function localScriptPath(value) {
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value);
    return url.origin === location.origin ? url.pathname : null;
  } catch {
    return null;
  }
}

const readers = new Map([
  ["event", eventRecord],
  ["longtask", taskRecord],
  ["long-animation-frame", animationRecord]
]);

export class NativeTimeline {
  #Observer;
  #pipes = [];
  #collect;
  #origin;
  #dropped = {};
  #capabilities = {};

  constructor(Observer = globalThis.PerformanceObserver) {
    this.#Observer = Observer;
  }

  start(origin, collect) {
    if (this.#collect) {
      throw new Error("Observers already attached");
    }
    this.#origin = origin;
    this.#collect = collect;
    this.#capabilities = {};
    this.#dropped = {};
    for (const [type, read] of readers) {
      this.#capabilities[type] = false;
      if (!this.#Observer?.supportedEntryTypes?.includes(type)) {
        continue;
      }
      const pipe = new this.#Observer((list, observer, options) => {
        if (!this.#collect) {
          return;
        }
        const dropped = options?.droppedEntriesCount;
        if (Number.isFinite(dropped)) {
          this.#dropped[type] = Math.max(this.#dropped[type] ?? 0, dropped);
        }
        this.#receive(list.getEntries(), read);
      });
      try {
        const options = { type, buffered: false };
        if (type === "event") {
          options.durationThreshold = 16;
        }
        pipe.observe(options);
        this.#pipes.push({ pipe, read });
        this.#capabilities[type] = true;
      } catch {
        pipe.disconnect();
      }
    }
    return { ...this.#capabilities };
  }

  #receive(entries, read) {
    for (const entry of entries) {
      if (entry.startTime + entry.duration >= this.#origin) {
        this.#collect(read(entry));
      }
    }
  }

  drain() {
    for (const { pipe, read } of this.#pipes) {
      this.#receive(pipe.takeRecords(), read);
    }
  }

  stop() {
    this.drain();
    for (const { pipe } of this.#pipes) {
      pipe.disconnect();
    }
    this.#pipes = [];
    this.#collect = null;
    return { ...this.#dropped };
  }
}
