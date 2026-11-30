import { BaseModel } from '../../lib/BaseModel.js';
import { settings } from '../settings/model.js';
import { normalizeEmail } from '../users/model.js';
import { PasswordFailureCollection } from './schema.js';

// Wrong passwords per email (settings.passwordLock). Rate limits per IP do not stop an attack
// spread over thousands of addresses; this counts per account instead. Only password login is
// locked: the email code still works, so nobody can lock the real user out by typing wrong
// passwords on purpose. Unknown emails are counted and locked the same way, so a lock does not
// reveal whether an account exists.
export class PasswordFailure extends BaseModel {
  static schema = PasswordFailureCollection;

  // Minutes until password login opens again for this email, or 0 if it is open.
  static async lockedMinutes(email) {
    return Math.ceil((await this.lockedSeconds(email)) / 60);
  }

  // Seconds until password login opens again for this email, or 0 if it is open.
  static async lockedSeconds(email) {
    const { maxFailures } = settings.passwordLock;
    const record = await this.findOne(
      { email: normalizeEmail(email), failures: { $gte: maxFailures }, expiresAt: { $gt: new Date() } },
      { required: false },
    );
    return record ? Math.ceil((record.expiresAt - Date.now()) / 1000) : 0;
  }

  // One more wrong password. Atomic, so parallel guesses are all counted. Each failure moves the
  // end of the lock to lockMinutes from now.
  static async record(email) {
    const expiresAt = new Date(Date.now() + settings.passwordLock.lockMinutes * 60_000);
    await this.updateOne(
      { email: normalizeEmail(email) },
      { $inc: { failures: 1 }, $set: { expiresAt } },
      { upsert: true },
    );
  }

  // A successful login (by password or by code) starts the count afresh.
  static async clear(email) {
    await this.deleteMany({ email: normalizeEmail(email) });
  }
}
