import { Router } from 'express';
import multer from 'multer';
import { supabaseAdmin, isSupabaseAdminReady } from '../config/supabaseAdmin.js';
import { requireAuth, requireHodRole, getDeterministicStudentEmail } from '../middleware/authMiddleware.js';
import { accountCreationLimiter, bulkProvisionLimiter, passwordResetLimiter } from '../middleware/rateLimiter.js';
import { generateSecureTemporaryPassword } from '../utils/passwordGenerator.js';
import { MAX_IMPORT_FILE_BYTES, parseBulkStudentFile } from '../utils/bulkFileParser.js';
import {
  getConfiguredMaxBatchSize,
  buildBulkPreview,
  provisionBulkStudents,
  reconcileInconsistentStudent
} from '../services/bulkStudentService.js';

const bulkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_FILE_BYTES },
  fileFilter: (req, file, cb) => {
    const name = String(file.originalname || '').toLowerCase().trim();
    const okExt = name.endsWith('.csv') || name.endsWith('.xlsx');
    if (!okExt) {
      req.bulkFileError = 'Unsupported file format. Please upload a valid .csv or .xlsx file.';
      return cb(null, false);
    }
    return cb(null, true);
  }
});

function handleBulkFileUpload(req, res, next) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.includes('multipart/form-data')) {
    return next();
  }
  bulkUpload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          error: 'Uploaded CSV/XLSX file exceeds the maximum allowed size of 2 MB.'
        });
      }
      return res.status(400).json({
        success: false,
        error: 'Invalid file upload payload.'
      });
    }
    return next();
  });
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isValidUUID(id) {
  return typeof id === 'string' && UUID_REGEX.test(id.trim());
}

const router = Router();

// Apply HOD authentication and authorization to all administrative routes
router.use(requireAuth);
router.use(requireHodRole);

/**
 * POST /api/hod/students
 *
 * HOD Provisions Student Login Account:
 * 1. Required fields: registerNumber, initialPassword.
 * 2. Checks for duplicate Register Number in aiml_student_profiles.
 * 3. Creates Supabase Auth user securely using deterministic email.
 * 4. Creates aiml_student_profiles record (must_change_password=true, is_profile_completed=false).
 * 5. Assigns 'student' role in aiml_user_roles.
 * 6. Executes compensating rollback (deleting Auth user) if profile/role creation fails.
 * 7. Records administrative audit log.
 */
router.post('/students', accountCreationLimiter, async (req, res, next) => {
  let createdAuthUserId = null;
  try {
    const { registerNumber, initialPassword } = req.body;

    if (!registerNumber || typeof registerNumber !== 'string' || registerNumber.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Student Register Number is required.'
      });
    }

    if (!initialPassword || typeof initialPassword !== 'string' || initialPassword.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'Initial Password is required and must be at least 6 characters long.'
      });
    }

    const cleanRegNo = registerNumber.trim().toUpperCase();

    // 1. Check for existing Register Number
    const { data: existingProfile } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, register_number')
      .eq('register_number', cleanRegNo)
      .maybeSingle();

    if (existingProfile) {
      return res.status(409).json({
        success: false,
        error: `A student account with Register Number "${cleanRegNo}" already exists in the department directory.`
      });
    }

    // 2. Generate deterministic internal email
    const internalEmail = getDeterministicStudentEmail(cleanRegNo);

    // 3. Create Supabase Auth account securely
    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: internalEmail,
      password: initialPassword,
      email_confirm: true,
      user_metadata: {
        register_number: cleanRegNo,
        role: 'student'
      }
    });

    if (authError || !authData?.user) {
      const msg = String(authError?.message || '').toLowerCase();
      if (msg.includes('already registered') || msg.includes('already exists')) {
        return res.status(409).json({
          success: false,
          code: 'INCONSISTENT_AUTH_ONLY',
          error: `Authentication identity for Register Number "${cleanRegNo}" already exists without a student profile. Use Bulk Preview / Account Reconciliation to restore safely without overwriting passwords.`
        });
      }
      console.error('[HODService] Supabase Auth creation failed for student:', cleanRegNo, authError?.message);
      return res.status(500).json({
        success: false,
        error: `Failed to create authentication credentials: ${authError?.message || 'Auth service error'}`
      });
    }

    createdAuthUserId = authData.user.id;

    // 4. Create aiml_student_profiles entry
    const { data: studentProfile, error: profileError } = await supabaseAdmin
      .from('aiml_student_profiles')
      .insert({
        user_id: createdAuthUserId,
        register_number: cleanRegNo,
        is_active: true,
        must_change_password: true,
        is_profile_completed: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .select('id, user_id, register_number, is_active, must_change_password, is_profile_completed, created_at')
      .single();

    if (profileError || !studentProfile) {
      // Compensating rollback: delete created Auth user to prevent orphaned credentials
      console.error('[HODService] Profile creation failed. Rolling back Auth user:', createdAuthUserId, profileError?.message);
      await supabaseAdmin.auth.admin.deleteUser(createdAuthUserId);
      return res.status(500).json({
        success: false,
        error: 'Failed to create student profile in database. Operation rolled back.'
      });
    }

    // 5. Assign 'student' role in aiml_user_roles (using upsert if available or insert fallback)
    let roleError = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const table = supabaseAdmin.from('aiml_user_roles');
      const payload = {
        user_id: createdAuthUserId,
        role: 'student',
        is_active: true,
        created_at: new Date().toISOString()
      };
      const res = typeof table.upsert === 'function'
        ? await table.upsert(payload, { onConflict: 'user_id' })
        : await table.insert(payload);
      roleError = res.error;
      if (!roleError) break;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }

    if (roleError) {
      console.error('[HODService] Role mapping failed. Rolling back student account:', createdAuthUserId, roleError.message);
      await supabaseAdmin.from('aiml_student_profiles').delete().eq('id', studentProfile.id);
      await supabaseAdmin.auth.admin.deleteUser(createdAuthUserId);
      return res.status(500).json({
        success: false,
        error: 'Failed to assign student role. Operation rolled back.'
      });
    }

    // 6. Record administrative audit log
    try {
      await supabaseAdmin
        .from('aiml_audit_logs')
        .insert({
          actor_user_id: req.user.id,
          action: 'HOD_CREATE_STUDENT_ACCOUNT',
          table_name: 'aiml_student_profiles',
          record_id: studentProfile.id,
          metadata: {
            register_number: cleanRegNo,
            student_profile_id: studentProfile.id,
            created_by_hod: req.user.id
          },
          created_at: new Date().toISOString()
        });
    } catch (logErr) {
      console.error('[HODService] Audit log insert failed:', logErr?.message);
    }

    const studentData = {
      id: studentProfile.id,
      userId: createdAuthUserId,
      registerNumber: cleanRegNo,
      isActive: studentProfile.is_active,
      mustChangePassword: studentProfile.must_change_password,
      isProfileCompleted: studentProfile.is_profile_completed,
      createdAt: studentProfile.created_at
    };

    return res.status(201).json({
      success: true,
      message: `Student account for ${cleanRegNo} successfully created.`,
      student: studentData,
      data: studentData
    });
  } catch (err) {
    if (createdAuthUserId) {
      try {
        await supabaseAdmin.auth.admin.deleteUser(createdAuthUserId);
      } catch (rollbackErr) {
        console.error('[HODService] Failed cleanup during rollback:', rollbackErr.message);
      }
    }
    console.error('[HODService] Unexpected student creation error:', err.message);
    next(err);
  }
});

/**
 * GET /api/hod/students/bulk/config
 * Returns configured batch limits and cohort metadata for HOD bulk provisioning UI.
 */
