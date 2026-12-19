import { expect } from 'chai';
import { events } from '../src/lib/events.js';
import '../src/listeners.js';

describe('events', () => {
  it('emit runs every reaction in order; one that fails is logged and the rest still run', async () => {
    const seen = [];
    events.on('test.emit', () => seen.push('first'));
    events.on('test.emit', () => {
      throw new Error('broken');
    });
    events.on('test.emit', async ({ n }) => seen.push(`third ${n}`));
    const logged = [];
    const log = console.error;
    console.error = (line) => logged.push(line);
    try {
      await events.emit('test.emit', { n: 3 });
    } finally {
      console.error = log;
    }
    expect(seen).to.deep.equal(['first', 'third 3']);
    expect(logged).to.deep.equal(['A reaction to test.emit failed: broken']);
    await events.emit('nobody.listens', {}); // fine
  });

  it('emitOrFail stops at the first reaction that fails and gives the caller the error', async () => {
    const seen = [];
    events.on('test.fail', () => seen.push('first'));
    events.on('test.fail', () => {
      throw new Error('cannot');
    });
    events.on('test.fail', () => seen.push('never'));
    let error;
    await events.emitOrFail('test.fail', {}).catch((err) => (error = err));
    expect(error?.message).to.equal('cannot');
    expect(seen).to.deep.equal(['first']);
  });

  it('src/listeners.js wires the shop events', () => {
    expect(events.names()).to.include.members([
      'order.created',
      'order.status-changed',
      'order.refunded',
      'payment.succeeded',
      'refund.succeeded',
      'customer.created',
      'user.deleting',
    ]);
  });
});
