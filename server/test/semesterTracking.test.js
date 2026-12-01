import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import app from '../src/app.js';
import { setSupabaseAdminMock, resetSupabaseAdminMock } from '../src/config/supabaseAdmin.js';
import { sanitizeSpreadsheetCell } from '../../client/src/utils/reportExporter.js';

let server;
let baseUrl;

const HOD_USER_ID = '99999999-9999-4999-a999-999999999999';
const STD_A_USER = 'aaaa1111-1111-4111-a111-111111111111';
const STD_A_ID = '11111111-1111-4111-a111-111111111111';
const STD_B_ID = '22222222-2222-4222-a222-222222222222';
const STD_C_ID = '33333333-3333-4333-a333-333333333333';
const STD_D_ID = '44444444-4444-4444-a444-444444444444';
const STD_E_ID = '55555555-5555-4555-a555-555555555555';

let queriedSemesterNumbers = [];
let simulateUploadError = false;

const sampleProfiles = [
  {
    // Active 4-1 student (maxCompletedSem = 6) -> eligible for Sem 5 (3-1), HAS record
    id: STD_A_ID,
    user_id: STD_A_USER,
    register_number: '23H71A6101',
    full_name: 'Student A Submitted Sem5',
    email: 'stda@mictech.ac.in',
    phone_number: '9999999901',
    location: 'Vijayawada',
    current_year: 4,
    current_term: 1,
    admission_year: 2023,
    has_backlogs: false,
    backlog_count: 0,
    profile_photo_path: `${STD_A_USER}/photo-a.jpg`,
    is_active: true,
    is_profile_completed: true,
    updated_at: '2026-11-20T10:00:00.000Z'
  },
  {
    // Active 3-2 student (maxCompletedSem = 5) -> eligible for Sem 5 (3-1), NO record -> Pending
    id: STD_B_ID,
    user_id: 'bbbb2222-2222-4222-a222-222222222222',
    register_number: '24H71A6102',
    full_name: 'Student B Pending Sem5',
    email: 'stdb@mictech.ac.in',
    phone_number: '9999999902',
    location: 'Guntur',
    current_year: 3,
    current_term: 2,
    admission_year: 2024,
    has_backlogs: true,
    backlog_count: 2,
    profile_photo_path: null,
    is_active: true,
    is_profile_completed: true,
    updated_at: '2026-11-21T10:00:00.000Z'
  },
  {
    // Active 3-1 student (maxCompletedSem = 4) -> NOT yet eligible for Sem 5 (3-1) or Sem 7 (4-1)
    id: STD_C_ID,
    user_id: 'cccc3333-3333-4333-a333-333333333333',
    register_number: '24H71A6132',
    full_name: 'Manepalli Pavan Vedesh',
    email: 'stdc@mictech.ac.in',
    phone_number: '9999999903',
    location: 'Mangalagiri',
    current_year: 3,
    current_term: 1,
    admission_year: 2024,
    has_backlogs: false,
    backlog_count: 0,
    profile_photo_path: null,
    is_active: true,
    is_profile_completed: true,
    updated_at: '2026-11-22T10:00:00.000Z'
  },
  {
    // Incomplete onboarding student -> Academic Details Pending
    id: STD_D_ID,
    user_id: 'dddd4444-4444-4444-a444-444444444444',
    register_number: '25H71A6104',
    full_name: null,
    location: null,
    current_year: null,
    current_term: null,
    admission_year: null,
    has_backlogs: null,
    backlog_count: null,
    profile_photo_path: null,
    is_active: true,
    is_profile_completed: false,
    updated_at: '2026-11-23T10:00:00.000Z'
  },
  {
    // Deactivated student -> excluded from eligible calculations
    id: STD_E_ID,
    user_id: 'eeee5555-5555-4555-a555-555555555555',
    register_number: '23H71A6199',
    full_name: 'Inactive Student',
    location: 'Vijayawada',
    current_year: 4,
    current_term: 2,
    admission_year: 2023,
    has_backlogs: false,
    backlog_count: 0,
    profile_photo_path: null,
    is_active: false,
    is_profile_completed: true,
    updated_at: '2026-11-24T10:00:00.000Z'
  }
];

const sampleSemRecords = [
  { id: 'r1', student_profile_id: STD_A_ID, semester_number: 5, cumulative_cgpa: 8.75, updated_at: '2026-11-25T10:00:00.000Z' },
  { id: 'r2', student_profile_id: STD_C_ID, semester_number: 4, cumulative_cgpa: 8.60, updated_at: '2026-11-25T10:00:00.000Z' }
];