router.get('/students/bulk/config', async (req, res) => {
  return res.json({
    success: true,
    maxBatchSize: getConfiguredMaxBatchSize(),
    recommendedChunkSize: 15,
    maxImportFileBytes: MAX_IMPORT_FILE_BYTES,
    supportedFileExtensions: ['.csv', '.xlsx'],
    cohorts: [
      { year: 2, label: '2nd Year', batch: '2025 Batch', admissionYear: 2025, terms: [1, 2] },
      { year: 3, label: '3rd Year', batch: '2024 Batch', admissionYear: 2024, terms: [1, 2] },
      { year: 4, label: '4th Year', batch: '2023 Batch', admissionYear: 2023, terms: [1, 2] }
    ]
  });
});

/**
 * POST /api/hod/students/bulk/preview
 * Parses a Register Number range OR CSV/XLSX upload OR explicit Register Number list,
 * validates format & duplicates, and classifies existing/inconsistent/new accounts
 * without creating any users or mutating the database.
 */
router.post('/students/bulk/preview', bulkProvisionLimiter, handleBulkFileUpload, async (req, res, next) => {
  try {
    if (!isSupabaseAdminReady()) {
      return res.status(500).json({ success: false, error: 'Database service unavailable.' });
    }

    if (req.bulkFileError) {
      return res.status(400).json({ success: false, error: req.bulkFileError });
    }

    if (req.file) {
      const parsed = parseBulkStudentFile(req.file.buffer, req.file.originalname, req.file.mimetype);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error });
      }
      const preview = await buildBulkPreview({
        mode: 'import',
        entries: parsed.rows
      });
      if (!preview.success) {
        return res.status(preview.statusCode || 400).json({ success: false, error: preview.error });
      }
      return res.json({ ...preview, fileType: parsed.fileType });
    }

    const { mode = 'range', startRegisterNumber, endRegisterNumber, registerNumbers, entries } = req.body || {};

    if (mode === 'range') {
      const preview = await buildBulkPreview({
        mode: 'range',
        startRegisterNumber,
        endRegisterNumber
      });
      if (!preview.success) {
        return res.status(preview.statusCode || 400).json({ success: false, error: preview.error });
      }
      return res.json(preview);
    }

    const listEntries = Array.isArray(entries) ? entries : registerNumbers;
    const preview = await buildBulkPreview({
      mode: 'import',
      entries: listEntries
    });
    if (!preview.success) {
      return res.status(preview.statusCode || 400).json({ success: false, error: preview.error });
    }
    return res.json(preview);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/hod/students/bulk/create
 * Idempotent controlled-concurrency bulk student provisioning endpoint.
 * Generates cryptographically secure unique temporary passwords and returns
 * newly issued credentials ONCE for newly created accounts only.
 */
