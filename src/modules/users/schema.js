import mongoose from 'mongoose';
import { toJSONPlugin } from '../../db.js';

// How this module's data is stored in MongoDB. The record classes in model.js work on top of it.

// ---------- User ----------

// customer: buys in the shop. manager: works in the CRM. admin: everything, incl. managing staff.
export const ROLES = ['admin', 'manager', 'customer'];
// Roles that work in the CRM: they see and change what customers cannot.
export const STAFF_ROLES = ['manager', 'admin'];

const userSchema = new mongoose.Schema(
  {
    // The login. Stored lowercased, so Ann@Mail.com and ann@mail.com are the same account.
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    // Only a bcrypt hash, never the password itself. select: false keeps it out of every
    // query unless asked for explicitly (.select('+passwordHash')), which only login does.
    // Empty for a guest, and for a guest who became an account by an email code and has not
    // set a password yet: no password can match it (see verifyPassword).
    passwordHash: { type: String, select: false },
    // Indexed: the CRM lists customers by role.
    role: { type: String, enum: ROLES, default: 'customer', index: true },
    // Set when an account with history (orders) was deleted: the record stays so its orders keep
    // their customer, but the personal data is wiped and nobody can log in to it (see User.delete).
    deletedAt: { type: Date, default: null },
    // A customer who ordered without an account (see User.forGuestOrder): a record for the CRM and
    // for their orders, with no password. Logging in with an email code proves the email and turns
    // it into an ordinary account (the flag goes); registering with a password is refused (409).
    guest: { type: Boolean },
    // When the user first proved this email is theirs (logged in with an email code).
    emailVerifiedAt: { type: Date },
  },
  { timestamps: true },
);

// Second safety net: even if a query does load the hash, it never gets into a response.
userSchema.plugin(toJSONPlugin, { hide: ['passwordHash'] });

export const UserCollection = mongoose.model('User', userSchema);