function setupMock() {
  queriedSemesterNumbers = [];
  simulateUploadError = false;

  setSupabaseAdminMock({
    auth: {
      getUser: async (token) => {
        if (token === 'HOD_TOKEN') {
          return { data: { user: { id: HOD_USER_ID, email: 'hod@mictech.ac.in' } }, error: null };
        }
        if (token === 'STUDENT_TOKEN') {
          return { data: { user: { id: STD_A_USER, email: '23h71a6101@student.aiml.mictech.ac.in' } }, error: null };
        }
        return { data: { user: null }, error: { message: 'Invalid token' } };
      }
    },
    from: (table) => {
      const filters = {};
      const builder = {
        select: () => builder,
        eq: (col, val) => {
          filters[col] = val;
          if (table === 'aiml_semester_records' && col === 'semester_number') {
            queriedSemesterNumbers.push(val);
          }
          return builder;
        },
        order: () => builder,
        single: async () => {
          if (table === 'aiml_user_roles') {
            if (filters.user_id === HOD_USER_ID) {
              return { data: { user_id: HOD_USER_ID, role: 'hod', is_active: true }, error: null };
            }
            return { data: null, error: null };
          }
          if (table === 'aiml_student_profiles') {
            const p = sampleProfiles.find((x) => x.user_id === filters.user_id || x.id === filters.id);
            return { data: p || null, error: p ? null : { message: 'Not found' } };
          }
          return { data: null, error: null };
        },
        then: (resolve) => {
          if (table === 'aiml_student_profiles') {
            resolve({ data: sampleProfiles, error: null });
            return;
          }
          if (table === 'aiml_semester_records') {
            const rows = sampleSemRecords.filter((r) => {
              if (filters.semester_number !== undefined && r.semester_number !== filters.semester_number) return false;
              if (filters.student_profile_id !== undefined && r.student_profile_id !== filters.student_profile_id) return false;
              return true;
            });
            resolve({ data: rows, error: null });
            return;
          }
          resolve({ data: [], error: null });
        }
      };
      return builder;
    },
    storage: {
      from: () => ({
        upload: async () => {
          if (simulateUploadError) {
            return { error: { message: 'Bucket aiml-student-photos internal failure' } };
          }
          return { error: null };
        },
        createSignedUrls: async (paths) => ({
          data: paths.map((p) => ({ path: p, signedUrl: `https://signed.example/${encodeURIComponent(p)}` })),
          error: null
        }),
        createSignedUrl: async (path) => ({
          data: { signedUrl: `https://signed.example/${encodeURIComponent(path)}` },
          error: null
        }),
        remove: async () => ({ error: null })
      })
    }
  });
}

