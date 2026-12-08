import { expect } from 'chai';
import { SettingCollection as Setting } from '../src/modules/settings/schema.js';
import { settings } from '../src/modules/settings/model.js';
import { startDb, stopDb } from './helpers/db.js';

describe('settings', () => {
  before(async () => {
    await startDb();
    await Setting.init();
  });
  after(async () => {
    await settings.reset();
    await stopDb();
  });
  afterEach(() => settings.reset());

  it('is one shared object with defaults before anything is loaded', async () => {
    const again = (await import('../src/modules/settings/model.js')).settings;
    expect(again).to.equal(settings);
    expect(settings.otp).to.deep.equal({ ttlMinutes: 10, maxAttempts: 5, resendCooldownSeconds: 60 });
  });

  it('fills placeholders in messages', () => {
    expect(settings.message('otpCooldown', { seconds: 42 })).to.equal('Wait 42 s before asking for a new code');
  });

  it('leaves an unknown placeholder visible instead of making it empty', async () => {
    // update() refuses such a text (below), but one may already be in the database.
    await Setting.updateOne({ key: 'main' }, { values: { messages: { otpCooldown: 'Wait {secnds} s' } } }, { upsert: true });
    await settings.load();
    expect(settings.message('otpCooldown', { seconds: 5 })).to.equal('Wait {secnds} s');
  });

  it('refuses a text with a placeholder its default does not have, and a link off the website', async () => {
    const err = await settings.update({ messages: { otpCooldown: 'Wait {secnds} s' } }).catch((e) => e);
    expect(err.status).to.equal(400);
    expect(err.message).to.equal('messages.otpCooldown: unknown placeholders {secnds}. It can use: {seconds}');

    const link = await settings.update({ links: { order: 'https://evil.example/order?id={orderId}' } }).catch((e) => e);
    expect(link.status).to.equal(400);
    expect(settings.links.order).to.equal('{appUrl}/order?id={orderId}'); // nothing was changed

    await settings.update({ messages: { otpCooldown: 'Please wait {seconds} seconds' }, links: { messages: '{appUrl}/inbox' } });
    expect(settings.message('otpCooldown', { seconds: 5 })).to.equal('Please wait 5 seconds');
  });

  it('null puts a value or a section back to the default; a value equal to the default is not kept', async () => {
    await settings.update({ otp: { maxAttempts: 3, ttlMinutes: 5 }, orders: { numberPrefix: 'CB-', numberStart: 5000 } });
    expect(settings.describe().changed).to.deep.equal({ otp: { maxAttempts: 3, ttlMinutes: 5 }, orders: { numberStart: 5000 } });

    await settings.update({ otp: { maxAttempts: null } });
    expect(settings.otp).to.include({ maxAttempts: 5, ttlMinutes: 5 });
    await settings.update({ otp: null, orders: { numberStart: 1001 } });
    expect(settings.describe().changed).to.deep.equal({});
    expect((await Setting.findOne({ key: 'main' }).lean()).values).to.deep.equal({});
  });

  it('describe gives the page values, defaults, changes and a line per section', async () => {
    await settings.update({ addresses: { maxPerUser: 3 } });
    const { values, defaults, changed, about } = settings.describe();
    expect(values.addresses.maxPerUser).to.equal(3);
    expect(defaults.addresses.maxPerUser).to.equal(10);
    expect(changed).to.deep.equal({ addresses: { maxPerUser: 3 } });
    expect(Object.keys(about)).to.have.members(Object.keys(defaults)); // every section is explained
  });

  it('update changes only the given values and saves them to the database', async () => {
    await settings.update({ otp: { maxAttempts: 3 } });
    expect(settings.otp).to.deep.equal({ ttlMinutes: 10, maxAttempts: 3, resendCooldownSeconds: 60 });

    const saved = await Setting.findOne({ key: 'main' }).lean();
    expect(saved.values).to.deep.equal({ otp: { maxAttempts: 3 } }); // only the change, not all defaults
  });

  it('load lays the database values over the defaults', async () => {
    await Setting.updateOne({ key: 'main' }, { values: { otp: { maxAttempts: 3 } } }, { upsert: true });
    await settings.load();
    expect(settings.otp.maxAttempts).to.equal(3);
    expect(settings.otp.ttlMinutes).to.equal(10); // default kept
  });

  it('a stray key in the database cannot replace a method', async () => {
    await Setting.updateOne({ key: 'main' }, { values: { load: 'oops', message: 'oops' } }, { upsert: true });
    await settings.load();
    expect(settings.load).to.be.a('function');
    expect(settings.message('otpCodeSent')).to.be.a('string');
  });

  it('reset goes back to the defaults', async () => {
    await settings.update({ otp: { ttlMinutes: 1 } });
    await settings.reset();
    expect(settings.otp.ttlMinutes).to.equal(10);
  });
});
