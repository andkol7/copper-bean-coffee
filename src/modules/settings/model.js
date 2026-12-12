import { SettingCollection } from './schema.js';
import { BaseModel } from '../../lib/BaseModel.js';
import { config } from '../../config.js';
import { badRequest } from '../../lib/errors.js';
import { placeholders, render } from '../../lib/template.js';
import { ABOUT, DEFAULTS } from './defaults.js';

// Shop settings: limits and short messages. One object for the whole app.
// Email texts are not here: they are records of their own (modules/email-templates).
//
// Not the same as src/config.js: config is about the environment (database URL, secrets) and
// comes from .env; settings are about how the shop behaves and are stored in the database,
// so an admin can change them from the CRM without a deploy.
//
// Defaults live in defaults.js. The database keeps only what an admin changed, and load() lays that
// over the defaults. Texts are templates: {name}, {code} etc. are filled in by render().
//
//   import { settings } from '../settings/model.js';
//   settings.otp.maxAttempts
//   settings.message('otpCooldown', { seconds: 42 })

// The one settings document in the database.
class SettingRecord extends BaseModel {
  static schema = SettingCollection;
}
const KEY = 'main';

class Settings {
  static #instance;

  // Always the same object: every module that imports settings sees the same values.
  static getInstance() {
    this.#instance ??= new Settings();
    return this.#instance;
  }

  #overrides = {};

  constructor() {
    this.#apply();
  }

  // Reads the admin's changes from the database. server.js calls it once at startup;
  // until then (and in tests that do not call it) the defaults are used.
  async load() {
    const record = await SettingRecord.findOne({ key: KEY }, { required: false });
    this.#overrides = record?.values ?? {};
    this.#apply();
    return this;
  }

  // Saves changes (from the settings page) and applies them right away.
  // Nested: update({ otp: { maxAttempts: 3 } }) leaves ttlMinutes as it was.
  // null goes back to the default: { otp: { maxAttempts: null } } for one value, { otp: null } for a
  // section. A value equal to its default is not kept either, so it shows as "not changed".
  async update(changes) {
    checkTexts(changes);
    this.#overrides = prune(merge(this.#overrides, changes), DEFAULTS);
    await SettingRecord.updateOne({ key: KEY }, { $set: { values: this.#overrides } }, { upsert: true });
    this.#apply();
    return this;
  }

  // Back to the defaults (also handy in tests).
  async reset() {
    this.#overrides = {};
    await SettingRecord.updateOne({ key: KEY }, { $set: { values: {} } }, { upsert: true });
    this.#apply();
    return this;
  }

  // For the settings page: every value as it is now, the defaults, only what an admin changed,
  // and a line about each section.
  describe() {
    const values = Object.fromEntries(Object.keys(DEFAULTS).map((section) => [section, this[section]]));
    return { values, defaults: DEFAULTS, changed: prune(this.#overrides, DEFAULTS), about: ABOUT };
  }

  // An address on the website: settings.link('order', { orderId }) -> http://localhost:3000/order?id=...
  link(name, vars = {}) {
    const template = this.links[name];
    if (template === undefined) throw new Error(`No link "${name}" in settings`);
    return render(template, { appUrl: config.APP_URL, ...vars });
  }

  // What the Telegram bot says, filled in: settings.botText('linked', { name, email }).
  botText(name, vars = {}) {
    const template = this.bot[name];
    if (template === undefined) throw new Error(`No bot text "${name}" in settings`);
    return render(template, vars);
  }

  // A short message with its {placeholders} filled in: settings.message('otpCooldown', { seconds: 42 }).
  message(name, vars = {}) {
    const template = this.messages[name];
    if (template === undefined) throw new Error(`No message "${name}" in settings`);
    return render(template, vars);
  }

  // Current values = defaults with the admin's changes on top, as plain properties.
  // Only sections that exist in DEFAULTS are applied, so a stray key in the database
  // (say, "load") can never replace a method of this object.
  #apply() {
    const values = merge(DEFAULTS, this.#overrides);
    for (const section of Object.keys(DEFAULTS)) this[section] = values[section];
  }
}

// Deep merge of plain objects: `extra` wins, nested objects are merged, not replaced.
function merge(base, extra) {
  const result = { ...base };
  for (const [key, value] of Object.entries(extra ?? {})) {
    const both = isPlainObject(value) && isPlainObject(base?.[key]);
    result[key] = both ? merge(base[key], value) : value;
  }
  return result;
}

// The admin's changes without what means "the default": null, a value equal to the default, an empty
// section, and anything the defaults do not have (an old setting that was removed from the code).
function prune(overrides, defaults) {
  const result = {};
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (value === null || !Object.hasOwn(defaults, key)) continue;
    if (isPlainObject(value) && isPlainObject(defaults[key])) {
      const inner = prune(value, defaults[key]);
      if (Object.keys(inner).length) result[key] = inner;
    } else if (value !== defaults[key]) result[key] = value;
  }
  return result;
}

// A changed text may use only the {placeholders} of its default: those are the ones the code fills in,
// any other would reach customers as "{secnds}". A link must stay on this shop's website.
function checkTexts(changes, defaults = DEFAULTS, path = []) {
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (!Object.hasOwn(defaults, key)) continue;
    const setting = [...path, key].join('.');
    if (isPlainObject(value)) checkTexts(value, defaults[key], [...path, key]);
    if (typeof value !== 'string' || typeof defaults[key] !== 'string') continue;
    const allowed = placeholders(defaults[key]);
    const unknown = placeholders(value).filter((name) => !allowed.includes(name));
    if (unknown.length) {
      const list = (names) => names.map((name) => `{${name}}`).join(', ') || 'none';
      throw badRequest(settings.message('settingUnknownPlaceholders', { setting, unknown: list(unknown), allowed: list(allowed) }));
    }
    if (path[0] === 'links' && !value.startsWith('{appUrl}')) throw badRequest(settings.message('settingLinkOutside', { setting }));
  }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export const settings = Settings.getInstance();
