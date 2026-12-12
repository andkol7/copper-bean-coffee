import { z } from 'zod';
import { email } from '../../lib/validation.js';

// POST /api/v1/auth/otp. channel: where to send the code; email by default.
export const otpRequest = z.object({ email, channel: z.enum(['email', 'telegram']).optional() });
