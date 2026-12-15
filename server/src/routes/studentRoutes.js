import { Router } from 'express';
import crypto from 'crypto';
import multer from 'multer';
import { supabaseAdmin, isSupabaseAdminReady, createAuthClient } from '../config/supabaseAdmin.js';
import { getDeterministicStudentEmail } from '../middleware/authMiddleware.js';
import { uploadRateLimiter, passwordResetLimiter } from '../middleware/rateLimiter.js';

const router = Router();

const MAX_PHOTO_SIZE_BYTES = 102400; // Strict 100 KB (102,400 bytes)
const ALLOWED_PHOTO_MIMES = new Set(['image/jpeg', 'image/png']);
const ALLOWED_PHOTO_EXTENSIONS = ['.jpg', '.jpeg', '.png'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_SIZE_BYTES },
  fileFilter: (req, file, cb) => {
    const extValid = ALLOWED_PHOTO_EXTENSIONS.some((ext) =>
      String(file.originalname || '').toLowerCase().trim().endsWith(ext)
    );
    if (!ALLOWED_PHOTO_MIMES.has(file.mimetype) || (file.originalname && !extValid)) {
      req.fileValidationError = 'Invalid file format. Only authentic JPG, JPEG, and PNG images are permitted.';
      return cb(null, false);
    }
    return cb(null, true);
  }
});

function handlePhotoMulterUpload(req, res, next) {
  upload.single('photo')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          error: 'Image size must be 100 KB or less. Please select a smaller image.'
        });
      }
      return res.status(400).json({
        success: false,
        error: 'Invalid photo upload payload.'
      });
    }
    return next();
  });
}

// Standard UUID format validator (v1-v5)
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * Validates that an input string is a valid UUID format.
 *
 * @param {string} id - The string to test.
 * @returns {boolean} True if id matches UUID syntax.
 */
export function isValidUUID(id) {
  return typeof id === 'string' && UUID_REGEX.test(id.trim());
}

/**
 * Synchronizes active matching update campaigns when semester CGPA records are inserted or updated.
 * 1. Matches exact student profile id
 * 2. Matches target semester number
 * 3. Matches student's current academic year and term
 * 4. Only marks matching active campaign assignments as 'submitted'
 * 5. Sets submitted_at timestamp
 */
export async function syncMatchingCampaigns(studentProfileId, semesterNumbers, currentYear, currentTerm) {
  if (!studentProfileId || !Array.isArray(semesterNumbers) || semesterNumbers.length === 0) return;

  try {
    const { data: activeCampaigns, error: campErr } = await supabaseAdmin
      .from('aiml_update_campaigns')
      .select('id, target_semester, target_year, target_term, is_active')
      .eq('is_active', true)
      .in('target_semester', semesterNumbers);

    if (campErr || !activeCampaigns || activeCampaigns.length === 0) return;

    const matchingCampaignIds = activeCampaigns
      .filter((c) => {
        const matchesYear = !c.target_year || c.target_year === currentYear;
        const matchesTerm = !c.target_term || c.target_term === currentTerm;
        return matchesYear && matchesTerm;
      })
      .map((c) => c.id);

    if (matchingCampaignIds.length === 0) return;

    await supabaseAdmin
      .from('aiml_campaign_students')
      .update({
        status: 'submitted',
        submitted_at: new Date().toISOString()
      })
      .eq('student_profile_id', studentProfileId)
      .in('campaign_id', matchingCampaignIds)
      .eq('status', 'pending');
  } catch (err) {
    // Non-fatal
  }
}

/**
 * Authentication Middleware:
 * Validates the caller's Supabase JWT from the Authorization header.
 * Attaches req.user (authenticated Supabase user object) and req.token.
 */
export async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Missing or invalid Authorization header.'
      });
    }

    const token = authHeader.split(' ')[1];
    if (!token || token.trim().length === 0) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Missing or invalid authentication token.'
      });
    }

    if (!isSupabaseAdminReady()) {
      return res.status(500).json({
        success: false,
        error: 'Server configuration error: Supabase Admin client not initialized.'
      });
    }

    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !user) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Invalid or expired authentication session.'
      });
    }

    req.user = user;
    req.token = token;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * First-Login Password Gate Middleware:
 * Verifies that the authenticated student has already updated their temporary password.
 * Blocks access to dashboard and academic submissions while must_change_password = true.
 */
export async function requirePasswordChanged(req, res, next) {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Authentication required.'
      });
    }

    const { data: profile, error } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, user_id, register_number, full_name, current_year, current_term, qualification_type, is_active, must_change_password, is_profile_completed')
      .eq('user_id', req.user.id)
      .single();

    if (error || !profile) {
      return res.status(404).json({
        success: false,
        error: 'Student profile not found.'
      });
    }

    if (!profile.is_active) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Inactive student account.'
      });
    }

    // Reject access whenever must_change_password is anything other than false (blocks true, null, undefined)
    if (profile.must_change_password !== false) {
      return res.status(403).json({
        success: false,
        error: 'Initial password change required before accessing this resource.',
        code: 'MUST_CHANGE_PASSWORD'
      });
    }

    req.studentProfile = profile;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Profile Completion Gate Middleware:
 * Verifies that the student has completed onboarding profile setup.
 * Blocks access to main dashboard and academic features while is_profile_completed = false.
 */
