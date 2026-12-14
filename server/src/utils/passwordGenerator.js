/**
 * Cryptographically Secure Temporary Password Generator
 * Uses rejection-sampled crypto.randomInt (zero modulo bias) to produce
 * high-entropy temporary passwords guaranteed to satisfy complexity rules.
 * Never derives passwords from Register Numbers, names, or personal data.
 */
import crypto from 'crypto';

const UPPER_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER_CHARS = 'abcdefghjkmnpqrstuvwxyz';
const DIGIT_CHARS = '23456789';
const SPECIAL_CHARS = '!@#$%&*';
const ALL_CHARS = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS + SPECIAL_CHARS;

export function generateSecureTemporaryPassword(length = 12) {
  const targetLen = Math.max(10, Math.min(32, Number(length) || 12));
  const chars = [
    UPPER_CHARS[crypto.randomInt(UPPER_CHARS.length)],
    LOWER_CHARS[crypto.randomInt(LOWER_CHARS.length)],
    DIGIT_CHARS[crypto.randomInt(DIGIT_CHARS.length)],
    SPECIAL_CHARS[crypto.randomInt(SPECIAL_CHARS.length)]
  ];

  for (let i = chars.length; i < targetLen; i++) {
    chars.push(ALL_CHARS[crypto.randomInt(ALL_CHARS.length)]);
  }

  // Fisher-Yates shuffle using crypto.randomInt
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

export default { generateSecureTemporaryPassword };
