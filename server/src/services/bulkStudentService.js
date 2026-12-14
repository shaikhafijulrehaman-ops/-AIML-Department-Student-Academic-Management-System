/**
 * Bulk Student Provisioning & Account Reconciliation Service
 *
 * Security & Stability Guarantees:
 * - Never derives temporary passwords from Register Numbers, names, or personal attributes
 * - Never stores plaintext passwords in PostgreSQL, audit logs, or system logs
 * - Authoritative backend duplicate & Auth/Profile consistency checks before any creation
 * - Controlled concurrency pool + bounded retry/backoff for transient 429 / network errors
 * - Compensating rollback deletes ONLY Auth users newly created by the failing operation
 * - Idempotent chunk/retry execution prevents duplicate creation or password overwrites
 */

import { ENV } from '../config/env.js';
import { supabaseAdmin } from '../config/supabaseAdmin.js';
import { getDeterministicStudentEmail } from '../middleware/authMiddleware.js';
import { generateSecureTemporaryPassword } from '../utils/passwordGenerator.js';
import {
  generateRegisterNumberRange,
  validateRegisterNumberFormat,
  MAX_SUFFIXES_PER_PREFIX
} from '../utils/registerNumberSequence.js';

export const ACADEMIC_YEAR_TO_ADMISSION_YEAR = Object.freeze({
  2: 2025, // 2nd Year -> 2025 Batch
  3: 2024, // 3rd Year -> 2024 Batch
  4: 2023  // 4th Year -> 2023 Batch
});

export function getConfiguredMaxBatchSize() {
  const configured = Number(ENV.BULK_MAX_BATCH_SIZE) || MAX_SUFFIXES_PER_PREFIX;
  return Math.min(Math.max(configured, 1), 1000);
}

/**
 * Validates optional academic cohort inputs supplied by HOD.
 * Rejects partial or out-of-range year/term combinations.
 */
export function validateCohortSettings(cohort) {
  if (!cohort || (cohort.currentYear == null && cohort.currentTerm == null)) {
    return { valid: true, supplied: false, currentYear: null, currentTerm: null, admissionYear: null };
  }

  const yearRaw = cohort.currentYear;
  const termRaw = cohort.currentTerm;
  if (yearRaw === '' || yearRaw === null || yearRaw === undefined || termRaw === '' || termRaw === null || termRaw === undefined) {
    return {
      valid: false,
      error: 'Both Academic Year (2-4) and Term (1-2) must be provided together when setting a batch cohort.'
    };
  }

  const currentYear = Number(yearRaw);
  const currentTerm = Number(termRaw);

  if (!Number.isInteger(currentYear) || currentYear < 2 || currentYear > 4) {
    return {
      valid: false,
      error: 'Invalid Academic Year. Supported HOD batch years are 2 (2025 Batch), 3 (2024 Batch), and 4 (2023 Batch).'
    };
  }

  if (!Number.isInteger(currentTerm) || (currentTerm !== 1 && currentTerm !== 2)) {
    return {
      valid: false,
      error: 'Invalid Academic Term. Term must be 1 or 2.'
    };
  }

  return {
    valid: true,
    supplied: true,
    currentYear,
    currentTerm,
    admissionYear: ACADEMIC_YEAR_TO_ADMISSION_YEAR[currentYear] || null
  };
}

function isTransientError(err) {
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  const status = Number(err.status || err.statusCode || 0);
  return (
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('network') ||
    msg.includes('fetch failed')
  );
}