describe('HOD Semester-Wise Tracking & Storage Privacy Suite', () => {
  before(async () => {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    resetSupabaseAdminMock();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    setupMock();
  });

  test('1. Selecting Semester 3-1 queries semester_number = 5 and accurately classifies Submitted, Pending, Not Eligible, Incomplete', async () => {
    const res = await fetch(`${baseUrl}/api/hod/semester-tracking?semesterNumber=5`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.success, true);
    assert.equal(body.semesterNumber, 5);
    assert.equal(body.semesterLabel, 'Semester 3-1');
    assert.ok(queriedSemesterNumbers.includes(5));

    // Reconciliation:
    // STD_A (4-1, sem 5 saved) -> Submitted (1)
    // STD_B (3-2, no sem 5) -> Pending (1)
    // STD_C (3-1, max=4 < 5) -> Not Yet Eligible (1)
    // STD_D (incomplete profile) -> Academic Details Pending (1)
    // STD_E (inactive) -> Excluded
    assert.equal(body.summary.totalEligibleStudents, 2);
    assert.equal(body.summary.submittedStudents, 1);
    assert.equal(body.summary.pendingStudents, 1);
    assert.equal(body.summary.submissionPercentage, 50);
    assert.equal(body.summary.notYetEligibleStudents, 1);
    assert.equal(body.summary.academicDetailsPending, 1);

    assert.equal(body.data.submitted[0].registerNumber, '23H71A6101');
    assert.equal(body.data.submitted[0].cgpa, 8.75);
    assert.equal(body.data.submitted[0].batch, '2023 Batch');
    assert.ok(body.data.submitted[0].profilePhotoUrl.includes('https://signed.example/'));
    assert.equal(body.data.submitted[0].profile_photo_path, undefined);

    assert.equal(body.data.pending[0].registerNumber, '24H71A6102');
    assert.equal(body.data.pending[0].submissionStatus, 'Pending Submission');

    assert.equal(body.data.notYetEligible[0].registerNumber, '24H71A6132');
    assert.equal(body.data.academicDetailsPending[0].registerNumber, '25H71A6104');
  });

  test('2. Selecting Semester 4-1 queries semester_number = 7 and classifies 4-1 student as Not Yet Eligible', async () => {
    const res = await fetch(`${baseUrl}/api/hod/semester-tracking?semesterNumber=7`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.semesterNumber, 7);
    assert.equal(body.semesterLabel, 'Semester 4-1');
    assert.ok(queriedSemesterNumbers.includes(7));

    // For Sem 7 (4-1), maxCompletedSem must be >= 7 (i.e. 4-2 students), so 4-1, 3-2, 3-1 active students are Not Yet Eligible
    assert.equal(body.summary.totalEligibleStudents, 0);
    assert.equal(body.summary.submittedStudents, 0);
    assert.equal(body.summary.pendingStudents, 0);
    assert.equal(body.summary.notYetEligibleStudents, 3);
    assert.equal(body.summary.academicDetailsPending, 1);
  });

  test('3. Filters, search, and pagination work correctly and enforce pageSize cap', async () => {
    const resSearch = await fetch(`${baseUrl}/api/hod/semester-tracking?semesterNumber=5&search=24H71A6102&page=1&pageSize=200`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(resSearch.status, 200);
    const body = await resSearch.json();

    assert.equal(body.pageSize, 100); // Capped at 100
    assert.equal(body.summary.totalEligibleStudents, 1);
    assert.equal(body.summary.pendingStudents, 1);
    assert.equal(body.data.pending[0].registerNumber, '24H71A6102');
  });

  test('4. Rejects non-HOD and unauthenticated access to semester-tracking and export endpoints', async () => {
    const resNoAuth = await fetch(`${baseUrl}/api/hod/semester-tracking?semesterNumber=5`);
    assert.equal(resNoAuth.status, 401);

    const resStudent = await fetch(`${baseUrl}/api/hod/semester-tracking?semesterNumber=5`, {
      headers: { Authorization: 'Bearer STUDENT_TOKEN' }
    });
    assert.equal(resStudent.status, 403);

    const resExportStudent = await fetch(`${baseUrl}/api/hod/semester-tracking/export?semesterNumber=5`, {
      headers: { Authorization: 'Bearer STUDENT_TOKEN' }
    });
    assert.equal(resExportStudent.status, 403);
  });

  test('5. Export endpoint returns sanitized dataset without storage info, passwords, or auth IDs, and prevents formula injection', async () => {
    const res = await fetch(`${baseUrl}/api/hod/semester-tracking/export?semesterNumber=5&bucket=all`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.success, true);
    assert.equal(body.count, 2);
    body.data.forEach((row) => {
      assert.equal(row.selectedSemester, 'Semester 3-1 (Sem 5)');
      assert.equal(row.user_id, undefined);
      assert.equal(row.profile_photo_path, undefined);
      assert.equal(row.profilePhotoUrl, undefined);
      assert.equal(row.password, undefined);
    });

    // Formula injection neutralization check
    assert.equal(sanitizeSpreadsheetCell('=CMD("calc")'), '\'=CMD("calc")');
    assert.equal(sanitizeSpreadsheetCell('+1+2'), '\'+1+2');
    assert.equal(sanitizeSpreadsheetCell('@SUM(A1:A2)'), '\'@SUM(A1:A2)');
  });

  test('6. Retired campaign creation endpoint returns 410 WORKFLOW_RETIRED', async () => {
    const res = await fetch(`${baseUrl}/api/hod/campaigns`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer HOD_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ title: 'Test', targetYear: 3, targetTerm: 2, targetSemester: 5 })
    });
    assert.equal(res.status, 410);
    const body = await res.json();
    assert.equal(body.code, 'WORKFLOW_RETIRED');
  });

  test('7. Photo upload errors never leak internal bucket name or storage path in user-facing error responses', async () => {
    simulateUploadError = true;
    const validJpegBase64 = 'data:image/jpeg;base64,' + Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]).toString('base64');

    const res = await fetch(`${baseUrl}/api/student/photo`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer STUDENT_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ photoData: validJpegBase64 })
    });

    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.ok(!body.error.includes('aiml-student-photos'), 'Error response leaked bucket name!');
    assert.ok(!body.error.includes(STD_A_USER), 'Error response leaked internal user storage path!');
  });
});
