/**
 * Custom College Register Number Sequence Generator & Validator (Client Preview Helper)
 * Matches server-side sequence rules: 01..99 -> A0..A9 -> B0..B9 -> ... -> Z0..Z9.
 */

export const MAX_SUFFIXES_PER_PREFIX = 359;
export const DEFAULT_BULK_MAX_BATCH_SIZE = 359;

const SUFFIX_NUMERIC_REGEX = /^(?:0[1-9]|[1-9][0-9])$/;
const SUFFIX_ALPHA_REGEX = /^[A-Z][0-9]$/;
const VALID_GENERAL_REGNO_REGEX = /^[A-Z0-9]{6,20}$/;

export function suffixToIndex(rawSuffix) {
  const s = String(rawSuffix ?? '').trim().toUpperCase();
  if (s.length !== 2) return null;

  if (SUFFIX_NUMERIC_REGEX.test(s)) {
    const num = Number(s);
    return num >= 1 && num <= 99 ? num - 1 : null;
  }

  if (SUFFIX_ALPHA_REGEX.test(s)) {
    const letterIdx = s.charCodeAt(0) - 65;
    const digit = Number(s[1]);
    return 99 + letterIdx * 10 + digit;
  }

  return null;
}

export function indexToSuffix(index) {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_SUFFIXES_PER_PREFIX) {
    return null;
  }
  if (index < 99) {
    return String(index + 1).padStart(2, '0');
  }
  const offset = index - 99;
  const letter = String.fromCharCode(65 + Math.floor(offset / 10));
  const digit = offset % 10;
  return `${letter}${digit}`;
}

export function parseRangeRegisterNumber(raw) {
  if (typeof raw !== 'string') {
    return { valid: false, error: 'Register Number must be a text string.' };
  }
  const normalized = raw.trim().toUpperCase();
  if (!normalized) {
    return { valid: false, error: 'Register Number cannot be empty.' };
  }
  if (!/^[A-Z0-9]+$/.test(normalized)) {
    return {
      valid: false,
      error: `Invalid characters in "${normalized}". Use uppercase letters and digits only.`
    };
  }
  if (normalized.length < 4 || normalized.length > 20) {
    return {
      valid: false,
      error: `Register Number "${normalized}" must be between 4 and 20 characters long.`
    };
  }
  const prefix = normalized.slice(0, -2);
  const suffix = normalized.slice(-2);
  if (!/[A-Z]/.test(normalized) || !/[0-9]/.test(normalized)) {
    return {
      valid: false,
      error: `Register Number "${normalized}" must be a valid alphanumeric college identifier.`
    };
  }
  const index = suffixToIndex(suffix);
  if (index === null) {
    return {
      valid: false,
      error: `Unsupported suffix "${suffix}" in "${normalized}". Final two characters must be 01-99 or A0-Z9 (never 00 or A10/B10).`
    };
  }
  return { valid: true, normalized, prefix, suffix, index };
}

export function generateRegisterNumberRange(startRaw, endRaw, maxBatchSize = DEFAULT_BULK_MAX_BATCH_SIZE) {
  const start = parseRangeRegisterNumber(startRaw);
  if (!start.valid) {
    return { success: false, error: `Invalid Start Register Number: ${start.error}` };
  }
  const end = parseRangeRegisterNumber(endRaw);
  if (!end.valid) {
    return { success: false, error: `Invalid End Register Number: ${end.error}` };
  }
  if (start.prefix !== end.prefix || start.normalized.length !== end.normalized.length) {
    return {
      success: false,
      error: `Prefix mismatch: Start prefix "${start.prefix}" does not match End prefix "${end.prefix}". Use identical fixed prefix and 2-character suffix (never A10, B10, etc.).`
    };
  }
  if (end.index < start.index) {
    return {
      success: false,
      error: `Reversed range: "${end.normalized}" comes before "${start.normalized}" in the sequence.`
    };
  }
  const count = end.index - start.index + 1;
  const effectiveMax = Number.isInteger(maxBatchSize) && maxBatchSize > 0
    ? Math.min(maxBatchSize, MAX_SUFFIXES_PER_PREFIX)
    : DEFAULT_BULK_MAX_BATCH_SIZE;

  if (count > effectiveMax) {
    return {
      success: false,
      error: `Requested range contains ${count} accounts, exceeding the maximum batch size of ${effectiveMax}.`
    };
  }

  const registerNumbers = [];
  for (let idx = start.index; idx <= end.index; idx++) {
    registerNumbers.push(`${start.prefix}${indexToSuffix(idx)}`);
  }

  return {
    success: true,
    prefix: start.prefix,
    startRegisterNumber: start.normalized,
    endRegisterNumber: end.normalized,
    startSuffix: start.suffix,
    endSuffix: end.suffix,
    totalCount: registerNumbers.length,
    registerNumbers
  };
}

export function validateRegisterNumberFormat(raw) {
  if (raw === null || raw === undefined) return { valid: false, error: 'Missing Register Number.' };
  const str = String(raw).trim();
  if (!str) return { valid: false, error: 'Empty Register Number.' };
  if (/^[=+\-@\t\r]/.test(str)) {
    return { valid: false, error: 'Unsafe formula characters rejected.' };
  }
  const normalized = str.toUpperCase();
  if (!VALID_GENERAL_REGNO_REGEX.test(normalized) || !/[A-Z]/.test(normalized) || !/[0-9]/.test(normalized)) {
    return { valid: false, error: `Invalid Register Number format "${normalized}".` };
  }
  return { valid: true, normalized };
}