export async function requireProfileCompleted(req, res, next) {
  try {
    const profile = req.studentProfile;
    if (!profile) {
      return res.status(500).json({
        success: false,
        error: 'Internal error: Student profile context missing.'
      });
    }

    if (!profile.is_profile_completed) {
      return res.status(403).json({
        success: false,
        error: 'Profile completion required before accessing dashboard resources.',
        code: 'PROFILE_COMPLETION_REQUIRED'
      });
    }

    next();
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/student/change-initial-password
 *
 * Dedicated authenticated endpoint for initial student password change:
 * 1. Requires valid Supabase JWT.
 * 2. Uses strictly the verified req.user.id (ignores any arbitrary user ID inputs).
 * 3. Verifies that the authenticated user has an active student profile.
 * 4. Updates password via supabaseAdmin.auth.admin.updateUserById(req.user.id, { password: newPassword }).
 * 5. Password validation: rejects empty or whitespace-only, preserves spaces, validates min length >= 6.
 * 6. Only after successful Auth update, sets must_change_password = false in the database.
 * 7. Scopes database update strictly to user_id = req.user.id and is_active = true.
 * 8. Never exposes service-role credentials or logs plaintext passwords.
 * 9. Handles partial failure safely if Auth update succeeds but database flag update fails.
 */
router.post('/change-initial-password', requireAuth, passwordResetLimiter, async (req, res, next) => {
  try {
    const { newPassword } = req.body;

    // Reject empty or whitespace-only passwords
    if (!newPassword || typeof newPassword !== 'string' || newPassword.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'New password is required.'
      });
    }

    // Validate minimum length without trimming (preserve actual password whitespace)
    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'New password must be at least 6 characters long.'
      });
    }

    // Verify caller has an active student profile using verified req.user.id
    const { data: profile, error: profileErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, user_id, register_number, is_active, must_change_password, is_profile_completed')
      .eq('user_id', req.user.id)
      .single();

    if (profileErr || !profile) {
      return res.status(404).json({
        success: false,
        error: 'Student profile not found.'
      });
    }

    if (!profile.is_active) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Inactive student account.'
      });
    }

    if (newPassword.trim().toUpperCase() === String(profile.register_number || '').trim().toUpperCase()) {
      return res.status(400).json({
        success: false,
        error: 'For your security, your new password cannot be the same as your Register Number.'
      });
    }

    // Step 4: Update password using standard Admin Auth API for verified req.user.id
    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.updateUserById(
      req.user.id,
      { password: newPassword }
    );

    if (authError || !authData?.user) {
      console.error('[StudentAuth] Supabase Admin Auth password update rejected for user:', req.user.id, authError?.message);
      return res.status(400).json({
        success: false,
        error: authError?.message || 'Failed to update password. Please ensure password meets security criteria.'
      });
    }

    // Step 5: Update must_change_password = false in database
    // Strictly scoped to authenticated caller's own profile and active status
    const { data: updatedProfile, error: dbError } = await supabaseAdmin
      .from('aiml_student_profiles')
      .update({
        must_change_password: false,
        updated_at: new Date().toISOString()
      })
      .eq('user_id', req.user.id)
      .eq('is_active', true)
      .select('id, user_id, register_number, must_change_password, is_profile_completed')
      .single();

    if (dbError || !updatedProfile) {
      // Partial failure: Auth password update succeeded, but database flag update failed
      console.error(
        '[StudentAuth] CRITICAL: Supabase Auth password updated but database flag sync failed for user:',
        req.user.id,
        dbError?.message
      );
      return res.status(500).json({
        success: false,
        error: 'Password updated successfully in authentication service, but failed to update security status. Please retry or contact support.',
        code: 'AUTH_UPDATED_FLAG_SYNC_FAILED'
      });
    }

    // Step 6: Immediately establish a brand new authenticated session with the new credentials.
    // Changing the password via Admin Auth revokes previously issued tokens in Supabase GoTrue.
    let newAccessToken = null;
    let newRefreshToken = null;
    let newExpiresAt = null;
    let newExpiresIn = null;

    try {
      const internalEmail = getDeterministicStudentEmail(profile.register_number);
      const authClient = createAuthClient() || supabaseAdmin;
      if (authClient?.auth?.signInWithPassword) {
        const { data: newAuthData, error: newAuthError } = await authClient.auth.signInWithPassword({
          email: internalEmail,
          password: newPassword
        });

        if (!newAuthError && newAuthData?.session) {
          newAccessToken = newAuthData.session.access_token;
          newRefreshToken = newAuthData.session.refresh_token;
          newExpiresAt = newAuthData.session.expires_at;
          newExpiresIn = newAuthData.session.expires_in;
        }
      }
    } catch (sessionErr) {
      console.warn('[StudentAuth] Notice: Could not create immediate replacement session:', sessionErr.message);
    }

    // Return sanitized status and newly active tokens
    return res.json({
      success: true,
      message: 'Initial password successfully changed. You may now complete your profile.',
      token: newAccessToken || req.token,
      refreshToken: newRefreshToken || null,
      expiresAt: newExpiresAt,
      expiresIn: newExpiresIn,
      data: {
        mustChangePassword: false,
        isProfileCompleted: updatedProfile.is_profile_completed
      }
    });
  } catch (err) {
    console.error('[StudentAuth] Unexpected error during password update:', err.message);
    next(err);
  }
});

/**
 * POST /api/student/complete-profile
 *
 * Backend-mediated profile completion flow:
 * 1. Student sends profile completion request with authenticated session.
 * 2. Backend validates studentProfileId format as a UUID before database queries.
 * 3. Backend verifies profile ownership using authenticated req.user.id.
 * 4. Backend rejects inactive profiles.
 * 5. Backend consistently rejects already-completed profiles.
 * 6. Backend blocks profile completion while must_change_password = true.
 * 7. Backend validates photo path ownership (${req.user.id}/) and prevents path traversal.
 * 8. Backend validates mandatory onboarding fields and saves them directly with ownership & active conditions.
 * 9. Backend verifies that the update affected exactly one row before calling the completion RPC.
 * 10. Backend executes the secure aiml_complete_student_profile() RPC with service_role.
 * 11. Returns only sanitized necessary profile information.
 */