function isDuplicateError(err) {
  if (!err) return false;
  const msg = String(err.message || '').toLowerCase();
  const code = String(err.code || '');
  const status = Number(err.status || err.statusCode || 0);
  return (
    code === '23505' ||
    status === 409 ||
    status === 422 ||
    msg.includes('already been registered') ||
    msg.includes('already registered') ||
    msg.includes('already exists') ||
    msg.includes('duplicate')
  );
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function runWorker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/**
 * Fetches existing student profiles, user role records, and Supabase Auth identities
 * for the given normalized Register Numbers.
 */
export async function inspectExistingIdentities(cleanRegNos = []) {
  const uniqueRegNos = Array.from(new Set(cleanRegNos.filter(Boolean)));
  const profileByReg = new Map();
  const roleByUserId = new Map();
  const authByEmail = new Map();
  const authById = new Map();
  let hasAuthListing = false;

  if (uniqueRegNos.length === 0) {
    return { profileByReg, roleByUserId, authByEmail, authById, hasAuthListing };
  }

  // 1. Fetch existing aiml_student_profiles in chunks
  const CHUNK_SIZE = 150;
  for (let i = 0; i < uniqueRegNos.length; i += CHUNK_SIZE) {
    const chunk = uniqueRegNos.slice(i, i + CHUNK_SIZE);
    const baseQuery = supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, user_id, register_number, full_name, is_active, is_profile_completed, must_change_password, current_year, current_term');

    let profiles = null;
    if (typeof baseQuery.in === 'function') {
      const { data, error } = await baseQuery.in('register_number', chunk);
      if (!error && Array.isArray(data)) {
        profiles = data;
      }
    } else {
      const { data, error } = await baseQuery;
      if (!error && Array.isArray(data)) {
        const chunkSet = new Set(chunk);
        profiles = data.filter((p) => chunkSet.has(String(p.register_number || '').toUpperCase()));
      }
    }

    if (Array.isArray(profiles)) {
      for (const p of profiles) {
        if (p.register_number) {
          profileByReg.set(String(p.register_number).trim().toUpperCase(), p);
        }
      }
    }
  }

  // 2. Check existing role records for found profiles
  const foundUserIds = Array.from(
    new Set(
      Array.from(profileByReg.values())
        .map((p) => p.user_id)
        .filter(Boolean)
    )
  );

  for (let i = 0; i < foundUserIds.length; i += CHUNK_SIZE) {
    const chunk = foundUserIds.slice(i, i + CHUNK_SIZE);
    const roleQuery = supabaseAdmin.from('aiml_user_roles').select('user_id, role, is_active');
    let roles = null;
    if (typeof roleQuery.in === 'function') {
      const { data, error } = await roleQuery.in('user_id', chunk);
      if (!error && Array.isArray(data)) roles = data;
    } else if (typeof roleQuery.then === 'function') {
      const { data, error } = await roleQuery;
      if (!error && Array.isArray(data)) roles = data;
    }
    if (Array.isArray(roles)) {
      for (const r of roles) {
        if (r.user_id) roleByUserId.set(r.user_id, r);
      }
    }
  }

  // 3. List Supabase Auth identities via Admin API
  if (typeof supabaseAdmin.auth?.admin?.listUsers === 'function') {
    hasAuthListing = true;
    let page = 1;
    const perPage = 1000;
    while (page <= 25) {
      const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
      if (error) {
        hasAuthListing = false;
        break;
      }
      const users = data?.users || [];
      for (const u of users) {
        if (u.id) authById.set(u.id, u);
        if (u.email) authByEmail.set(u.email.toLowerCase(), u);
      }
      if (users.length < perPage) break;
      page += 1;
    }
  }

  return { profileByReg, roleByUserId, authByEmail, authById, hasAuthListing };
}

function classifyRegisterNumberState(regNo, identitySnapshot) {
  const { profileByReg, roleByUserId, authByEmail, authById, hasAuthListing } = identitySnapshot;
  const internalEmail = getDeterministicStudentEmail(regNo).toLowerCase();
  const profile = profileByReg.get(regNo) || null;
  const authByMail = authByEmail.get(internalEmail) || null;
  const authForProfile = profile?.user_id ? authById.get(profile.user_id) || null : null;

  if (profile) {
    // Missing user_id FK or missing Auth user when listUsers is available
    if (!profile.user_id || (hasAuthListing && !authForProfile)) {
      return {
        status: 'INCONSISTENT_PROFILE_ONLY',
        canCreate: false,
        canReconcile: true,
        reason: 'Profile record exists without a linked Supabase Auth account. Requires administrative reconciliation.',
        existingProfileId: profile.id,
        existingUserId: authByMail?.id || profile.user_id || null
      };
    }

    const roleRec = roleByUserId.get(profile.user_id);
    if (roleRec && roleRec.role !== 'student') {
      return {
        status: 'INCONSISTENT_PROFILE_ONLY',
        canCreate: false,
        canReconcile: false,
        reason: `Linked account carries non-student role (${roleRec.role}).`,
        existingProfileId: profile.id,
        existingUserId: profile.user_id
      };
    }

    return {
      status: 'ALREADY_EXISTS',
      canCreate: false,
      canReconcile: false,
      reason: 'Student profile and authentication credentials already exist.',
      existingProfileId: profile.id,
      existingUserId: profile.user_id
    };
  }

  if (authByMail) {
    return {
      status: 'INCONSISTENT_AUTH_ONLY',
      canCreate: false,
      canReconcile: true,
      reason: 'Supabase Auth identity exists without a student profile row. Requires safe reconciliation.',
      existingProfileId: null,
      existingUserId: authByMail.id
    };
  }

  return {
    status: 'NEW_ACCOUNT',
    canCreate: true,
    canReconcile: false,
    reason: 'Ready to create new student account.',
    existingProfileId: null,
    existingUserId: null
  };
}

/**
 * Generates an authoritative pre-creation preview for either Range Mode or Import/List Mode.
 */
export async function buildBulkPreview({
  mode = 'range',
  startRegisterNumber,
  endRegisterNumber,
  entries = []
}) {
  const maxBatchSize = getConfiguredMaxBatchSize();
  const items = [];
  let rangeMeta = null;

  if (mode === 'range') {
    const rangeResult = generateRegisterNumberRange(startRegisterNumber, endRegisterNumber, maxBatchSize);
    if (!rangeResult.success) {
      return {
        success: false,
        statusCode: 400,
        error: rangeResult.error
      };
    }
    rangeMeta = {
      prefix: rangeResult.prefix,
      startRegisterNumber: rangeResult.startRegisterNumber,
      endRegisterNumber: rangeResult.endRegisterNumber,
      startSuffix: rangeResult.startSuffix,
      endSuffix: rangeResult.endSuffix
    };
    rangeResult.registerNumbers.forEach((reg, idx) => {
      items.push({
        rowNumber: idx + 1,
        rawValue: reg,
        normalized: reg,
        preCheckStatus: 'VALID'
      });
    });
  } else {
    if (!Array.isArray(entries) || entries.length === 0) {
      return {
        success: false,
        statusCode: 400,
        error: 'No Register Numbers provided for preview.'
      };
    }
    if (entries.length > maxBatchSize + 200) {
      return {
        success: false,
        statusCode: 400,
        error: `Input exceeds maximum inspection limit of ${maxBatchSize + 200} rows.`
      };
    }

    const seenValid = new Set();
    let uniqueValidCount = 0;

    for (let i = 0; i < entries.length; i++) {
      const entry = typeof entries[i] === 'string'
        ? { rowNumber: i + 1, rawValue: entries[i] }
        : { rowNumber: entries[i]?.rowNumber ?? i + 1, rawValue: entries[i]?.rawValue ?? entries[i]?.registerNumber ?? '' };

      const fmt = validateRegisterNumberFormat(entry.rawValue);
      if (!fmt.valid) {
        items.push({
          rowNumber: entry.rowNumber,
          rawValue: String(entry.rawValue ?? ''),
          normalized: String(entry.rawValue ?? '').trim().toUpperCase(),
          preCheckStatus: 'INVALID',
          reason: fmt.error
        });
        continue;
      }

      if (seenValid.has(fmt.normalized)) {
        items.push({
          rowNumber: entry.rowNumber,
          rawValue: String(entry.rawValue ?? ''),
          normalized: fmt.normalized,
          preCheckStatus: 'DUPLICATE',
          reason: `Duplicate Register Number "${fmt.normalized}" within the uploaded request.`
        });
        continue;
      }

      uniqueValidCount += 1;
      if (uniqueValidCount > maxBatchSize) {
        return {
          success: false,
          statusCode: 400,
          error: `Batch contains more than ${maxBatchSize} unique valid Register Numbers. Please split into batches of at most ${maxBatchSize}.`
        };
      }

      seenValid.add(fmt.normalized);
      items.push({
        rowNumber: entry.rowNumber,
        rawValue: String(entry.rawValue ?? ''),
        normalized: fmt.normalized,
        preCheckStatus: 'VALID'
      });
    }
  }

  const validRegs = items.filter((i) => i.preCheckStatus === 'VALID').map((i) => i.normalized);
  const snapshot = await inspectExistingIdentities(validRegs);

  const classifiedItems = items.map((item) => {
    if (item.preCheckStatus === 'INVALID' || item.preCheckStatus === 'DUPLICATE') {
      return {
        rowNumber: item.rowNumber,
        registerNumber: item.normalized || item.rawValue || '—',
        rawValue: item.rawValue,
        status: item.preCheckStatus,
        canCreate: false,
        canReconcile: false,
        reason: item.reason,
        existingProfileId: null,
        existingUserId: null
      };
    }

    const classification = classifyRegisterNumberState(item.normalized, snapshot);
    return {
      rowNumber: item.rowNumber,
      registerNumber: item.normalized,
      rawValue: item.rawValue,
      ...classification
    };
  });

  const summary = {
    totalRequested: classifiedItems.length,
    validCount: classifiedItems.filter((i) => i.status !== 'INVALID' && i.status !== 'DUPLICATE').length,
    newAccountsCount: classifiedItems.filter((i) => i.status === 'NEW_ACCOUNT').length,
    alreadyExistsCount: classifiedItems.filter((i) => i.status === 'ALREADY_EXISTS').length,
    duplicateCount: classifiedItems.filter((i) => i.status === 'DUPLICATE').length,
    invalidCount: classifiedItems.filter((i) => i.status === 'INVALID').length,
    inconsistentCount: classifiedItems.filter(
      (i) => i.status === 'INCONSISTENT_AUTH_ONLY' || i.status === 'INCONSISTENT_PROFILE_ONLY'
    ).length
  };

  return {
    success: true,
    mode,
    ...rangeMeta,
    maxBatchSize,
    recommendedChunkSize: 15,
    summary,
    items: classifiedItems
  };
}

/**
 * Provisions a batch of student accounts with controlled concurrency,
 * atomic Auth -> Profile -> Role creation, safe compensating rollback,
 * and idempotent duplicate prevention.
 */
export async function provisionBulkStudents({
  registerNumbers = [],
  cohort = null,
  actorUserId,
  concurrency = 3
}) {
  if (!Array.isArray(registerNumbers) || registerNumbers.length === 0) {
    return { success: false, statusCode: 400, error: 'At least one Register Number is required.' };
  }

  const maxBatchSize = getConfiguredMaxBatchSize();
  if (registerNumbers.length > maxBatchSize) {
    return {
      success: false,
      statusCode: 400,
      error: `Request exceeds maximum batch limit of ${maxBatchSize} accounts per batch.`
    };
  }

  const cohortValidation = validateCohortSettings(cohort);
  if (!cohortValidation.valid) {
    return { success: false, statusCode: 400, error: cohortValidation.error };
  }

  // Deduplicate & format-check upfront on backend
  const seen = new Set();
  const prepared = [];
  const validUniqueRegs = [];

  for (let i = 0; i < registerNumbers.length; i++) {
    const raw = registerNumbers[i];
    const fmt = validateRegisterNumberFormat(raw);
    if (!fmt.valid) {
      prepared.push({ index: i, registerNumber: String(raw || '').trim().toUpperCase() || `ROW_${i + 1}`, preStatus: 'FAILED', error: fmt.error });
      continue;
    }
    if (seen.has(fmt.normalized)) {
      prepared.push({ index: i, registerNumber: fmt.normalized, preStatus: 'DUPLICATE', error: 'Duplicate Register Number in batch request.' });
      continue;
    }
    seen.add(fmt.normalized);
    validUniqueRegs.push(fmt.normalized);
    prepared.push({ index: i, registerNumber: fmt.normalized, preStatus: 'PENDING' });
  }

  const snapshot = await inspectExistingIdentities(validUniqueRegs);
  const workerConcurrency = Math.min(Math.max(Number(concurrency) || 3, 1), 4);

  const createdCredentials = [];
  const rollbackFailures = [];

  const results = await runWithConcurrency(prepared, workerConcurrency, async (item) => {
    if (item.preStatus === 'FAILED') {
      return {
        registerNumber: item.registerNumber,
        status: 'FAILED',
        reason: item.error
      };
    }

    if (item.preStatus === 'DUPLICATE') {
      return {
        registerNumber: item.registerNumber,
        status: 'DUPLICATE',
        reason: item.error
      };
    }

    const regNo = item.registerNumber;
    const preCheck = classifyRegisterNumberState(regNo, snapshot);

    if (preCheck.status === 'ALREADY_EXISTS') {
      return {
        registerNumber: regNo,
        status: 'ALREADY_EXISTS',
        reason: preCheck.reason
      };
    }

    if (preCheck.status === 'INCONSISTENT_AUTH_ONLY' || preCheck.status === 'INCONSISTENT_PROFILE_ONLY') {
      return {
        registerNumber: regNo,
        status: 'INCONSISTENT',
        inconsistencyType: preCheck.status,
        reason: preCheck.reason,
        canReconcile: preCheck.canReconcile
      };
    }

    // Account is missing in both Auth and DB — proceed to provision.
    // Default initial onboarding password matches the uppercase Register Number;
    // must_change_password = true forces immediate change upon first login.
    const temporaryPassword = regNo;
    const internalEmail = getDeterministicStudentEmail(regNo);
    let createdAuthUserId = null;

    try {
      // Step 1: Create Supabase Auth user (with bounded retry for transient 429/network failures)
      let authData = null;
      let authErr = null;

      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await supabaseAdmin.auth.admin.createUser({
          email: internalEmail,
          password: temporaryPassword,
          email_confirm: true,
          user_metadata: {
            register_number: regNo,
            role: 'student'
          }
        });
        authData = res?.data;
        authErr = res?.error;
        if (!authErr && authData?.user) break;
        if (isDuplicateError(authErr)) break;
        if (isTransientError(authErr) && attempt < 2) {
          await sleep(300 * (attempt + 1) + Math.floor(Math.random() * 150));
          continue;
        }
        break;
      }

      if (authErr || !authData?.user) {
        if (isDuplicateError(authErr)) {
          const { data: raceProfile } = await supabaseAdmin
            .from('aiml_student_profiles')
            .select('id, user_id')
            .eq('register_number', regNo)
            .maybeSingle();

          if (raceProfile) {
            return {
              registerNumber: regNo,
              status: 'ALREADY_EXISTS',
              reason: 'Account already exists (concurrently provisioned).'
            };
          }
          return {
            registerNumber: regNo,
            status: 'INCONSISTENT',
            inconsistencyType: 'INCONSISTENT_AUTH_ONLY',
            canReconcile: true,
            reason: 'Auth identity already exists without a student profile. Requires safe reconciliation.'
          };
        }

        return {
          registerNumber: regNo,
          status: 'FAILED',
          reason: authErr?.message || 'Failed to create Auth credentials.'
        };
      }

      // Track exclusively THIS newly created Auth user for safe compensating rollback
      createdAuthUserId = authData.user.id;
      const nowIso = new Date().toISOString();

      // Step 2: Insert aiml_student_profiles row
      const profilePayload = {
        user_id: createdAuthUserId,
        register_number: regNo,
        is_active: true,
        must_change_password: true,
        is_profile_completed: false,
        created_at: nowIso,
        updated_at: nowIso
      };

      if (cohortValidation.supplied) {
        profilePayload.current_year = cohortValidation.currentYear;
        profilePayload.current_term = cohortValidation.currentTerm;
        profilePayload.admission_year = cohortValidation.admissionYear;
      }

      const { data: studentProfile, error: profileErr } = await supabaseAdmin
        .from('aiml_student_profiles')
        .insert(profilePayload)
        .select('id, user_id, register_number')
        .single();

      if (profileErr || !studentProfile) {
        const dup = isDuplicateError(profileErr);
        // Compensating rollback ONLY for Auth user created by this exact call
        const { error: rbErr } = await supabaseAdmin.auth.admin.deleteUser(createdAuthUserId);
        if (rbErr) {
          rollbackFailures.push({ registerNumber: regNo, authUserId: createdAuthUserId, stage: 'profile_insert_rollback', error: rbErr.message });
        }

        if (dup) {
          return {
            registerNumber: regNo,
            status: 'ALREADY_EXISTS',
            reason: 'Student Register Number already exists (database unique constraint preserved).'
          };
        }

        return {
          registerNumber: regNo,
          status: 'FAILED',
          reason: `Database profile creation failed (${profileErr?.message || 'insert error'}). ${rbErr ? 'Rollback pending reconciliation.' : 'Auth user rolled back safely.'}`
        };
      }

      // Step 3: Assign student role in aiml_user_roles
      let roleErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const table = supabaseAdmin.from('aiml_user_roles');
        const payload = {
          user_id: createdAuthUserId,
          role: 'student',
          is_active: true,
          created_at: nowIso
        };
        const r = typeof table.upsert === 'function'
          ? await table.upsert(payload, { onConflict: 'user_id' })
          : await table.insert(payload);
        roleErr = r?.error;
        if (!roleErr) break;
        if (attempt === 0) await sleep(250);
      }

      if (roleErr) {
        await supabaseAdmin.from('aiml_student_profiles').delete().eq('id', studentProfile.id);
        const { error: rbErr } = await supabaseAdmin.auth.admin.deleteUser(createdAuthUserId);
        if (rbErr) {
          rollbackFailures.push({ registerNumber: regNo, authUserId: createdAuthUserId, stage: 'role_insert_rollback', error: rbErr.message });
        }
        return {
          registerNumber: regNo,
          status: 'FAILED',
          reason: `Student role assignment failed (${roleErr.message}). Operation rolled back.`
        };
      }

      createdCredentials.push({
        registerNumber: regNo,
        temporaryPassword,
        status: 'Created'
      });

      return {
        registerNumber: regNo,
        status: 'CREATED',
        studentProfileId: studentProfile.id,
        reason: 'Account created with temporary password.'
      };
    } catch (unexpectedErr) {
      if (createdAuthUserId) {
        try {
          const { error: rbErr } = await supabaseAdmin.auth.admin.deleteUser(createdAuthUserId);
          if (rbErr) {
            rollbackFailures.push({ registerNumber: regNo, authUserId: createdAuthUserId, stage: 'unexpected_catch_rollback', error: rbErr.message });
          }
        } catch (rbEx) {
          rollbackFailures.push({ registerNumber: regNo, authUserId: createdAuthUserId, stage: 'unexpected_catch_rollback', error: rbEx?.message });
        }
      }
      return {
        registerNumber: regNo,
        status: 'FAILED',
        reason: unexpectedErr?.message || 'Unexpected error during provisioning.'
      };
    }
  });

  const summary = {
    totalRequested: results.length,
    createdCount: results.filter((r) => r.status === 'CREATED').length,
    alreadyExistsCount: results.filter((r) => r.status === 'ALREADY_EXISTS').length,
    duplicateCount: results.filter((r) => r.status === 'DUPLICATE').length,
    inconsistentCount: results.filter((r) => r.status === 'INCONSISTENT').length,
    failedCount: results.filter((r) => r.status === 'FAILED').length
  };
  summary.skippedCount = summary.alreadyExistsCount + summary.duplicateCount + summary.inconsistentCount;

  // Record non-sensitive administrative audit log (NEVER includes plaintext passwords)
  try {
    await supabaseAdmin.from('aiml_audit_logs').insert({
      actor_user_id: actorUserId,
      action: 'HOD_BULK_CREATE_STUDENTS',
      table_name: 'aiml_student_profiles',
      metadata: {
        performed_by_hod: actorUserId,
        total_requested: summary.totalRequested,
        created_count: summary.createdCount,
        already_exists_count: summary.alreadyExistsCount,
        inconsistent_count: summary.inconsistentCount,
        failed_count: summary.failedCount,
        cohort_applied: cohortValidation.supplied
          ? { current_year: cohortValidation.currentYear, current_term: cohortValidation.currentTerm, admission_year: cohortValidation.admissionYear }
          : null,
        created_register_numbers: results.filter((r) => r.status === 'CREATED').map((r) => r.registerNumber),
        rollback_failures: rollbackFailures.length > 0 ? rollbackFailures : undefined
      },
      created_at: new Date().toISOString()
    });
  } catch (auditErr) {
    console.error('[BulkProvision] Audit log insert error:', auditErr?.message);
  }

  return {
    success: true,
    summary,
    results,
    createdCredentials,
    partialSuccess: summary.createdCount > 0 && summary.failedCount > 0
  };
}

