import { createHash } from 'node:crypto';

// sha256 of a random token, as hex. For secrets that are long random strings already (refresh
// tokens, Telegram link tokens): a fast hash is enough there, unlike passwords, which need bcrypt.
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