router.post('/complete-profile', requireAuth, async (req, res, next) => {
  try {
    const { studentProfileId } = req.body;
    const authUserId = req.user.id;

    // 1. Validate studentProfileId format as UUID before database queries
    if (!studentProfileId || !isValidUUID(studentProfileId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid studentProfileId: Must be a valid UUID format.'
      });
    }

    // 2. Fetch existing profile
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('*')
      .eq('id', studentProfileId)
      .single();

    if (profileError || !profile) {
      return res.status(404).json({
        success: false,
        error: 'Student profile not found.'
      });
    }

    // 3. Verify profile ownership using authenticated user id
    if (profile.user_id !== authUserId) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: You do not own this student profile.'
      });
    }

    // 4. Reject inactive profiles
    if (!profile.is_active) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Inactive student profiles cannot be completed.'
      });
    }

    // 5. Handle already-completed profiles consistently
    if (profile.is_profile_completed) {
      return res.status(400).json({
        success: false,
        error: 'Student profile is already completed.'
      });
    }

    // 6. Block profile completion if initial password has not been changed (must be explicitly false)
    if (profile.must_change_password !== false) {
      return res.status(403).json({
        success: false,
        error: 'Please change your initial password before completing your student profile.',
        code: 'MUST_CHANGE_PASSWORD'
      });
    }

    // 7. Profile Photo Ownership & Path Traversal Protection
    const rawPhotoPath = req.body.profilePhotoPath ?? req.body.profile_photo_path ?? profile.profile_photo_path;
    let profilePhotoPath = null;
    if (rawPhotoPath !== null && rawPhotoPath !== undefined && String(rawPhotoPath).trim().length > 0) {
      const pathStr = String(rawPhotoPath).trim();
      const expectedPrefix = `${authUserId}/`;

      // Check path traversal & prefix
      if (
        !pathStr.startsWith(expectedPrefix) ||
        pathStr.includes('..') ||
        pathStr.includes('\\') ||
        pathStr.includes('//')
      ) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Profile photo path must reside directly inside your own user storage directory without path traversal.'
        });
      }
      profilePhotoPath = pathStr;
    }

    // 8. Mandatory onboarding fields validation
    const fullName = (req.body.fullName ?? req.body.full_name ?? req.body.name ?? profile.full_name ?? '').toString().trim();
    const email = (req.body.email ?? profile.email ?? '').toString().trim();
    const phoneNumber = (req.body.phoneNumber ?? req.body.phone_number ?? req.body.phone ?? profile.phone_number ?? '').toString().trim();
    const location = (req.body.location ?? profile.location ?? '').toString().trim();

    let rawYear = req.body.currentYear ?? req.body.current_year ?? req.body.year ?? profile.current_year;
    let currentYear = typeof rawYear === 'number' ? rawYear : parseInt(String(rawYear || '').replace(/\D/g, ''), 10);

    let rawTerm = req.body.currentTerm ?? req.body.current_term ?? req.body.term ?? profile.current_term;
    let currentTerm;
    if (typeof rawTerm === 'number') {
      currentTerm = rawTerm;
    } else {
      const termStr = String(rawTerm || '').trim();
      if (termStr.includes('-')) {
        currentTerm = parseInt(termStr.split('-')[1], 10);
      } else {
        currentTerm = parseInt(termStr.replace(/\D/g, ''), 10);
      }
    }

    const qualificationType = (req.body.qualificationType ?? req.body.qualification_type ?? req.body.interType ?? profile.qualification_type ?? '')
      .toString()
      .toLowerCase()
      .trim();

    const sscPercentage = parseFloat(req.body.sscPercentage ?? req.body.ssc_percentage ?? profile.ssc_percentage);
    const intermediatePercentage = parseFloat(req.body.intermediatePercentage ?? req.body.intermediate_percentage ?? req.body.interPercentage ?? profile.intermediate_percentage);

    const admissionYear = req.body.admissionYear ?? req.body.admission_year ?? profile.admission_year;

    if (!fullName || fullName.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Full Name is required before completing profile.'
      });
    }

    if (!email || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({
        success: false,
        error: 'A valid email address is required before completing profile.'
      });
    }

    if (!phoneNumber || phoneNumber.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Phone Number is required before completing profile.'
      });
    }

    if (!location || location.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Residential Location is required before completing profile.'
      });
    }

    if (location.toLowerCase() === 'other') {
      return res.status(400).json({
        success: false,
        error: 'Please enter your actual village, town, or city name instead of "Other".'
      });
    }

    // Backlog information validation (mandatory on profile completion)
    const rawHasBacklogs = req.body.hasBacklogs ?? req.body.has_backlogs;
    if (rawHasBacklogs === undefined || rawHasBacklogs === null) {
      return res.status(400).json({
        success: false,
        error: 'Backlog status (Do you have any backlogs? Yes/No) is required.'
      });
    }

    const hasBacklogs = Boolean(rawHasBacklogs === true || rawHasBacklogs === 'true' || rawHasBacklogs === 'yes');
    let backlogCount = 0;

    if (hasBacklogs) {
      const rawCount = req.body.backlogCount ?? req.body.backlog_count;
      const countNum = parseInt(rawCount, 10);
      if (rawCount === undefined || rawCount === null || isNaN(countNum) || countNum < 1 || String(rawCount).includes('.')) {
        return res.status(400).json({
          success: false,
          error: 'Number of backlogs must be a positive whole number (at least 1).'
        });
      }
      backlogCount = countNum;
    } else {
      backlogCount = 0;
    }

    if (isNaN(currentYear) || currentYear < 2 || currentYear > 4) {
      return res.status(400).json({
        success: false,
        error: 'Valid Academic Year (2, 3, or 4) is required.'
      });
    }

    if (isNaN(currentTerm) || currentTerm < 1 || currentTerm > 2) {
      return res.status(400).json({
        success: false,
        error: 'Valid Academic Term (1 or 2) is required.'
      });
    }

    if (!qualificationType || !['intermediate', 'diploma'].includes(qualificationType)) {
      return res.status(400).json({
        success: false,
        error: 'Valid Qualification Type (intermediate or diploma) is required.'
      });
    }

    if (isNaN(sscPercentage) || sscPercentage < 0 || sscPercentage > 100) {
      return res.status(400).json({
        success: false,
        error: 'SSC Percentage must be between 0.00 and 100.00.'
      });
    }

    if (isNaN(intermediatePercentage) || intermediatePercentage < 0 || intermediatePercentage > 100) {
      return res.status(400).json({
        success: false,
        error: 'Intermediate/Diploma Percentage must be between 0.00 and 100.00.'
      });
    }

    // 9. Strengthened Profile Update: Enforce ownership, active status, and incomplete conditions in the UPDATE query
    const updatePayload = {
      full_name: fullName,
      email: email,
      phone_number: phoneNumber,
      location: location,
      current_year: currentYear,
      current_term: currentTerm,
      qualification_type: qualificationType,
      ssc_percentage: sscPercentage,
      intermediate_percentage: intermediatePercentage,
      has_backlogs: hasBacklogs,
      backlog_count: backlogCount,
      profile_photo_path: profilePhotoPath,
      updated_at: new Date().toISOString()
    };

    if (admissionYear !== undefined && admissionYear !== null) {
      updatePayload.admission_year = parseInt(admissionYear, 10);
    }

    const { data: updatedRows, error: saveError } = await supabaseAdmin
      .from('aiml_student_profiles')
      .update(updatePayload)
      .eq('id', studentProfileId)
      .eq('user_id', authUserId)
      .eq('is_active', true)
      .eq('is_profile_completed', false)
      .select('id');

    if (saveError) {
      console.error('[StudentService] Failed to save onboarding details for profile:', studentProfileId, saveError.message);
      return res.status(500).json({
        success: false,
        error: 'Failed to save student profile information.'
      });
    }

    // Verify update affected exactly one row
    if (!updatedRows || updatedRows.length !== 1) {
      return res.status(409).json({
        success: false,
        error: 'Student profile could not be updated. Ensure the profile is active, owned by you, and not already completed.'
      });
    }

    // 10. Execute server-mediated completion using Supabase Admin RPC
    const { data: updatedProfile, error: rpcError } = await supabaseAdmin
      .rpc('aiml_complete_student_profile', {
        p_student_id: studentProfileId
      });

    if (rpcError) {
      console.error('[StudentService] aiml_complete_student_profile RPC failed for profile:', studentProfileId, rpcError.message);
      return res.status(500).json({
        success: false,
        error: rpcError.message || 'Failed to finalize profile completion. Please check provided details and try again.'
      });
    }

    // 10B. Process and persist semesterRecords if provided during onboarding
    let savedSemesterRecords = [];
    if (Array.isArray(req.body.semesterRecords)) {
      const effectiveYear = updatedProfile.current_year ?? profile.current_year;
      const effectiveTerm = updatedProfile.current_term ?? profile.current_term;
      const maxCompletedSem = ((effectiveYear - 1) * 2) + effectiveTerm - 1;
      const minApplicableSem = qualificationType === 'diploma' ? 3 : 1;

      const recordsToUpsert = [];
      for (const rec of req.body.semesterRecords) {
        const semNum = parseInt(rec.semesterNumber ?? rec.semNumber ?? (String(rec.term || '').replace(/\D/g, '')), 10);
        const rawCgpa = rec.cgpa ?? rec.cumulativeCgpa;
        const hasValue = rawCgpa !== null && rawCgpa !== undefined && rawCgpa !== '';
        if (!isNaN(semNum) && semNum < minApplicableSem && hasValue) {
          return res.status(400).json({
            success: false,
            error: `Semester ${semNum} is not applicable for Diploma / Polytechnic lateral-entry students. B.Tech CGPA records start from Semester 3 (2-1).`
          });
        }
        if (!isNaN(semNum) && semNum >= minApplicableSem && semNum <= maxCompletedSem) {
          if (hasValue) {
            const cgpaNum = parseFloat(rawCgpa);
            if (!isNaN(cgpaNum) && cgpaNum >= 0 && cgpaNum <= 10) {
              recordsToUpsert.push({
                student_profile_id: studentProfileId,
                semester_number: semNum,
                cumulative_cgpa: Math.round(cgpaNum * 100) / 100,
                updated_at: new Date().toISOString()
              });
            }
          }
        }
      }

      if (recordsToUpsert.length > 0) {
        const { error: upsertError } = await supabaseAdmin
          .from('aiml_semester_records')
          .upsert(recordsToUpsert, { onConflict: 'student_profile_id, semester_number' });

        if (upsertError) {
          console.error('[StudentService] Failed to upsert onboarding semester records:', upsertError.message);
        } else {
          const savedSemNums = recordsToUpsert.map((r) => r.semester_number);
          await syncMatchingCampaigns(studentProfileId, savedSemNums, effectiveYear, effectiveTerm);
        }
      }

      const { data: refreshedSemRecords } = await supabaseAdmin
        .from('aiml_semester_records')
        .select('id, semester_number, cumulative_cgpa, created_at, updated_at')
        .eq('student_profile_id', studentProfileId)
        .order('semester_number', { ascending: true });
      savedSemesterRecords = refreshedSemRecords || [];
    }

    // 11. Return only sanitized, necessary profile information
    const sanitizedData = {
      id: updatedProfile.id,
      userId: updatedProfile.user_id,
      registerNumber: updatedProfile.register_number,
      fullName: updatedProfile.full_name,
      email: updatedProfile.email,
      phoneNumber: updatedProfile.phone_number,
      location: updatedProfile.location,
      currentYear: updatedProfile.current_year,
      currentTerm: updatedProfile.current_term,
      qualificationType: updatedProfile.qualification_type,
      sscPercentage: updatedProfile.ssc_percentage,
      intermediatePercentage: updatedProfile.intermediate_percentage,
      hasBacklogs: updatedProfile.has_backlogs,
      backlogCount: updatedProfile.backlog_count,
      admissionYear: updatedProfile.admission_year,
      profilePhotoPath: updatedProfile.profile_photo_path,
      isProfileCompleted: true,
      mustChangePassword: false,
      updatedAt: updatedProfile.updated_at,
      semester_records: savedSemesterRecords,
      semesterRecords: savedSemesterRecords
    };

    return res.json({
      success: true,
      message: 'Student profile successfully marked as completed.',
      data: sanitizedData
    });
  } catch (err) {
    console.error('[StudentService] Unexpected error completing profile:', err.message);
    next(err);
  }
});

