// Things that happened in the shop, and who reacts to them. A module that does something (an order
// was paid) only says so: events.emit('order.paid', { order }). The modules that care (the order
// email, the sales numbers, later Telegram) listen. So the order knows nothing about emails or
// reports, and adding a reaction does not touch the code that does the thing.
//
// Who listens to what is one table: src/listeners.js.
//
// Two ways to tell:
//   emit(name, data)        something happened; the reactions (emails, numbers, messages) are side
//                           effects: one that fails is logged and the others still run, and the
//                           caller never sees an error (the order is paid whatever the email does)
//   emitOrFail(name, data)  every reaction is part of the job (deleting a user's data before the
//                           user): the first one that fails stops it and the caller gets the error
// Both wait for the reactions, in the order they were added, so when the request answers, the
// email has gone and the numbers are counted.
class Events {
  #listeners = new Map();

  on(name, listener) {
    if (!this.#listeners.has(name)) this.#listeners.set(name, []);
    this.#listeners.get(name).push(listener);
  }

  async emit(name, data) {
    for (const listener of this.#listeners.get(name) ?? []) {
      try {
        await listener(data);
      } catch (err) {
        console.error(`A reaction to ${name} failed: ${err.message}`);
      }
    }
  }

  async emitOrFail(name, data) {
    for (const listener of this.#listeners.get(name) ?? []) await listener(data);
  }

  // Tests only: the names that have listeners.
  names() {
    return [...this.#listeners.keys()];
  }
}

export const events = new Events();