router.post('/students/bulk/create', bulkProvisionLimiter, async (req, res, next) => {
  try {
    if (!isSupabaseAdminReady()) {
      return res.status(500).json({ success: false, error: 'Database service unavailable.' });
    }

    const { registerNumbers, cohort, concurrency } = req.body || {};
    const result = await provisionBulkStudents({
      registerNumbers,
      cohort,
      actorUserId: req.user.id,
      concurrency
    });

    if (!result.success) {
      return res.status(result.statusCode || 400).json({
        success: false,
        error: result.error
      });
    }

    return res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/hod/students/reconcile
 * Safely reconciles mismatched Auth-only or Profile-only records without creating duplicates.
 */
router.post('/students/reconcile', bulkProvisionLimiter, async (req, res, next) => {
  try {
    if (!isSupabaseAdminReady()) {
      return res.status(500).json({ success: false, error: 'Database service unavailable.' });
    }

    const { registerNumber, cohort } = req.body || {};
    const result = await reconcileInconsistentStudent({
      registerNumber,
      cohort,
      actorUserId: req.user.id
    });

    if (!result.success) {
      return res.status(result.statusCode || 400).json({
        success: false,
        error: result.error
      });
    }

    return res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/hod/students
 *
 * HOD Student Directory:
 * Fetches all student profiles, supporting search and filters.
 */
router.get('/students', async (req, res, next) => {
  try {
    const { search, year, term, status, completion, backlogStatus, minBacklogs, maxBacklogs, location } = req.query;

    let query = supabaseAdmin
      .from('aiml_student_profiles')
      .select(`
        id,
        user_id,
        register_number,
        full_name,
        email,
        phone_number,
        location,
        current_year,
        current_term,
        qualification_type,
        ssc_percentage,
        intermediate_percentage,
        admission_year,
        profile_photo_path,
        has_backlogs,
        backlog_count,
        is_active,
        must_change_password,
        is_profile_completed,
        created_at,
        updated_at,
        aiml_semester_records (
          id,
          semester_number,
          cumulative_cgpa,
          updated_at
        )
      `)
      .order('register_number', { ascending: true });

    if (year && year !== 'All') {
      const yearNum = parseInt(year, 10);
      if (!isNaN(yearNum)) query = query.eq('current_year', yearNum);
    }

    if (term && term !== 'All') {
      const termNum = parseInt(term, 10);
      if (!isNaN(termNum)) query = query.eq('current_term', termNum);
    }

    if (status === 'active') query = query.eq('is_active', true);
    if (status === 'inactive') query = query.eq('is_active', false);

    if (completion === 'completed') query = query.eq('is_profile_completed', true);
    if (completion === 'pending') query = query.eq('is_profile_completed', false);

    if (backlogStatus === 'yes') query = query.eq('has_backlogs', true);
    if (backlogStatus === 'no') query = query.eq('has_backlogs', false);
    if (backlogStatus === 'none' || backlogStatus === 'pending') query = query.is('has_backlogs', null);

    if (minBacklogs) {
      const minB = parseInt(minBacklogs, 10);
      if (!isNaN(minB)) query = query.gte('backlog_count', minB);
    }
    if (maxBacklogs) {
      const maxB = parseInt(maxBacklogs, 10);
      if (!isNaN(maxB)) query = query.lte('backlog_count', maxB);
    }

    if (location && location !== 'All' && location.trim().length > 0) {
      query = query.ilike('location', `%${location.trim()}%`);
    }

    const { data: students, error } = await query;

    if (error) {
      console.error('[HODService] Error fetching students:', error.message);
      return res.status(500).json({
        success: false,
        error: 'Failed to fetch student directory.'
      });
    }

    let filtered = filterDirectoryStudents(students || [], req.query);

    const totalCount = filtered.length;
    let paginated = filtered;
    const pageNum = req.query.page ? parseInt(req.query.page, 10) : null;
    const limitNum = req.query.limit ? parseInt(req.query.limit, 10) : (req.query.pageSize ? parseInt(req.query.pageSize, 10) : null);

    if (pageNum && limitNum && !isNaN(pageNum) && !isNaN(limitNum) && pageNum > 0 && limitNum > 0) {
      const safeLimit = Math.min(limitNum, 100);
      const startIndex = (pageNum - 1) * safeLimit;
      paginated = filtered.slice(startIndex, startIndex + safeLimit);
    }

    // Generate signed URLs for private profile photos on current page only
    const photoPaths = paginated
      .map(s => s.profile_photo_path)
      .filter(p => p && typeof p === 'string' && p.trim().length > 0);

    let signedUrlMap = {};
    if (photoPaths.length > 0) {
      try {
        const { data: signedResults } = await supabaseAdmin.storage
          .from('aiml-student-photos')
          .createSignedUrls(photoPaths, 86400);

        if (Array.isArray(signedResults)) {
          signedResults.forEach(r => {
            if (r && r.path && r.signedUrl) {
              signedUrlMap[r.path] = r.signedUrl;
            }
          });
        }
      } catch (signErr) {
        console.error('[HODService] Error generating signed URLs for student photos:', signErr.message);
      }
    }

    const studentsWithUrls = paginated.map(s => ({
      ...s,
      profile_photo_url: s.profile_photo_path ? (signedUrlMap[s.profile_photo_path] || null) : null
    }));

    return res.json({
      success: true,
      count: studentsWithUrls.length,
      totalCount,
      page: pageNum || 1,
      totalPages: limitNum ? Math.ceil(totalCount / limitNum) : 1,
      data: studentsWithUrls,
      students: studentsWithUrls
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/hod/students/export
 * Secure HOD Student Directory Export Endpoint:
 * - Applies the exact same filter & search criteria as the Student Directory across ALL pages.
 * - Never includes photos, avatars, image URLs, storage paths, passwords, or auth IDs.
 * - Respects Diploma lateral-entry semester rules (Semesters 1 & 2 Not Applicable).
 */
router.get('/students/export', async (req, res, next) => {
  try {
    const { data: students, error } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select(`
        id,
        register_number,
        full_name,
        location,
        current_year,
        current_term,
        qualification_type,
        ssc_percentage,
        intermediate_percentage,
        admission_year,
        has_backlogs,
        backlog_count,
        is_active,
        is_profile_completed,
        aiml_semester_records (
          id,
          semester_number,
          cumulative_cgpa,
          updated_at
        )
      `)
      .order('register_number', { ascending: true });

    if (error) {
      console.error('[HODService] Error fetching students for directory export:', error.message);
      return res.status(500).json({
        success: false,
        error: 'Failed to generate student directory export.'
      });
    }

    const matched = filterDirectoryStudents(students || [], req.query);
    const exportRows = matched.map(formatDirectoryExportRow);

    return res.json({
      success: true,
      count: exportRows.length,
      data: exportRows
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/hod/students/:id/academic
 * HOD modifies student's academic year and term using privileged RPC.
 */
router.patch('/students/:id/academic', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { currentYear, currentTerm } = req.body;

    const y = parseInt(currentYear, 10);
    const t = parseInt(currentTerm, 10);

    if (isNaN(y) || y < 2 || y > 4) {
      return res.status(400).json({
        success: false,
        error: 'Valid academic year (2, 3, or 4) is required.'
      });
    }

    if (isNaN(t) || t < 1 || t > 2) {
      return res.status(400).json({
        success: false,
        error: 'Valid academic term (1 or 2) is required.'
      });
    }

    const { data: updated, error } = await supabaseAdmin
      .rpc('aiml_hod_update_student_academic_fields', {
        p_student_id: id,
        p_current_year: y,
        p_current_term: t
      });

    if (error) {
      console.error('[HODService] RPC aiml_hod_update_student_academic_fields failed:', error.message);
      return res.status(500).json({
        success: false,
        error: `Failed to update academic standing: ${error.message}`
      });
    }

    return res.json({
      success: true,
      message: 'Student academic standing updated successfully.',
      data: updated
    });
  } catch (err) {
    next(err);
  }
});

const SEMESTER_TERM_LABELS = Object.freeze({
  1: 'Semester 1-1',
  2: 'Semester 1-2',
  3: 'Semester 2-1',
  4: 'Semester 2-2',
  5: 'Semester 3-1',
  6: 'Semester 3-2',
  7: 'Semester 4-1',
  8: 'Semester 4-2'
});

const YEAR_TO_BATCH_YEAR = Object.freeze({
  2: 2025,
  3: 2024,
  4: 2023
});

const YEAR_TO_DISPLAY = Object.freeze({
  2: '2nd Year',
  3: '3rd Year',
  4: '4th Year'
});

function isDiplomaProfile(student) {
  return String(student?.qualification_type || student?.qualificationType || '').trim().toLowerCase().includes('diploma');
}

function parseTermToSemNumber(termStr) {
  if (!termStr || termStr === 'All') return null;
  const s = String(termStr).trim();
  if (s.includes('-')) {
    const [y, t] = s.split('-').map((n) => parseInt(n, 10));
    if (!isNaN(y) && !isNaN(t)) return ((y - 1) * 2) + t;
  }
  const num = parseInt(s.replace(/\D/g, ''), 10);
  return !isNaN(num) && num >= 1 && num <= 8 ? num : null;
}

function computeLatestProfileAcademics(student) {
  const yearNum = student?.current_year ? Number(student.current_year) : null;
  const termNum = student?.current_term ? Number(student.current_term) : null;
  const maxCompletedSem = (yearNum && yearNum >= 2 && termNum) ? ((yearNum - 1) * 2) + termNum - 1 : 0;
  const minApplicableSem = isDiplomaProfile(student) ? 3 : 1;

  const validRecs = (student?.aiml_semester_records || [])
    .map((r) => ({
      semNum: Number(r.semester_number),
      cgpa: r.cumulative_cgpa !== null && r.cumulative_cgpa !== undefined && r.cumulative_cgpa !== ''
        ? Number(r.cumulative_cgpa)
        : null
    }))
    .filter((r) => !isNaN(r.semNum) && r.semNum >= minApplicableSem && r.semNum <= maxCompletedSem && r.cgpa !== null && !isNaN(r.cgpa) && r.cgpa >= 0)
    .sort((a, b) => a.semNum - b.semNum);

  if (validRecs.length === 0) {
    return { latestSem: null, latestSemTerm: null, latestCgpa: null, maxCompletedSem, minApplicableSem };
  }
  const last = validRecs[validRecs.length - 1];
  return {
    latestSem: last.semNum,
    latestSemTerm: SEMESTER_TERM_LABELS[last.semNum]?.replace('Semester ', '') || null,
    latestCgpa: Math.round(last.cgpa * 100) / 100,
    maxCompletedSem,
    minApplicableSem
  };
}

function evalComparisonFilter(val, op, v1, v2) {
  if (!op || op === 'all' || v1 === undefined || v1 === null || String(v1).trim() === '') return true;
  if (val === null || val === undefined || val === '') return false;
  const num = parseFloat(val);
  const n1 = parseFloat(v1);
  if (isNaN(num) || isNaN(n1)) return true;
  if (op === 'gt') return num > n1;
  if (op === 'lt') return num < n1;
  if (op === 'eq') return Math.abs(num - n1) < 0.01;
  if (op === 'between') {
    const n2 = parseFloat(v2);
    if (isNaN(n2)) return num >= n1;
    const lo = Math.min(n1, n2);
    const hi = Math.max(n1, n2);
    return num >= lo && num <= hi;
  }
  return true;
}

function filterDirectoryStudents(students = [], query = {}) {
  const {
    search,
    searchName,
    searchRegNo,
    year,
    batch,
    term,
    semester,
    status,
    completion,
    backlogStatus,
    minBacklogs,
    maxBacklogs,
    location,
    sscOp,
    sscV1,
    sscV2,
    interOp,
    interV1,
    interV2,
    cgpaOp,
    cgpaV1,
    cgpaV2
  } = query;

  const generalSearch = (search && typeof search === 'string') ? search.trim().toLowerCase() : '';
  const nameSearch = (searchName && typeof searchName === 'string') ? searchName.trim().toLowerCase() : '';
  const regSearch = (searchRegNo && typeof searchRegNo === 'string') ? searchRegNo.trim().toUpperCase() : '';

  const yearFilterNum = (year && year !== 'All') ? parseInt(String(year).replace(/\D/g, ''), 10) : null;
  const batchFilterNum = (batch && batch !== 'All') ? parseInt(String(batch).replace(/\D/g, ''), 10) : null;
  const targetSemNum = parseTermToSemNumber(semester);
  const locLower = (location && location !== 'All') ? String(location).trim().toLowerCase() : '';

  let termFilterYear = null;
  let termFilterNum = null;
  if (term && term !== 'All') {
    const ts = String(term).trim();
    if (ts.includes('-')) {
      const parts = ts.split('-');
      termFilterYear = parseInt(parts[0], 10) || null;
      termFilterNum = parseInt(parts[1], 10) || null;
    } else {
      const parsedT = parseInt(ts.replace(/\D/g, ''), 10);
      if (!isNaN(parsedT)) termFilterNum = parsedT;
    }
  }

  return students.filter((s) => {
    if (!s) return false;
    const reg = String(s.register_number || '').toUpperCase();
    const name = String(s.full_name || 'Profile Pending').toLowerCase();
    const loc = String(s.location || '').toLowerCase();
    const yearNum = s.current_year ? Number(s.current_year) : null;
    const termNum = s.current_term ? Number(s.current_term) : null;
    const derivedBatch = s.admission_year ? Number(s.admission_year) : (yearNum ? YEAR_TO_BATCH_YEAR[yearNum] : null);

    if (generalSearch) {
      if (!reg.toLowerCase().includes(generalSearch) && !name.includes(generalSearch) && !loc.includes(generalSearch)) {
        return false;
      }
    }
    if (regSearch && !reg.includes(regSearch) && !name.toUpperCase().includes(regSearch)) {
      return false;
    }
    if (nameSearch && !name.includes(nameSearch) && !reg.toLowerCase().includes(nameSearch)) {
      return false;
    }

    if (status === 'active' && s.is_active !== true) return false;
    if (status === 'inactive' && s.is_active !== false) return false;

    if (completion === 'completed' || completion === 'Profile Completed') {
      if (!s.is_profile_completed) return false;
    } else if (completion === 'pending' || completion === 'Profile Pending') {
      if (s.is_profile_completed) return false;
    }

    if (yearFilterNum && yearNum !== yearFilterNum) return false;
    if (batchFilterNum && derivedBatch !== batchFilterNum) return false;
    if (termFilterYear && yearNum !== termFilterYear) return false;
    if (termFilterNum && termNum !== termFilterNum) return false;
    if (locLower && (!s.location || s.location.trim().toLowerCase() !== locLower)) return false;

    if (backlogStatus && backlogStatus !== 'All') {
      if ((backlogStatus === 'No Backlogs' || backlogStatus === 'no') && s.has_backlogs !== false) return false;
      if ((backlogStatus === 'With Backlogs' || backlogStatus === 'yes') && s.has_backlogs !== true) return false;
      if ((backlogStatus === 'Not Provided' || backlogStatus === 'pending' || backlogStatus === 'none') && s.has_backlogs !== null && s.has_backlogs !== undefined) return false;
    }

    if (minBacklogs !== undefined && minBacklogs !== '') {
      const minB = parseInt(String(minBacklogs), 10);
      if (!isNaN(minB)) {
        const cnt = s.backlog_count ?? (s.has_backlogs === true ? 1 : 0);
        if (cnt < minB) return false;
      }
    }
    if (maxBacklogs !== undefined && maxBacklogs !== '') {
      const maxB = parseInt(String(maxBacklogs), 10);
      if (!isNaN(maxB)) {
        const cnt = s.backlog_count ?? 0;
        if (cnt > maxB) return false;
      }
    }

    if (!evalComparisonFilter(s.ssc_percentage, sscOp, sscV1, sscV2)) return false;
    if (!evalComparisonFilter(s.intermediate_percentage, interOp, interV1, interV2)) return false;

    const latest = computeLatestProfileAcademics(s);
    if (targetSemNum) {
      if (latest.latestSem !== targetSemNum) return false;
    }

    if (cgpaOp && cgpaOp !== 'all') {
      let targetCgpa = latest.latestCgpa;
      if (targetSemNum) {
        const rec = (s.aiml_semester_records || []).find((r) => Number(r.semester_number) === targetSemNum);
        targetCgpa = (rec && rec.cumulative_cgpa !== null && rec.cumulative_cgpa !== undefined && targetSemNum >= latest.minApplicableSem)
          ? Number(rec.cumulative_cgpa)
          : null;
      }
      if (!evalComparisonFilter(targetCgpa, cgpaOp, cgpaV1, cgpaV2)) return false;
    }

    return true;
  });
}

function formatDirectoryExportRow(student) {
  const yearNum = student.current_year ? Number(student.current_year) : null;
  const termNum = student.current_term ? Number(student.current_term) : null;
  const batchNum = student.admission_year ? Number(student.admission_year) : (yearNum ? YEAR_TO_BATCH_YEAR[yearNum] : null);
  const isDiploma = isDiplomaProfile(student);
  const latest = computeLatestProfileAcademics(student);

  const recMap = {};
  (student.aiml_semester_records || []).forEach((r) => {
    const semNum = Number(r.semester_number);
    if (!isNaN(semNum) && r.cumulative_cgpa !== null && r.cumulative_cgpa !== undefined) {
      recMap[semNum] = Number(r.cumulative_cgpa);
    }
  });

  const semesterCells = {};
  for (let sem = 1; sem <= 8; sem++) {
    if (isDiploma && sem < 3) {
      semesterCells[`sem${sem}`] = 'Not Applicable – Lateral Entry';
    } else if (latest.maxCompletedSem > 0 && sem <= latest.maxCompletedSem) {
      semesterCells[`sem${sem}`] = recMap[sem] !== undefined && !isNaN(recMap[sem])
        ? Number(recMap[sem].toFixed(2))
        : 'Not Provided';
    } else {
      semesterCells[`sem${sem}`] = '—';
    }
  }

  let backlogStatus = 'Not Provided';
  let backlogCount = '—';
  if (student.has_backlogs === false) {
    backlogStatus = 'No Backlogs';
    backlogCount = 0;
  } else if (student.has_backlogs === true) {
    const cnt = student.backlog_count ?? 1;
    backlogStatus = `${cnt} Backlog${cnt > 1 ? 's' : ''}`;
    backlogCount = cnt;
  }

  const qualRaw = String(student.qualification_type || '').toLowerCase();
  const qualificationType = qualRaw.includes('diploma')
    ? 'Diploma / Polytechnic'
    : qualRaw.includes('inter')
    ? 'Intermediate'
    : 'Not Provided';

  return {
    fullName: student.full_name || 'Profile Pending',
    registerNumber: student.register_number,
    academicYear: yearNum ? (YEAR_TO_DISPLAY[yearNum] || `${yearNum} Year`) : 'Not Provided',
    batch: batchNum ? `${batchNum} Batch` : 'Academic Batch Pending',
    currentTerm: (yearNum && termNum) ? `${yearNum}-${termNum}` : 'Not Provided',
    qualificationType,
    sscPercentage: student.ssc_percentage !== null && student.ssc_percentage !== undefined ? Number(student.ssc_percentage) : null,
    qualificationPercentage: student.intermediate_percentage !== null && student.intermediate_percentage !== undefined ? Number(student.intermediate_percentage) : null,
    backlogStatus,
    backlogCount,
    ...semesterCells,
    latestCompletedSemester: latest.latestSem ? `Sem ${latest.latestSem}` : 'Not Provided',
    latestCgpa: latest.latestCgpa,
    profileCompletionStatus: student.is_profile_completed ? 'Profile Completed' : 'Profile Pending',
    accountStatus: student.is_active === false ? 'Inactive' : 'Active',
    location: student.location || 'Not Provided'
  };
}

function formatStudentTrackingDto(student, extra = {}) {
  const yearNum = student.current_year ? Number(student.current_year) : null;
  const termNum = student.current_term ? Number(student.current_term) : null;
  const batchYear = student.admission_year || (yearNum ? YEAR_TO_BATCH_YEAR[yearNum] : null);
  const batch = batchYear ? `${batchYear} Batch` : 'Academic Batch Pending';
  const termLabel = (yearNum && termNum) ? `${yearNum}-${termNum}` : 'Not Provided';

  return {
    id: student.id,
    registerNumber: student.register_number,
    fullName: student.full_name || 'Profile Pending',
    location: student.location || 'Not Provided',
    currentYear: yearNum,
    currentTerm: termNum,
    batchYear,
    batch,
    termLabel,
    hasBacklogs: student.has_backlogs ?? null,
    backlogCount: student.backlog_count ?? null,
    isProfileCompleted: Boolean(student.is_profile_completed),
    ...extra
  };
}

/**
 * Computes direct semester-wise submission classification directly from aiml_student_profiles and aiml_semester_records.
 */
async function evaluateSemesterTracking({ semNum, query }) {
  const { data: students, error: studentErr } = await supabaseAdmin
    .from('aiml_student_profiles')
    .select(`
      id,
      register_number,
      full_name,
      email,
      phone_number,
      location,
      current_year,
      current_term,
      qualification_type,
      admission_year,
      profile_photo_path,
      has_backlogs,
      backlog_count,
      is_active,
      is_profile_completed,
      created_at,
      updated_at
    `)
    .order('register_number', { ascending: true });

  if (studentErr) {
    throw new Error('Failed to fetch department student profiles.');
  }

  const { data: semRecords, error: semErr } = await supabaseAdmin
    .from('aiml_semester_records')
    .select('id, student_profile_id, semester_number, cumulative_cgpa, created_at, updated_at')
    .eq('semester_number', semNum);

  if (semErr) {
    throw new Error('Failed to fetch semester academic records.');
  }

  // Index saved CGPA records for the requested semester_number
  const recordByStudentId = {};
  (semRecords || []).forEach((rec) => {
    if (rec && rec.student_profile_id && Number(rec.semester_number) === semNum) {
      recordByStudentId[rec.student_profile_id] = rec;
    }
  });

  const filterYearRaw = query.year;
  const filterBatchRaw = query.batch;
  const filterTermRaw = query.term;
  const filterLocationRaw = query.location;
  const filterBacklogRaw = query.backlogStatus;
  const filterProfileRaw = query.profileCompletion || query.completion;
  const searchRaw = query.search;

  const parsedYear = (filterYearRaw && filterYearRaw !== 'All')
    ? parseInt(String(filterYearRaw).replace(/\D/g, ''), 10)
    : null;
  const parsedBatch = (filterBatchRaw && filterBatchRaw !== 'All')
    ? parseInt(String(filterBatchRaw).replace(/\D/g, ''), 10)
    : null;

  let parsedTermYear = null;
  let parsedTermNum = null;
  if (filterTermRaw && filterTermRaw !== 'All') {
    const tStr = String(filterTermRaw).trim();
    if (tStr.includes('-')) {
      const parts = tStr.split('-');
      parsedTermYear = parseInt(parts[0], 10) || null;
      parsedTermNum = parseInt(parts[1], 10) || null;
    } else {
      parsedTermNum = parseInt(tStr.replace(/\D/g, ''), 10) || null;
    }
  }

  const searchLower = (searchRaw && typeof searchRaw === 'string') ? searchRaw.trim().toLowerCase() : '';
  const locationLower = (filterLocationRaw && filterLocationRaw !== 'All') ? String(filterLocationRaw).trim().toLowerCase() : '';

  const submitted = [];
  const pending = [];
  const notYetEligible = [];
  const academicDetailsPending = [];

  for (const s of (students || [])) {
    if (!s || s.is_active === false) continue;

    const yearNum = s.current_year ? Number(s.current_year) : null;
    const termNum = s.current_term ? Number(s.current_term) : null;
    const derivedBatchYear = s.admission_year || (yearNum ? YEAR_TO_BATCH_YEAR[yearNum] : null);

    // Apply HOD directory/tracking filters
    if (parsedYear && yearNum !== parsedYear) continue;
    if (parsedBatch && derivedBatchYear !== parsedBatch) continue;
    if (parsedTermYear && yearNum !== parsedTermYear) continue;
    if (parsedTermNum && termNum !== parsedTermNum) continue;
    if (locationLower && (!s.location || s.location.trim().toLowerCase() !== locationLower)) continue;

    if (filterBacklogRaw && filterBacklogRaw !== 'All') {
      if (filterBacklogRaw === 'No Backlogs' || filterBacklogRaw === 'no') {
        if (s.has_backlogs !== false) continue;
      } else if (filterBacklogRaw === 'With Backlogs' || filterBacklogRaw === 'yes') {
        if (s.has_backlogs !== true) continue;
      } else if (filterBacklogRaw === 'Not Provided' || filterBacklogRaw === 'pending') {
        if (s.has_backlogs !== null && s.has_backlogs !== undefined) continue;
      }
    }

    if (filterProfileRaw && filterProfileRaw !== 'All') {
      const wantCompleted = filterProfileRaw === 'Completed' || filterProfileRaw === 'Profile Completed' || filterProfileRaw === 'completed';
      const wantPending = filterProfileRaw === 'Pending' || filterProfileRaw === 'Profile Pending' || filterProfileRaw === 'pending';
      if (wantCompleted && !s.is_profile_completed) continue;
      if (wantPending && s.is_profile_completed) continue;
    }

    if (searchLower) {
      const regMatch = s.register_number && s.register_number.toLowerCase().includes(searchLower);
      const nameMatch = s.full_name && s.full_name.toLowerCase().includes(searchLower);
      if (!regMatch && !nameMatch) continue;
    }

    const hasValidStanding = Boolean(
      yearNum && yearNum >= 2 && yearNum <= 4 &&
      termNum && (termNum === 1 || termNum === 2)
    );
    const isAcademicProfileComplete = Boolean(s.is_profile_completed) && hasValidStanding;

    if (!isAcademicProfileComplete) {
      academicDetailsPending.push(
        formatStudentTrackingDto(s, {
          maxCompletedSem: 0,
          cgpa: null,
          lastUpdated: s.updated_at || null,
          submissionStatus: 'Academic Details Pending',
          _photoPath: s.profile_photo_path || null
        })
      );
      continue;
    }

    const maxCompletedSem = ((yearNum - 1) * 2) + termNum - 1;
    const isDiploma = isDiplomaProfile(s);
    if (isDiploma && (semNum === 1 || semNum === 2)) {
      notYetEligible.push(
        formatStudentTrackingDto(s, {
          maxCompletedSem,
          cgpa: null,
          lastUpdated: null,
          qualificationType: 'diploma',
          isLateralEntryExcluded: true,
          submissionStatus: 'Not Applicable – Lateral Entry',
          _photoPath: s.profile_photo_path || null
        })
      );
      continue;
    }

    if (semNum > maxCompletedSem) {
      notYetEligible.push(
        formatStudentTrackingDto(s, {
          maxCompletedSem,
          cgpa: null,
          lastUpdated: null,
          submissionStatus: 'Not Yet Eligible',
          _photoPath: s.profile_photo_path || null
        })
      );
      continue;
    }

    // Student is eligible for semNum; look up saved record in aiml_semester_records
    let matchedRec = recordByStudentId[s.id];
    if (!matchedRec && Array.isArray(s.aiml_semester_records)) {
      matchedRec = s.aiml_semester_records.find((r) => Number(r.semester_number) === semNum);
    }

    const rawCgpa = matchedRec?.cumulative_cgpa;
    const numCgpa = rawCgpa !== null && rawCgpa !== undefined && String(rawCgpa).trim() !== '' ? Number(rawCgpa) : null;

    if (numCgpa !== null && !isNaN(numCgpa) && numCgpa >= 0) {
      submitted.push(
        formatStudentTrackingDto(s, {
          maxCompletedSem,
          cgpa: Math.round(numCgpa * 100) / 100,
          lastUpdated: matchedRec.updated_at || matchedRec.created_at || null,
          submissionStatus: 'Submitted',
          _photoPath: s.profile_photo_path || null
        })
      );
    } else {
      pending.push(
        formatStudentTrackingDto(s, {
          maxCompletedSem,
          cgpa: null,
          lastUpdated: null,
          submissionStatus: 'Pending Submission',
          _photoPath: s.profile_photo_path || null
        })
      );
    }
  }

  const totalEligibleStudents = submitted.length + pending.length;
  const submissionPercentage = totalEligibleStudents > 0
    ? Math.round((submitted.length / totalEligibleStudents) * 100)
    : 0;

  return {
    semesterNumber: semNum,
    semesterLabel: SEMESTER_TERM_LABELS[semNum],
    summary: {
      totalEligibleStudents,
      submittedStudents: submitted.length,
      pendingStudents: pending.length,
      submissionPercentage,
      notYetEligibleStudents: notYetEligible.length,
      academicDetailsPending: academicDetailsPending.length
    },
    submitted,
    pending,
    notYetEligible,
    academicDetailsPending
  };
}

/**
 * GET /api/hod/semester-tracking
 * Direct semester-wise academic record tracking directly from public.aiml_semester_records.
 */
router.get('/semester-tracking', async (req, res, next) => {
  try {
    const rawSem = req.query.semesterNumber ?? req.query.semester ?? '1';
    const semNum = parseInt(String(rawSem), 10);

    if (isNaN(semNum) || semNum < 1 || semNum > 8) {
      return res.status(400).json({
        success: false,
        error: 'Valid semesterNumber (1 to 8) is required.'
      });
    }

    const result = await evaluateSemesterTracking({ semNum, query: req.query });

    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const rawPageSize = parseInt(String(req.query.pageSize || req.query.limit || '25'), 10) || 25;
    const pageSize = Math.min(Math.max(1, rawPageSize), 100);

    const paginate = (arr) => {
      const start = (page - 1) * pageSize;
      return arr.slice(start, start + pageSize);
    };

    const pagedSubmitted = paginate(result.submitted);
    const pagedPending = paginate(result.pending);
    const pagedNotEligible = paginate(result.notYetEligible);
    const pagedIncomplete = paginate(result.academicDetailsPending);

    // Collect photo paths only for visible paginated rows and sign via storage
    const visibleItems = [...pagedSubmitted, ...pagedPending, ...pagedNotEligible, ...pagedIncomplete];
    const photoPaths = Array.from(new Set(visibleItems.map((item) => item._photoPath).filter(Boolean)));

    const signedUrlMap = {};
    if (photoPaths.length > 0 && supabaseAdmin.storage?.from) {
      try {
        const { data: signedResults } = await supabaseAdmin.storage
          .from('aiml-student-photos')
          .createSignedUrls(photoPaths, 86400);
        if (Array.isArray(signedResults)) {
          signedResults.forEach((r) => {
            if (r && r.path && r.signedUrl) {
              signedUrlMap[r.path] = r.signedUrl;
            }
          });
        }
      } catch (signErr) {
        console.error('[HODService] Error generating signed URLs for semester tracking:', signErr.message);
      }
    }

    const finalizeRows = (items) =>
      items.map(({ _photoPath, ...rest }) => ({
        ...rest,
        profilePhotoUrl: _photoPath ? (signedUrlMap[_photoPath] || null) : null
      }));

    return res.json({
      success: true,
      semesterNumber: result.semesterNumber,
      semesterLabel: result.semesterLabel,
      page,
      pageSize,
      summary: result.summary,
      pagination: {
        submitted: {
          total: result.submitted.length,
          totalPages: Math.max(1, Math.ceil(result.submitted.length / pageSize))
        },
        pending: {
          total: result.pending.length,
          totalPages: Math.max(1, Math.ceil(result.pending.length / pageSize))
        },
        notYetEligible: {
          total: result.notYetEligible.length,
          totalPages: Math.max(1, Math.ceil(result.notYetEligible.length / pageSize))
        },
        academicDetailsPending: {
          total: result.academicDetailsPending.length,
          totalPages: Math.max(1, Math.ceil(result.academicDetailsPending.length / pageSize))
        }
      },
      data: {
        submitted: finalizeRows(pagedSubmitted),
        pending: finalizeRows(pagedPending),
        notYetEligible: finalizeRows(pagedNotEligible),
        academicDetailsPending: finalizeRows(pagedIncomplete)
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/hod/semester-tracking/export
 * Protected HOD export dataset for PDF & XLSX exports (never exposes passwords, auth IDs, or private storage info).
 */
router.get('/semester-tracking/export', async (req, res, next) => {
  try {
    const rawSem = req.query.semesterNumber ?? req.query.semester ?? '1';
    const semNum = parseInt(String(rawSem), 10);

    if (isNaN(semNum) || semNum < 1 || semNum > 8) {
      return res.status(400).json({
        success: false,
        error: 'Valid semesterNumber (1 to 8) is required.'
      });
    }

    const bucket = String(req.query.bucket || 'all').toLowerCase();
    const result = await evaluateSemesterTracking({ semNum, query: req.query });

    const stripInternalFields = (list) =>
      list.map((row) => ({
        selectedSemester: `${result.semesterLabel} (Sem ${result.semesterNumber})`,
        semesterNumber: result.semesterNumber,
        batch: row.batch,
        fullName: row.fullName,
        registerNumber: row.registerNumber,
        termLabel: row.termLabel,
        cgpa: row.cgpa,
        submissionStatus: row.submissionStatus,
        lastUpdated: row.lastUpdated
      }));

    let exportRows = [];
    if (bucket === 'submitted') {
      exportRows = stripInternalFields(result.submitted);
    } else if (bucket === 'pending') {
      exportRows = stripInternalFields(result.pending);
    } else if (bucket === 'not_eligible') {
      exportRows = stripInternalFields(result.notYetEligible);
    } else if (bucket === 'incomplete') {
      exportRows = stripInternalFields(result.academicDetailsPending);
    } else {
      exportRows = [
        ...stripInternalFields(result.submitted),
        ...stripInternalFields(result.pending)
      ];
    }

    return res.json({
      success: true,
      semesterNumber: result.semesterNumber,
      semesterLabel: result.semesterLabel,
      bucket,
      summary: result.summary,
      count: exportRows.length,
      data: exportRows
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/hod/campaigns (RETIRED)
 * Campaign creation workflow is retired. Historical records remain preserved in DB.
 */
router.post('/campaigns', async (req, res) => {
  return res.status(410).json({
    success: false,
    code: 'WORKFLOW_RETIRED',
    error: 'Request-based update campaign creation has been retired. Use direct Semester Tracking instead.'
  });
});

/**
 * GET /api/hod/campaigns (DEPRECATED - Read-only compatibility)
 */
router.get('/campaigns', async (req, res) => {
  return res.json({
    success: true,
    deprecated: true,
    data: [],
    campaigns: []
  });
});

/**
 * GET /api/hod/analytics
 * Provides real aggregated department statistics from Supabase PostgreSQL.
 */
router.get('/analytics', async (req, res, next) => {
  try {
    // 1. Fetch all student profiles
    const { data: students, error: studentErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, current_year, current_term, qualification_type, is_active, is_profile_completed');

    if (studentErr) {
      return res.status(500).json({ success: false, error: 'Failed to aggregate analytics.' });
    }

    const allStudents = students || [];
    const activeStudents = allStudents.filter(s => s.is_active);
    const completedStudents = activeStudents.filter(s => s.is_profile_completed);
    const diplomaStudentIds = new Set(
      allStudents.filter(s => isDiplomaProfile(s)).map(s => s.id)
    );

    // Year-wise counts
    const yearCounts = { '2nd Year': 0, '3rd Year': 0, '4th Year': 0 };
    activeStudents.forEach(s => {
      if (s.current_year === 2) yearCounts['2nd Year']++;
      else if (s.current_year === 3) yearCounts['3rd Year']++;
      else if (s.current_year === 4) yearCounts['4th Year']++;
    });

    // 2. Fetch semester records for averages (exclude non-applicable Sem 1 & 2 for Diploma lateral-entry students)
    const { data: records } = await supabaseAdmin
      .from('aiml_semester_records')
      .select('student_profile_id, semester_number, cumulative_cgpa');

    const semAverages = {};
    const semCounts = {};
    const submittedPairs = new Set();
    (records || []).forEach(r => {
      const sem = Number(r.semester_number);
      if (r.student_profile_id && diplomaStudentIds.has(r.student_profile_id) && sem < 3) {
        return; // Lateral entry excludes Semester 1 and Semester 2
      }
      const cgpa = Number(r.cumulative_cgpa);
      if (isNaN(cgpa)) return;
      if (r.student_profile_id) {
        submittedPairs.add(`${r.student_profile_id}:${sem}`);
      }
      if (!semAverages[sem]) {
        semAverages[sem] = 0;
        semCounts[sem] = 0;
      }
      semAverages[sem] += cgpa;
      semCounts[sem]++;
    });

    // Calculate eligible vs pending submissions respecting Diploma lateral-entry rules
    let totalEligibleSemesterSlots = 0;
    let totalSubmittedSemesterSlots = 0;
    activeStudents.forEach(s => {
      if (!s.is_profile_completed || !s.current_year || !s.current_term) return;
      const minSem = isDiplomaProfile(s) ? 3 : 1;
      const maxSem = ((Number(s.current_year) - 1) * 2) + Number(s.current_term) - 1;
      for (let sem = minSem; sem <= maxSem; sem++) {
        totalEligibleSemesterSlots++;
        if (submittedPairs.has(`${s.id}:${sem}`)) {
          totalSubmittedSemesterSlots++;
        }
      }
    });

    const averageBySemester = {};
    for (let sem = 1; sem <= 8; sem++) {
      if (semCounts[sem] && semCounts[sem] > 0) {
        averageBySemester[sem] = Math.round((semAverages[sem] / semCounts[sem]) * 100) / 100;
      } else {
        averageBySemester[sem] = null;
      }
    }

    // 3. Campaign participation rate
    const { data: campaignAssignments } = await supabaseAdmin
      .from('aiml_campaign_students')
      .select('id, status');

    const totalAssignments = campaignAssignments?.length || 0;
    const totalSubmitted = (campaignAssignments || []).filter(a => a.status === 'submitted').length;
    const overallSubmissionRate = totalAssignments > 0 ? Math.round((totalSubmitted / totalAssignments) * 100) : 0;

    return res.json({
      success: true,
      data: {
        totalStudents: allStudents.length,
        totalActive: activeStudents.length,
        totalInactive: allStudents.length - activeStudents.length,
        profileCompletedCount: completedStudents.length,
        profilePendingCount: activeStudents.length - completedStudents.length,
        completionRate: activeStudents.length > 0 ? Math.round((completedStudents.length / activeStudents.length) * 100) : 0,
        yearCounts,
        averageBySemester,
        semesterCompliance: {
          eligibleSlots: totalEligibleSemesterSlots,
          submittedSlots: totalSubmittedSemesterSlots,
          pendingSlots: Math.max(0, totalEligibleSemesterSlots - totalSubmittedSemesterSlots)
        },
        campaigns: {
          totalAssigned: totalAssignments,
          totalSubmitted,
          totalPending: totalAssignments - totalSubmitted,
          submissionRate: overallSubmissionRate
        }
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/hod/students/:id
 * Fetches complete profile and record summary for a specific student.
 */
router.get('/students/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) {
      return res.status(400).json({ success: false, error: 'Invalid student ID format.' });
    }

    const { data: student, error } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select(`
        *,
        aiml_semester_records (
          id,
          semester_number,
          cumulative_cgpa,
          updated_at
        ),
        aiml_campaign_students (
          id,
          campaign_id,
          status
        )
      `)
      .eq('id', id)
      .single();

    if (error || !student) {
      return res.status(404).json({ success: false, error: 'Student not found.' });
    }

    let signedUrl = null;
    if (student.profile_photo_path) {
      const { data: sData } = await supabaseAdmin.storage
        .from('aiml-student-photos')
        .createSignedUrl(student.profile_photo_path, 86400);
      signedUrl = sData?.signedUrl || null;
    }

    return res.json({
      success: true,
      data: {
        ...student,
        profile_photo_url: signedUrl,
        semesterRecordCount: student.aiml_semester_records?.length || 0,
        campaignAssignmentCount: student.aiml_campaign_students?.length || 0
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/hod/students/:id/reset-password
 * Administrative password reset:
 * 1. Verifies caller is HOD.
 * 2. Fetches active student profile.
 * 3. Generates secure temporary password using cryptographic randomness.
 * 4. Updates password via official Supabase Admin Auth API.
 * 5. Sets must_change_password = true in database.
 * 6. Records audit event and delivers temporary password once.
 */
router.post('/students/:id/reset-password', passwordResetLimiter, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) {
      return res.status(400).json({ success: false, error: 'Invalid student ID format.' });
    }

    const { data: student, error: fetchErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, user_id, register_number, full_name, is_active')
      .eq('id', id)
      .single();

    if (fetchErr || !student) {
      return res.status(404).json({ success: false, error: 'Student profile not found.' });
    }

    if (!student.is_active) {
      return res.status(400).json({
        success: false,
        error: 'Cannot reset password for an inactive student account. Please reactivate the account first.'
      });
    }

    const temporaryPassword = generateSecureTemporaryPassword();

    // Update password in Supabase Auth via Admin API
    const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(
      student.user_id,
      { password: temporaryPassword }
    );

    if (authErr) {
      console.error('[HODService] Supabase Auth password reset failed for:', student.register_number, authErr.message);
      return res.status(500).json({
        success: false,
        error: 'Failed to update authentication credentials: ' + authErr.message
      });
    }

    // Set must_change_password = true in PostgreSQL
    const { error: dbErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .update({
        must_change_password: true,
        updated_at: new Date().toISOString()
      })
      .eq('id', student.id);

    if (dbErr) {
      console.error('[HODService] Failed to set must_change_password flag for:', student.register_number, dbErr.message);
      return res.status(500).json({
        success: false,
        error: 'Password updated in auth service, but failed to synchronize database security flag.'
      });
    }

    // Record audit log
    try {
      await supabaseAdmin.from('aiml_audit_logs').insert({
        actor_user_id: req.user.id,
        action: 'RESET_STUDENT_PASSWORD',
        table_name: 'aiml_student_profiles',
        record_id: student.id,
        metadata: {
          register_number: student.register_number,
          student_id: student.id,
          performed_by_hod_id: req.user.id
        },
        created_at: new Date().toISOString()
      });
    } catch (logErr) {
      console.error('[HODService] Audit log insert failed:', logErr?.message);
    }

    return res.json({
      success: true,
      message: `Password reset successfully for Register Number ${student.register_number}.`,
      registerNumber: student.register_number,
      studentName: student.full_name || 'Student',
      temporaryPassword
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/hod/students/:id/dependencies
 * Inspects academic records, campaign relationships, and photo presence
 * prior to permanent deletion confirmation.
 */
router.get('/students/:id/dependencies', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) {
      return res.status(400).json({ success: false, error: 'Invalid student ID format.' });
    }

    const { data: student, error } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select(`
        id,
        user_id,
        register_number,
        full_name,
        is_active,
        profile_photo_path,
        aiml_semester_records (id),
        aiml_campaign_students (id)
      `)
      .eq('id', id)
      .single();

    if (error || !student) {
      return res.status(404).json({ success: false, error: 'Student profile not found.' });
    }

    const semesterRecordCount = student.aiml_semester_records?.length || 0;
    const campaignAssignmentCount = student.aiml_campaign_students?.length || 0;
    const hasProfilePhoto = Boolean(student.profile_photo_path);
    const canDeletePermanently = semesterRecordCount === 0 && campaignAssignmentCount === 0;

    return res.json({
      success: true,
      data: {
        id: student.id,
        studentName: student.full_name || 'Profile Pending',
        registerNumber: student.register_number,
        isActive: Boolean(student.is_active),
        semesterRecordCount,
        campaignAssignmentCount,
        hasProfilePhoto,
        canDeletePermanently,
        recommendation: canDeletePermanently
          ? 'No historical academic records or campaign links exist. Safe to delete permanently with exact Register Number confirmation.'
          : 'Historical academic records or campaign assignments exist. Permanent deletion is blocked; use Deactivate Student instead.'
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/hod/students/:id/status
 * Administrative account deactivation / reactivation:
 * - Deactivate (isActive: false): blocks login, preserves all academic history & campaign data.
 * - Reactivate (isActive: true): restores access.
 */
router.patch('/students/:id/status', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) {
      return res.status(400).json({ success: false, error: 'Invalid student ID format.' });
    }

    const rawActive = req.body?.isActive !== undefined ? req.body.isActive : req.body?.is_active;
    if (typeof rawActive !== 'boolean') {
      return res.status(400).json({ success: false, error: 'isActive boolean flag is required in request body.' });
    }
    const isActive = rawActive;

    const { data: student, error: fetchErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select('id, user_id, register_number, full_name, is_active')
      .eq('id', id)
      .single();

    if (fetchErr || !student) {
      return res.status(404).json({ success: false, error: 'Student profile not found.' });
    }

    const { data: updated, error: updateErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .update({
        is_active: isActive,
        updated_at: new Date().toISOString()
      })
      .eq('id', student.id)
      .select('id, register_number, is_active, updated_at')
      .single();

    if (updateErr) {
      console.error('[HODService] Failed to update account status for:', student.register_number, updateErr.message);
      return res.status(500).json({ success: false, error: 'Failed to update student account status.' });
    }

    // Record audit event
    try {
      await supabaseAdmin.from('aiml_audit_logs').insert({
        actor_user_id: req.user.id,
        action: isActive ? 'REACTIVATE_STUDENT' : 'DEACTIVATE_STUDENT',
        table_name: 'aiml_student_profiles',
        record_id: student.id,
        metadata: {
          register_number: student.register_number,
          previous_status: student.is_active,
          new_status: isActive,
          performed_by_hod_id: req.user.id
        },
        created_at: new Date().toISOString()
      });
    } catch (logErr) {
      console.error('[HODService] Audit log insert failed:', logErr?.message);
    }

    return res.json({
      success: true,
      message: `Student account for ${student.register_number} has been ${isActive ? 'reactivated' : 'deactivated'} successfully.`,
      student: updated,
      data: updated
    });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/hod/students/:id
 * Controlled permanent deletion:
 * 1. Checks for existing academic semester records and campaign assignments.
 *    If any exist, blocks deletion and advises deactivation to preserve institutional records.
 * 2. Requires exact Register Number confirmation in request body.
 * 3. Removes private profile photo from Supabase storage bucket.
 * 4. Removes aiml_student_profiles and aiml_user_roles records.
 * 5. Removes Supabase Auth user.
 * 6. Records administrative audit log.
 */
router.delete('/students/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidUUID(id)) {
      return res.status(400).json({ success: false, error: 'Invalid student ID format.' });
    }

    const { data: student, error: fetchErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .select(`
        id,
        user_id,
        register_number,
        full_name,
        profile_photo_path,
        aiml_semester_records (id),
        aiml_campaign_students (id)
      `)
      .eq('id', id)
      .single();

    if (fetchErr || !student) {
      return res.status(404).json({ success: false, error: 'Student profile not found.' });
    }

    const semCount = student.aiml_semester_records?.length || 0;
    const campCount = student.aiml_campaign_students?.length || 0;

    // Strict Institutional Data Retention Gate:
    // Permanent deletion is strictly prohibited if historical records exist.
    if (semCount > 0 || campCount > 0) {
      return res.status(400).json({
        success: false,
        error: `Cannot permanently delete student ${student.register_number}: ${semCount} academic semester record(s) and ${campCount} campaign update assignment(s) exist. Institutional policy mandates academic history retention. Please use Deactivate Student instead.`,
        canDeactivate: true,
        semesterRecordCount: semCount,
        campaignAssignmentCount: campCount
      });
    }

    // Require explicit confirmation by typing exact register number
    const { confirmationRegisterNumber } = req.body;
    if (!confirmationRegisterNumber || confirmationRegisterNumber.trim().toUpperCase() !== student.register_number.toUpperCase()) {
      return res.status(400).json({
        success: false,
        error: `Confirmation failed: You must provide confirmationRegisterNumber matching "${student.register_number}".`
      });
    }

    // 1. Remove profile photo from private storage if present
    if (student.profile_photo_path) {
      await supabaseAdmin.storage
        .from('aiml-student-photos')
        .remove([student.profile_photo_path])
        .catch((storageErr) => {
          console.warn('[HODService] Non-fatal photo cleanup error during deletion:', storageErr?.message);
        });
    }

    // 2. Delete database profile record
    const { error: delProfileErr } = await supabaseAdmin
      .from('aiml_student_profiles')
      .delete()
      .eq('id', student.id);

    if (delProfileErr) {
      console.error('[HODService] Failed to delete student profile row:', delProfileErr.message);
      return res.status(500).json({ success: false, error: 'Failed to delete student database record.' });
    }

    // 3. Delete role mapping in aiml_user_roles (if Auth user linked)
    if (student.user_id) {
      try {
        await supabaseAdmin
          .from('aiml_user_roles')
          .delete()
          .eq('user_id', student.user_id);
      } catch (e) {
        // Non-fatal if role deletion fails or mock has no catch
      }

      // 4. Delete Supabase Auth account
      const { error: authDelErr } = await supabaseAdmin.auth.admin.deleteUser(student.user_id);
      if (authDelErr) {
        console.warn('[HODService] Non-fatal auth user deletion note:', authDelErr.message);
      }
    }

    // 5. Record audit event
    try {
      await supabaseAdmin.from('aiml_audit_logs').insert({
        actor_user_id: req.user.id,
        action: 'PERMANENT_DELETE_STUDENT',
        table_name: 'aiml_student_profiles',
        record_id: student.id,
        metadata: {
          register_number: student.register_number,
          deleted_student_id: student.id,
          deleted_auth_user_id: student.user_id,
          performed_by_hod_id: req.user.id
        },
        created_at: new Date().toISOString()
      });
    } catch (logErr) {
      console.error('[HODService] Audit log insert failed:', logErr?.message);
    }

    return res.json({
      success: true,
      message: `Student ${student.register_number} and all associated credentials have been permanently deleted.`
    });
  } catch (err) {
    next(err);
  }
});

export default router;