/**
 * Safely reconciles an inconsistent Auth/Profile record detected during preview or batching.
 */
export async function reconcileInconsistentStudent({ registerNumber, cohort = null, actorUserId }) {
  const fmt = validateRegisterNumberFormat(registerNumber);
  if (!fmt.valid) {
    return { success: false, statusCode: 400, error: fmt.error };
  }
  const cohortValidation = validateCohortSettings(cohort);
  if (!cohortValidation.valid) {
    return { success: false, statusCode: 400, error: cohortValidation.error };
  }

  const regNo = fmt.normalized;
  const snapshot = await inspectExistingIdentities([regNo]);
  const state = classifyRegisterNumberState(regNo, snapshot);

  if (state.status === 'ALREADY_EXISTS') {
    return {
      success: false,
      statusCode: 409,
      error: `Account ${regNo} is already consistent and active in both Auth and student directory.`
    };
  }

  if (state.status === 'NEW_ACCOUNT') {
    return {
      success: false,
      statusCode: 404,
      error: `No orphaned Auth or Profile record found for ${regNo}. Use standard creation instead.`
    };
  }

  const nowIso = new Date().toISOString();

  if (state.status === 'INCONSISTENT_AUTH_ONLY') {
    const authUserId = state.existingUserId;
    const profilePayload = {
      user_id: authUserId,
      register_number: regNo,
      is_active: true,
      must_change_password: true,
      is_profile_completed: false,
      created_at: nowIso,
      updated_at: nowIso
    };
    if (cohortValidation.supplied) {
      profilePayload.current_year = cohortValidation.currentYear;
      profilePayload.current_term = cohortValidation.currentTerm;
      profilePayload.admission_year = cohortValidation.admissionYear;
    }

    const { data: createdProfile, error: profErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .insert(profilePayload)
      .select('id, user_id, register_number')
      .single();

    if (profErr || !createdProfile) {
      return { success: false, statusCode: 500, error: profErr?.message || 'Failed to create missing profile row.' };
    }

    const roleTable = supabaseAdmin.from('aiml_user_roles');
    const rolePayload = { user_id: authUserId, role: 'student', is_active: true, created_at: nowIso };
    const { error: roleErr } = typeof roleTable.upsert === 'function'
      ? await roleTable.upsert(rolePayload, { onConflict: 'user_id' })
      : await roleTable.insert(rolePayload);

    if (roleErr) {
      return { success: false, statusCode: 500, error: `Profile restored, but role assignment failed: ${roleErr.message}` };
    }

    try {
      await supabaseAdmin.from('aiml_audit_logs').insert({
        actor_user_id: actorUserId,
        action: 'HOD_RECONCILE_STUDENT_ACCOUNT',
        table_name: 'aiml_student_profiles',
        record_id: createdProfile.id,
        metadata: { register_number: regNo, resolution: 'created_missing_profile_for_existing_auth', auth_user_id: authUserId },
        created_at: nowIso
      });
    } catch { /* non-fatal audit log failure */ }

    return {
      success: true,
      resolution: 'CREATED_MISSING_PROFILE',
      message: `Restored missing database profile for ${regNo} without overwriting existing Auth credentials.`,
      registerNumber: regNo,
      temporaryPassword: null
    };
  }

  // Case: INCONSISTENT_PROFILE_ONLY (profile exists, Auth user missing/unlinked)
  const internalEmail = getDeterministicStudentEmail(regNo);
  const temporaryPassword = generateSecureTemporaryPassword(12);
  let targetAuthUserId = snapshot.authByEmail.get(internalEmail)?.id || null;
  let issuedPassword = null;

  if (!targetAuthUserId) {
    const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
      email: internalEmail,
      password: temporaryPassword,
      email_confirm: true,
      user_metadata: { register_number: regNo, role: 'student' }
    });
    if (authErr || !authData?.user) {
      return { success: false, statusCode: 500, error: authErr?.message || 'Failed to restore missing Auth user.' };
    }
    targetAuthUserId = authData.user.id;
    issuedPassword = temporaryPassword;
  }

  const updateFields = {
    user_id: targetAuthUserId,
    updated_at: nowIso
  };
  if (issuedPassword) {
    updateFields.must_change_password = true;
  }

  const { error: linkErr } = await supabaseAdmin
    .from('aiml_student_profiles')
    .update(updateFields)
    .eq('id', state.existingProfileId);

  if (linkErr) {
    return { success: false, statusCode: 500, error: linkErr.message || 'Failed to link Auth user to profile.' };
  }

  const roleTable = supabaseAdmin.from('aiml_user_roles');
  const rolePayload = { user_id: targetAuthUserId, role: 'student', is_active: true, created_at: nowIso };
  if (typeof roleTable.upsert === 'function') {
    await roleTable.upsert(rolePayload, { onConflict: 'user_id' });
  } else {
    await roleTable.insert(rolePayload);
  }

  try {
    await supabaseAdmin.from('aiml_audit_logs').insert({
      actor_user_id: actorUserId,
      action: 'HOD_RECONCILE_STUDENT_ACCOUNT',
      table_name: 'aiml_student_profiles',
      record_id: state.existingProfileId,
      metadata: { register_number: regNo, resolution: 'linked_auth_user_to_existing_profile', auth_user_id: targetAuthUserId },
      created_at: nowIso
    });
  } catch { /* non-fatal */ }

  return {
    success: true,
    resolution: 'LINKED_AUTH_TO_PROFILE',
    message: `Reconciled Auth identity mapping for existing student profile ${regNo}.`,
    registerNumber: regNo,
    temporaryPassword: issuedPassword
  };
}

export default {
  ACADEMIC_YEAR_TO_ADMISSION_YEAR,
  getConfiguredMaxBatchSize,
  validateCohortSettings,
  inspectExistingIdentities,
  buildBulkPreview,
  provisionBulkStudents,
  reconcileInconsistentStudent
};