/**
 * POST /api/student/photo
 * Secure photo upload endpoint for student profiles.
 * Stores authenticated image in private Supabase bucket 'aiml-student-photos'.
 * Validates MIME type, extension, actual image signatures (JPEG/PNG), and enforces strict 100 KB (102,400 bytes) maximum.
 */
router.post('/photo', requireAuth, uploadRateLimiter, handlePhotoMulterUpload, async (req, res, next) => {
  let uploadedStoragePath = null;
  try {
    const authUserId = req.user.id;

    if (req.fileValidationError) {
      return res.status(400).json({
        success: false,
        error: req.fileValidationError
      });
    }

    // Fetch student profile to verify ownership and active status
    const { data: profile, error: profileErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, user_id, profile_photo_path, is_active')
      .eq('user_id', authUserId)
      .single();

    if (profileErr || !profile) {
      return res.status(404).json({ success: false, error: 'Student profile not found.' });
    }

    if (!profile.is_active) {
      return res.status(403).json({ success: false, error: 'Forbidden: Inactive student account.' });
    }

    // Extract file buffer from multer or fallback JSON base64
    let buffer = req.file?.buffer;
    let declaredMime = req.file?.mimetype || null;

    if (!buffer && req.body.photoData) {
      const rawData = String(req.body.photoData);
      if (rawData.startsWith('data:')) {
        const mimeMatch = rawData.match(/^data:([^;]+);base64,/i);
        if (!mimeMatch) {
          return res.status(400).json({
            success: false,
            error: 'Invalid image payload format.'
          });
        }
        const prefixMime = mimeMatch[1].toLowerCase();
        if (prefixMime === 'image/jpg' || prefixMime === 'image/jpeg') {
          declaredMime = 'image/jpeg';
        } else if (prefixMime === 'image/png') {
          declaredMime = 'image/png';
        } else {
          return res.status(400).json({
            success: false,
            error: 'Invalid file format. Only JPG, JPEG, and PNG images are permitted.'
          });
        }
      }
      const base64Clean = rawData.replace(/^data:[^;]+;base64,/i, '');
      buffer = Buffer.from(base64Clean, 'base64');
    }

    if (!buffer || buffer.length === 0) {
      return res.status(400).json({ success: false, error: 'No image file provided.' });
    }

    // Enforce strict 100 KB (102,400 bytes) maximum size limit
    if (buffer.length > MAX_PHOTO_SIZE_BYTES) {
      return res.status(413).json({
        success: false,
        error: 'Image size must be 100 KB or less. Please select a smaller image.'
      });
    }

    // Validate actual binary image signatures (magic bytes) and cross-check declared MIME
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
    const isPng = buffer.length >= 8 &&
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
      buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A;

    if (!isJpeg && !isPng) {
      return res.status(400).json({
        success: false,
        error: 'Invalid file content. Only authentic JPG, JPEG, and PNG images are permitted.'
      });
    }

    if (declaredMime === 'image/jpeg' && !isJpeg) {
      return res.status(400).json({
        success: false,
        error: 'Invalid file content. Disguised or mismatched JPEG file rejected.'
      });
    }

    if (declaredMime === 'image/png' && !isPng) {
      return res.status(400).json({
        success: false,
        error: 'Invalid file content. Disguised or mismatched PNG file rejected.'
      });
    }

    const ext = isPng ? 'png' : 'jpg';
    const mimeType = isPng ? 'image/png' : 'image/jpeg';
    const uniqueFileName = `photo-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const storagePath = `${authUserId}/${uniqueFileName}`;
    uploadedStoragePath = storagePath;

    // Upload to private Supabase storage bucket: aiml-student-photos
    const { error: uploadError } = await supabaseAdmin.storage
      .from('aiml-student-photos')
      .upload(storagePath, buffer, {
        contentType: mimeType,
        upsert: true
      });

    if (uploadError) {
      console.error('[StudentPhoto] Storage upload failed.');
      return res.status(500).json({
        success: false,
        error: 'Failed to upload profile photo. Please try again.'
      });
    }

    // Save uploaded storage path in database
    const oldPath = profile.profile_photo_path;
    const { data: updatedProfile, error: dbError } = await supabaseAdmin
      .from('aiml_student_profiles')
      .update({
        profile_photo_path: storagePath,
        updated_at: new Date().toISOString()
      })
      .eq('id', profile.id)
      .select('*')
      .single();

    if (dbError) {
      console.error('[StudentPhoto] DB update failed. Executing compensating storage cleanup.');
      // Compensating rollback: delete newly uploaded file
      await supabaseAdmin.storage.from('aiml-student-photos').remove([storagePath]).catch(() => {});
      return res.status(500).json({
        success: false,
        error: 'Failed to save profile photo. Please try again.'
      });
    }

    // Success: safely delete old photo if one existed and is distinct
    if (oldPath && oldPath !== storagePath && oldPath.startsWith(`${authUserId}/`)) {
      await supabaseAdmin.storage.from('aiml-student-photos').remove([oldPath]).catch(() => {});
    }

    // Generate authenticated signed URL for immediate preview (24 hours expiry)
    const { data: signedData } = await supabaseAdmin.storage
      .from('aiml-student-photos')
      .createSignedUrl(storagePath, 86400);

    return res.json({
      success: true,
      message: 'Profile photo uploaded and saved successfully.',
      profilePhotoPath: storagePath,
      signedUrl: signedData?.signedUrl || null,
      data: updatedProfile
    });
  } catch (err) {
    if (uploadedStoragePath) {
      await supabaseAdmin.storage.from('aiml-student-photos').remove([uploadedStoragePath]).catch(() => {});
    }
    next(err);
  }
});

/**
 * GET /api/student/profile
 * Returns the authenticated student's profile information with signed photo URL.
 */
router.get('/profile', requireAuth, async (req, res, next) => {
  try {
    const { data: profile, error } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, user_id, register_number, full_name, email, phone_number, location, current_year, current_term, qualification_type, ssc_percentage, intermediate_percentage, admission_year, profile_photo_path, has_backlogs, backlog_count, is_active, must_change_password, is_profile_completed, created_at, updated_at')
      .eq('user_id', req.user.id)
      .single();

    if (error || !profile) {
      return res.status(404).json({
        success: false,
        error: 'Student profile not found.'
      });
    }

    if (!profile.is_active) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Inactive student account.'
      });
    }

    let signedUrl = null;
    if (profile.profile_photo_path) {
      const { data: sData } = await supabaseAdmin.storage
        .from('aiml-student-photos')
        .createSignedUrl(profile.profile_photo_path, 86400);
      signedUrl = sData?.signedUrl || null;
    }

    // Fetch student's validated semester records from aiml_semester_records
    const { data: semRecords } = await supabaseAdmin
      .from('aiml_semester_records')
      .select('id, semester_number, cumulative_cgpa, created_at, updated_at')
      .eq('student_profile_id', profile.id)
      .order('semester_number', { ascending: true });

    return res.json({
      success: true,
      data: {
        ...profile,
        profile_photo_url: signedUrl,
        semester_records: semRecords || []
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /api/student/profile
 * Updates the authenticated student's profile information and/or academic records.
 * Complies with DB security trigger aiml_protect_student_profile_fields.
 */
router.put('/profile', requireAuth, async (req, res, next) => {
  try {
    const authUserId = req.user.id;

    // Fetch existing profile
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('*')
      .eq('user_id', authUserId)
      .single();

    if (profileError || !profile) {
      return res.status(404).json({
        success: false,
        error: 'Student profile not found.'
      });
    }

    if (!profile.is_active) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Inactive student account.'
      });
    }

    const updatePayload = {
      updated_at: new Date().toISOString()
    };

    if (req.body.fullName !== undefined || req.body.full_name !== undefined || req.body.name !== undefined) {
      const nameVal = (req.body.fullName ?? req.body.full_name ?? req.body.name ?? '').toString().trim();
      if (nameVal) updatePayload.full_name = nameVal;
    }

    if (req.body.email !== undefined) {
      const emailVal = req.body.email.toString().trim();
      if (emailVal) updatePayload.email = emailVal;
    }

    if (req.body.phoneNumber !== undefined || req.body.phone_number !== undefined || req.body.phone !== undefined) {
      const phoneVal = (req.body.phoneNumber ?? req.body.phone_number ?? req.body.phone ?? '').toString().trim();
      if (phoneVal) updatePayload.phone_number = phoneVal;
    }

    if (req.body.location !== undefined) {
      const locVal = req.body.location.toString().trim();
      if (locVal) updatePayload.location = locVal;
    }

    // Academic standing: Students can select and update their current academic year and semester/term
    if (req.body.currentYear !== undefined || req.body.current_year !== undefined || req.body.year !== undefined) {
      const rawY = req.body.currentYear ?? req.body.current_year ?? req.body.year;
      const yNum = typeof rawY === 'number' ? rawY : parseInt(String(rawY || '').replace(/\D/g, ''), 10);
      if (!isNaN(yNum) && yNum >= 2 && yNum <= 4) {
        updatePayload.current_year = yNum;
        // Batch mapping: 2nd Year -> 2025, 3rd Year -> 2024, 4th Year -> 2023
        const batchYears = { 2: 2025, 3: 2024, 4: 2023 };
        updatePayload.admission_year = batchYears[yNum] || (2027 - yNum);
      } else if (!isNaN(yNum) && (yNum < 2 || yNum > 4)) {
        return res.status(400).json({
          success: false,
          error: 'Academic year must be between 2 (2nd Year) and 4 (4th Year).'
        });
      }
    }

    if (req.body.currentTerm !== undefined || req.body.current_term !== undefined || req.body.term !== undefined) {
      const rawT = req.body.currentTerm ?? req.body.current_term ?? req.body.term;
      let tNum;
      if (typeof rawT === 'number') {
        tNum = rawT;
      } else {
        const s = String(rawT || '').trim();
        tNum = s.includes('-') ? parseInt(s.split('-')[1], 10) : parseInt(s.replace(/\D/g, ''), 10);
      }
      if (!isNaN(tNum) && (tNum === 1 || tNum === 2)) {
        updatePayload.current_term = tNum;
      } else if (!isNaN(tNum) && (tNum < 1 || tNum > 2)) {
        return res.status(400).json({
          success: false,
          error: 'Academic term must be 1 (Term 1) or 2 (Term 2).'
        });
      }
    }

    if (req.body.sscPercentage !== undefined || req.body.ssc_percentage !== undefined) {
      const sscVal = parseFloat(req.body.sscPercentage ?? req.body.ssc_percentage);
      if (!isNaN(sscVal) && sscVal >= 0 && sscVal <= 100) {
        updatePayload.ssc_percentage = sscVal;
      }
    }

    if (req.body.qualificationType !== undefined || req.body.qualification_type !== undefined || req.body.interType !== undefined) {
      const rawQ = (req.body.qualificationType ?? req.body.qualification_type ?? req.body.interType ?? '').toString().toLowerCase().trim();
      if (rawQ) {
        const normalizedQ = rawQ.includes('diploma') ? 'diploma' : (rawQ.includes('inter') ? 'intermediate' : rawQ);
        if (!['intermediate', 'diploma'].includes(normalizedQ)) {
          return res.status(400).json({
            success: false,
            error: 'Valid qualificationType (intermediate or diploma) is required.'
          });
        }
        updatePayload.qualification_type = normalizedQ;
      }
    }

    if (req.body.intermediatePercentage !== undefined || req.body.intermediate_percentage !== undefined || req.body.interPercentage !== undefined) {
      const interVal = parseFloat(req.body.intermediatePercentage ?? req.body.intermediate_percentage ?? req.body.interPercentage);
      if (!isNaN(interVal) && interVal >= 0 && interVal <= 100) {
        updatePayload.intermediate_percentage = interVal;
      }
    }

    if (req.body.location !== undefined) {
      const loc = String(req.body.location).trim();
      if (!loc || loc.toLowerCase() === 'other') {
        return res.status(400).json({
          success: false,
          error: 'Please enter a valid residential location name.'
        });
      }
      updatePayload.location = loc;
    }

    if (req.body.hasBacklogs !== undefined || req.body.has_backlogs !== undefined) {
      const rawHas = req.body.hasBacklogs ?? req.body.has_backlogs;
      const hasBacklogs = Boolean(rawHas === true || rawHas === 'true' || rawHas === 'yes');
      let backlogCount = 0;

      if (hasBacklogs) {
        const rawCount = req.body.backlogCount ?? req.body.backlog_count;
        const countNum = parseInt(rawCount, 10);
        if (rawCount === undefined || rawCount === null || isNaN(countNum) || countNum < 1 || String(rawCount).includes('.')) {
          return res.status(400).json({
            success: false,
            error: 'Number of backlogs must be a positive whole number (at least 1).'
          });
        }
        backlogCount = countNum;
      } else {
        backlogCount = 0;
      }
      updatePayload.has_backlogs = hasBacklogs;
      updatePayload.backlog_count = backlogCount;
    }

    // Only allow setting profile_photo_path if it's a valid storage path belonging to this user
    if (req.body.profilePhotoPath !== undefined || req.body.profile_photo_path !== undefined) {
      const pathVal = req.body.profilePhotoPath ?? req.body.profile_photo_path;
      if (typeof pathVal === 'string' && (pathVal.startsWith(`${authUserId}/`) || pathVal === '')) {
        updatePayload.profile_photo_path = pathVal;
      }
    }

    // Update aiml_student_profiles
    const { data: updatedProfile, error: updateError } = await supabaseAdmin
      .from('aiml_student_profiles')
      .update(updatePayload)
      .eq('id', profile.id)
      .select('*')
      .single();

    if (updateError) {
      console.error('[StudentService] Failed to update profile:', updateError.message);
      return res.status(400).json({
        success: false,
        error: updateError.message || 'Failed to update student profile.'
      });
    }

    // Process semesterRecords if provided
    if (Array.isArray(req.body.semesterRecords)) {
      const effectiveYear = updatedProfile.current_year ?? profile.current_year;
      const effectiveTerm = updatedProfile.current_term ?? profile.current_term;
      const maxCompletedSem = ((effectiveYear - 1) * 2) + effectiveTerm - 1;
      const effectiveQualType = String(updatedProfile.qualification_type ?? profile.qualification_type ?? 'intermediate').toLowerCase();
      const minApplicableSem = effectiveQualType.includes('diploma') ? 3 : 1;

      const recordsToUpsert = [];
      for (const rec of req.body.semesterRecords) {
        const semNum = parseInt(rec.semesterNumber ?? rec.semNumber ?? (String(rec.term || '').replace(/\D/g, '')), 10);
        if (!isNaN(semNum) && semNum >= 1 && semNum <= 8) {
          const rawCgpa = rec.cgpa ?? rec.cumulativeCgpa;
          if (rawCgpa !== null && rawCgpa !== undefined && rawCgpa !== '') {
            if (semNum < minApplicableSem) {
              return res.status(400).json({
                success: false,
                error: `Semester ${semNum} is not applicable for Diploma / Polytechnic lateral-entry students. B.Tech CGPA records begin from Semester 3 (2-1).`
              });
            }
            const cgpaNum = parseFloat(rawCgpa);
            if (isNaN(cgpaNum) || cgpaNum < 0 || cgpaNum > 10) {
              return res.status(400).json({
                success: false,
                error: `Cumulative CGPA for Semester ${semNum} must be between 0.00 and 10.00.`
              });
            }
            if (semNum > maxCompletedSem) {
              return res.status(400).json({
                success: false,
                error: `Semester ${semNum} is an ongoing or future semester. Maximum completed semester eligible for recording is Semester ${maxCompletedSem}.`
              });
            }
            recordsToUpsert.push({
              student_profile_id: profile.id,
              semester_number: semNum,
              cumulative_cgpa: Math.round(cgpaNum * 100) / 100,
              updated_at: new Date().toISOString()
            });
          }
        }
      }

      if (recordsToUpsert.length > 0) {
        const { error: upsertError } = await supabaseAdmin
          .from('aiml_semester_records')
          .upsert(recordsToUpsert, { onConflict: 'student_profile_id, semester_number' });

        if (upsertError) {
          console.error('[StudentProfile] Failed to upsert semester records:', upsertError.message);
          return res.status(500).json({
            success: false,
            error: 'Failed to persist semester records. Please try again.'
          });
        }

        // Programmatic Campaign Status Synchronization
        const savedSemNums = recordsToUpsert.map((r) => r.semester_number);
        await syncMatchingCampaigns(profile.id, savedSemNums, effectiveYear, effectiveTerm);
      }
    }

    // Refetch latest semester records from database
    const { data: refreshedSemRecords } = await supabaseAdmin
      .from('aiml_semester_records')
      .select('id, semester_number, cumulative_cgpa, created_at, updated_at')
      .eq('student_profile_id', profile.id)
      .order('semester_number', { ascending: true });

    // Generate signed URL if photo exists
    let signedUrl = null;
    if (updatedProfile.profile_photo_path && supabaseAdmin.storage?.from) {
      const { data: sData } = await supabaseAdmin.storage
        .from('aiml-student-photos')
        .createSignedUrl(updatedProfile.profile_photo_path, 86400);
      signedUrl = sData?.signedUrl || null;
    }

    return res.json({
      success: true,
      message: 'Student profile updated successfully.',
      data: {
        ...updatedProfile,
        profile_photo_url: signedUrl,
        semester_records: refreshedSemRecords || []
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/student/dashboard
 * Protected student dashboard endpoint:
 * Blocked while must_change_password = true.
 * Blocked while is_profile_completed = false.
 */
router.get('/dashboard', requireAuth, requirePasswordChanged, requireProfileCompleted, async (req, res, next) => {
  try {
    return res.json({
      success: true,
      message: 'Student dashboard retrieved successfully.',
      data: {
        profileId: req.studentProfile.id,
        registerNumber: req.studentProfile.register_number,
        fullName: req.studentProfile.full_name,
        isProfileCompleted: true,
        mustChangePassword: false
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/student/records
 *
 * Real Semester CGPA Persistence:
 * - student_profile_id
 * - semester_number
 * - cumulative_cgpa
 *
 * Protected by requireAuth, requirePasswordChanged, and requireProfileCompleted.
 * Validates ownership, completed-semester eligibility formula:
 * maxCompletedSemester = ((current_year - 1) * 2) + current_term - 1
 * Rejects invalid, ongoing, and future semesters.
 * Persists record to aiml_semester_records table.
 */
router.post('/records', requireAuth, requirePasswordChanged, requireProfileCompleted, async (req, res, next) => {
  try {
    const profile = req.studentProfile;
    const semNum = parseInt(req.body.semesterNumber ?? req.body.semester_number, 10);
    const cgpaVal = parseFloat(req.body.cumulativeCgpa ?? req.body.cumulative_cgpa);

    // Validate semester number bounds
    if (isNaN(semNum) || semNum < 1 || semNum > 8) {
      return res.status(400).json({
        success: false,
        error: 'Semester number must be an integer between 1 and 8.'
      });
    }

    // Validate cumulative CGPA bounds
    if (isNaN(cgpaVal) || cgpaVal < 0.00 || cgpaVal > 10.00) {
      return res.status(400).json({
        success: false,
        error: 'Cumulative CGPA must be a valid number between 0.00 and 10.00.'
      });
    }

    // Lateral-entry applicability rule: Diploma students begin B.Tech from Semester 3 onwards
    const qualType = String(profile.qualification_type || '').toLowerCase();
    if (qualType.includes('diploma') && semNum < 3) {
      return res.status(400).json({
        success: false,
        error: `Semester ${semNum} is not applicable for Diploma / Polytechnic lateral-entry students. B.Tech CGPA records begin from Semester 3 (2-1).`
      });
    }

    // Completed semester eligibility validation:
    // Formula: maxCompletedSemester = ((current_year - 1) * 2) + current_term - 1
    const maxCompletedSem = ((profile.current_year - 1) * 2) + profile.current_term - 1;

    if (semNum > maxCompletedSem) {
      return res.status(400).json({
        success: false,
        error: `Semester ${semNum} is an ongoing or future semester. Maximum completed semester eligible for recording is Semester ${maxCompletedSem} based on student standing (Year ${profile.current_year}, Term ${profile.current_term}).`
      });
    }

    // Format CGPA to 2 decimal places
    const formattedCgpa = Math.round(cgpaVal * 100) / 100;

    const recordPayload = {
      student_profile_id: profile.id,
      semester_number: semNum,
      cumulative_cgpa: formattedCgpa,
      updated_at: new Date().toISOString()
    };

    // Upsert record into aiml_semester_records
    const { data: record, error: dbError } = await supabaseAdmin
      .from('aiml_semester_records')
      .upsert(recordPayload, { onConflict: 'student_profile_id, semester_number' })
      .select('id, student_profile_id, semester_number, cumulative_cgpa, updated_at')
      .single();

    if (dbError || !record) {
      console.error('[StudentRecords] Failed to persist semester record:', dbError?.message);
      return res.status(500).json({
        success: false,
        error: 'Failed to record semester CGPA. Please try again.'
      });
    }

    // Programmatic Campaign Status Synchronization
    await syncMatchingCampaigns(profile.id, [semNum], profile.current_year, profile.current_term);

    return res.status(201).json({
      success: true,
      message: 'Semester CGPA record saved successfully.',
      data: {
        id: record.id,
        studentProfileId: record.student_profile_id,
        semesterNumber: record.semester_number,
        cumulativeCgpa: Number(record.cumulative_cgpa),
        updatedAt: record.updated_at
      }
    });
  } catch (err) {
    console.error('[StudentRecords] Unexpected error submitting record:', err.message);
    next(err);
  }
});

/**
 * GET /api/student/records
 * Returns all semester records for the authenticated student.
 */
router.get('/records', requireAuth, requirePasswordChanged, requireProfileCompleted, async (req, res, next) => {
  try {
    const { data: records, error } = await supabaseAdmin
      .from('aiml_semester_records')
      .select('id, semester_number, cumulative_cgpa, created_at, updated_at')
      .eq('student_profile_id', req.studentProfile.id)
      .order('semester_number', { ascending: true });

    if (error) {
      console.error('[StudentService] Error fetching records:', error.message);
      return res.status(500).json({ success: false, error: 'Failed to fetch academic records.' });
    }

    return res.json({
      success: true,
      data: (records || []).map(r => ({
        id: r.id,
        semesterNumber: r.semester_number,
        cumulativeCgpa: Number(r.cumulative_cgpa),
        updatedAt: r.updated_at
      }))
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/student/campaigns
 * Returns active update requests assigned to the authenticated student.
 */
router.get('/campaigns', requireAuth, requirePasswordChanged, requireProfileCompleted, async (req, res, next) => {
  try {
    const { data: assignments, error } = await supabaseAdmin
      .from('aiml_campaign_students')
      .select(`
        id,
        status,
        assigned_at,
        submitted_at,
        aiml_update_campaigns (
          id,
          title,
          target_year,
          target_term,
          target_semester,
          instructions,
          deadline,
          is_active
        )
      `)
      .eq('student_profile_id', req.studentProfile.id);

    if (error) {
      console.error('[StudentService] Error fetching campaigns:', error.message);
      return res.status(500).json({ success: false, error: 'Failed to fetch campaigns.' });
    }

    const formatted = (assignments || [])
      .filter(a => a.aiml_update_campaigns && a.aiml_update_campaigns.is_active)
      .map(a => ({
        assignmentId: a.id,
        campaignId: a.aiml_update_campaigns.id,
        title: a.aiml_update_campaigns.title,
        targetYear: a.aiml_update_campaigns.target_year,
        targetTerm: a.aiml_update_campaigns.target_term,
        targetSemester: a.aiml_update_campaigns.target_semester,
        instructions: a.aiml_update_campaigns.instructions,
        deadline: a.aiml_update_campaigns.deadline,
        status: a.status,
        submittedAt: a.submitted_at
      }));

    return res.json({
      success: true,
      data: formatted
    });
  } catch (err) {
    next(err);
  }
});

export default router;