export class PreviewFrames {
  #request;
  #cancel;
  #clock;
  #jobs = new Map();
  #serial = 0;

  constructor({ request, cancel, clock }) {
    this.#request = request;
    this.#cancel = cancel;
    this.#clock = clock;
  }

  schedule(document, render, complete) {
    const key = ++this.#serial;
    const entry = {
      key,
      revision: document.revision,
      queued: this.#clock.now(),
      handle: null,
      resolve: null
    };
    entry.done = new Promise(resolve => { entry.resolve = resolve; });
    this.#jobs.set(key, entry);
    entry.handle = this.#request(stamp => {
      let detail;
      const start = this.#clock.now();
      try {
        detail = render(document);
      } catch (error) {
        this.#finish(entry, complete, {
          status: "render-error",
          message: String(error.message ?? error)
        });
        return;
      }
      const applied = this.#clock.now();
      entry.handle = this.#request(next => {
        this.#finish(entry, complete, {
          status: "frame",
          firstFrame: stamp,
          renderStart: start,
          applied,
          nextFrame: next,
          observed: this.#clock.now(),
          detail
        });
      });
    });
    return key;
  }

  #finish(entry, complete, fields) {
    if (!this.#jobs.delete(entry.key)) {
      return;
    }
    try {
      complete({
        revision: entry.revision,
        queued: entry.queued,
        ...fields
      });
    } finally {
      entry.resolve();
    }
  }

  async settle(timeout = 1500) {
    const pending = [...this.#jobs.values()].map(job => job.done);
    if (!pending.length) {
      return true;
    }
    let timer;
    try {
      return await Promise.race([
        Promise.all(pending).then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout); })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  dispose() {
    for (const job of this.#jobs.values()) {
      this.#cancel(job.handle);
      job.resolve();
    }
    this.#jobs.clear();
  }
}
