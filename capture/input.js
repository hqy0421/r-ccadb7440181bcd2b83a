function controlOf(event) {
  const path = event.composedPath?.() ?? [event.target];
  for (const element of path) {
    if (element?.dataset?.control) {
      return element.dataset.control;
    }
  }
  return null;
}

export function describeInput(event, clock) {
  const now = clock.now();
  let time = event.timeStamp;
  if (time >= clock.timeOrigin && clock.timeOrigin > 0) {
    time -= clock.timeOrigin;
  }
  const valid = Number.isFinite(time) && time >= 0 && time <= now;
  return {
    name: event.type,
    time: valid ? time : now,
    clock: valid ? "dom" : "dispatch",
    trusted: event.isTrusted === true,
    control: controlOf(event),
    composing: event.isComposing === true,
    repeat: event.repeat === true,
    inputType: event.inputType ?? null
  };
}

export class InputOrigin {
  #clock;
  #lastKey = null;
  #before = null;

  constructor(clock) {
    this.#clock = clock;
  }

  key(event) {
    this.#before = null;
    this.#lastKey = {
      input: describeInput(event, this.#clock),
      target: event.target
    };
  }

  before(event) {
    this.#before = {
      input: describeInput(event, this.#clock),
      target: event.target
    };
  }

  consume(event) {
    const current = describeInput(event, this.#clock);
    const candidates = [this.#lastKey, this.#before];
    this.reset();
    for (const previous of candidates) {
      if (!previous || previous.target !== event.target) {
        continue;
      }
      const distance = current.time - previous.input.time;
      if (distance < 0 || distance > 250) {
        continue;
      }
      if (previous.input.trusted !== current.trusted) {
        continue;
      }
      return {
        ...previous.input,
        inputType: current.inputType,
        composing: current.composing
      };
    }
    return current;
  }

  reset() {
    this.#lastKey = null;
    this.#before = null;
  }
}
