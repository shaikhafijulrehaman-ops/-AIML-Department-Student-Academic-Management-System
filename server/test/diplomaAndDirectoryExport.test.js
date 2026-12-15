import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from '../src/app.js';
import { setSupabaseAdminMock, resetSupabaseAdminMock } from '../src/config/supabaseAdmin.js';
import {
  isDiplomaStudent,
  getMinApplicableSem,
  isSemesterApplicable,
  getStudentEligibleSemesters,
  getSemesterCgpaDisplay,
  getSemesterUpdateStatus,
  getStudentLatestAcademics,
  getQualificationLabel
} from '../../client/src/utils/academicStatusUtils.js';
import { sanitizeSpreadsheetCell, generateReportNaming } from '../../client/src/utils/reportExporter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

let server;
let baseUrl;

const HOD_USER_ID = '99999999-9999-4999-a999-999999999999';
const DIPLOMA_USER_ID = 'd1d11111-1111-4111-a111-111111111111';
const DIPLOMA_PROFILE_ID = 'p1d11111-1111-4111-a111-111111111111';
const INTER_USER_ID = 'a1a12222-2222-4222-a222-222222222222';
const INTER_PROFILE_ID = 'p2a12222-2222-4222-a222-222222222222';
const PENDING_PROFILE_ID = 'p3p13333-3333-4333-a333-333333333333';
const YR4_PROFILE_ID = 'p4y14444-4444-4444-a444-444444444444';

let profilesStore = [];
let recordsStore = [];

function resetSampleData() {
  profilesStore = [
    {
      // Diploma lateral-entry 3rd Year (3-1), Mangalagiri, Completed
      id: DIPLOMA_PROFILE_ID,
      user_id: DIPLOMA_USER_ID,
      register_number: '24H75A6101',
      full_name: 'Kiran Diploma Lateral',
      email: 'kiran@mictech.ac.in',
      phone_number: '9988776601',
      location: 'Mangalagiri',
      current_year: 3,
      current_term: 1,
      admission_year: 2024,
      qualification_type: 'diploma',
      ssc_percentage: 88.5,
      intermediate_percentage: 86.2,
      has_backlogs: false,
      backlog_count: 0,
      profile_photo_path: `${DIPLOMA_USER_ID}/avatar.jpg`,
      is_active: true,
      must_change_password: false,
      is_profile_completed: true,
      updated_at: '2026-12-01T10:00:00.000Z'
    },
    {
      // Regular Intermediate 3rd Year (3-1), Mangalagiri, Completed
      id: INTER_PROFILE_ID,
      user_id: INTER_USER_ID,
      register_number: '24H71A6150',
      full_name: 'Ramesh Intermediate',
      email: 'ramesh@mictech.ac.in',
      phone_number: '9988776602',
      location: 'Mangalagiri',
      current_year: 3,
      current_term: 1,
      admission_year: 2024,
      qualification_type: 'intermediate',
      ssc_percentage: 92.0,
      intermediate_percentage: 89.4,
      has_backlogs: true,
      backlog_count: 1,
      profile_photo_path: `${INTER_USER_ID}/avatar.jpg`,
      is_active: true,
      must_change_password: false,
      is_profile_completed: true,
      updated_at: '2026-12-01T10:00:00.000Z'
    },
    {
      // Incomplete Profile 3rd Year (2024 Batch), Mangalagiri
      id: PENDING_PROFILE_ID,
      user_id: 'bbbb3333-3333-4333-a333-333333333333',
      register_number: '24H71A6199',
      full_name: null,
      email: null,
      phone_number: null,
      location: 'Mangalagiri',
      current_year: 3,
      current_term: 1,
      admission_year: 2024,
      qualification_type: null,
      ssc_percentage: null,
      intermediate_percentage: null,
      has_backlogs: null,
      backlog_count: null,
      profile_photo_path: null,
      is_active: true,
      must_change_password: true,
      is_profile_completed: false,
      updated_at: '2026-12-01T10:00:00.000Z'
    },
    {
      // Completed 4th Year (2023 Batch), Vijayawada
      id: YR4_PROFILE_ID,
      user_id: 'cccc4444-4444-4444-a444-444444444444',
      register_number: '23H71A6105',
      full_name: 'Sita Fourth Year',
      email: 'sita@mictech.ac.in',
      phone_number: '9988776604',
      location: 'Vijayawada',
      current_year: 4,
      current_term: 1,
      admission_year: 2023,
      qualification_type: 'intermediate',
      ssc_percentage: 95.0,
      intermediate_percentage: 91.5,
      has_backlogs: false,
      backlog_count: 0,
      profile_photo_path: null,
      is_active: true,
      must_change_password: false,
      is_profile_completed: true,
      updated_at: '2026-12-01T10:00:00.000Z'
    }
  ];

  recordsStore = [
    // Diploma student has Sem 3 (2-1) and Sem 4 (2-2), NO Sem 1 or 2
    {
      id: 'rec-dip-3',
      student_profile_id: DIPLOMA_PROFILE_ID,
      semester_number: 3,
      cumulative_cgpa: 8.45,
      updated_at: '2026-12-02T10:00:00.000Z'
    },
    // Intermediate Year 3 student has Sem 1 and Sem 2
    {
      id: 'rec-int-1',
      student_profile_id: INTER_PROFILE_ID,
      semester_number: 1,
      cumulative_cgpa: 7.9,
      updated_at: '2026-12-02T10:00:00.000Z'
    },
    {
      id: 'rec-int-2',
      student_profile_id: INTER_PROFILE_ID,
      semester_number: 2,
      cumulative_cgpa: 8.15,
      updated_at: '2026-12-02T10:00:00.000Z'
    },
    // Year 4 student has Sem 1, 3, 5
    {
      id: 'rec-yr4-1',
      student_profile_id: YR4_PROFILE_ID,
      semester_number: 1,
      cumulative_cgpa: 8.6,
      updated_at: '2026-12-02T10:00:00.000Z'
    },
    {
      id: 'rec-yr4-3',
      student_profile_id: YR4_PROFILE_ID,
      semester_number: 3,
      cumulative_cgpa: 8.85,
      updated_at: '2026-12-02T10:00:00.000Z'
    }
  ];
}

function attachRecords(profiles) {
  return profiles.map((p) => ({
    ...p,
    aiml_semester_records: recordsStore.filter((r) => r.student_profile_id === p.id)
  }));
}

function setupMock() {
  resetSampleData();
  setSupabaseAdminMock({
    auth: {
      getUser: async (token) => {
        if (token === 'HOD_TOKEN') return { data: { user: { id: HOD_USER_ID } }, error: null };
        if (token === 'DIPLOMA_TOKEN') return { data: { user: { id: DIPLOMA_USER_ID } }, error: null };
        if (token === 'INTER_TOKEN') return { data: { user: { id: INTER_USER_ID } }, error: null };
        return { data: { user: null }, error: { message: 'Invalid token' } };
      },
      admin: {}
    },
    from: (table) => {
      const filters = {};
      const ilikeFilters = {};
      let isNullCol = null;
      let wantSingle = false;

      const builder = {
        select: () => builder,
        eq: (col, val) => {
          filters[col] = val;
          return builder;
        },
        ilike: (col, val) => {
          ilikeFilters[col] = val;
          return builder;
        },
        is: (col, val) => {
          if (val === null) isNullCol = col;
          return builder;
        },
        order: () => builder,
        limit: () => builder,
        update: (patch) => ({
          eq: (col, val) => ({
            select: () => ({
              single: async () => {
                if (table === 'aiml_student_profiles') {
                  const idx = profilesStore.findIndex((p) => p[col] === val);
                  if (idx !== -1) {
                    profilesStore[idx] = { ...profilesStore[idx], ...patch };
                    return { data: profilesStore[idx], error: null };
                  }
                }
                return { data: null, error: null };
              }
            }),
            then: (resolve) => {
              if (table === 'aiml_student_profiles') {
                const idx = profilesStore.findIndex((p) => p[col] === val);
                if (idx !== -1) profilesStore[idx] = { ...profilesStore[idx], ...patch };
              }
              resolve({ error: null });
            }
          })
        }),
        insert: async () => ({ data: null, error: null }),
        upsert: (payload) => {
          const rows = Array.isArray(payload) ? payload : [payload];
          const saved = rows.map((row) => {
            const existingIdx = recordsStore.findIndex(
              (r) =>
                r.student_profile_id === row.student_profile_id &&
                Number(r.semester_number) === Number(row.semester_number)
            );
            if (existingIdx !== -1) {
              recordsStore[existingIdx] = { ...recordsStore[existingIdx], ...row };
              return recordsStore[existingIdx];
            }
            const inserted = { id: `rec-${Date.now()}-${row.semester_number}`, ...row };
            recordsStore.push(inserted);
            return inserted;
          });
          return {
            select: () => ({
              single: async () => ({ data: saved[0], error: null }),
              then: (resolve) => resolve({ data: saved, error: null })
            }),
            then: (resolve) => resolve({ data: saved, error: null })
          };
        },
        maybeSingle: async () => {
          wantSingle = true;
          return builder._execSingle();
        },
        single: async () => {
          wantSingle = true;
          return builder._execSingle();
        },
        _execSingle: async () => {
          if (table === 'aiml_user_roles') {
            if (filters.user_id === HOD_USER_ID) return { data: { role: 'hod', is_active: true }, error: null };
            if (filters.user_id === DIPLOMA_USER_ID || filters.user_id === INTER_USER_ID) {
              return { data: { role: 'student', is_active: true }, error: null };
            }
            return { data: null, error: null };
          }
          if (table === 'aiml_student_profiles') {
            const found = profilesStore.find((p) =>
              Object.entries(filters).every(([k, v]) => p[k] === v)
            );
            return { data: found ? attachRecords([found])[0] : null, error: found ? null : { message: 'Not found' } };
          }
          if (table === 'aiml_semester_records') {
            const found = recordsStore.find((r) =>
              Object.entries(filters).every(([k, v]) => r[k] === v)
            );
            return { data: found || null, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve) => {
          if (table === 'aiml_student_profiles') {
            const rows = profilesStore.filter((p) => {
              if (!Object.entries(filters).every(([k, v]) => p[k] === v)) return false;
              if (isNullCol && p[isNullCol] !== null) return false;
              for (const [col, pat] of Object.entries(ilikeFilters)) {
                const needle = String(pat).replace(/%/g, '').toLowerCase();
                if (!String(p[col] || '').toLowerCase().includes(needle)) return false;
              }
              return true;
            });
            resolve({ data: attachRecords(rows), error: null });
            return;
          }
          if (table === 'aiml_semester_records') {
            const rows = recordsStore.filter((r) =>
              Object.entries(filters).every(([k, v]) => r[k] === v)
            );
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
        createSignedUrls: async (paths) => ({
          data: paths.map((p) => ({ path: p, signedUrl: `https://signed.example/${p}` })),
          error: null
        }),
        createSignedUrl: async (p) => ({
          data: { signedUrl: `https://signed.example/${p}` },
          error: null
        })
      })
    }
  });
}

describe('Diploma Lateral Entry, Filtered Directory Export & UXI Branding Suite', () => {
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

  test('1. Frontend lateral-entry utility excludes ONLY Sem 1-1 & 1-2 for Diploma while preserving Sem 2-1+ and Intermediate rules', () => {
    const diplomaStudent = {
      interType: 'diploma',
      currentYear: 3,
      currentTerm: 1,
      semesterRecords: [
        { semesterNumber: 1, cgpa: 9.9, status: 'Updated' }, // hypothetical stale row must be ignored
        { semesterNumber: 3, cgpa: 8.45, status: 'Updated' }
      ]
    };
    const interStudent = {
      interType: 'intermediate',
      currentYear: 3,
      currentTerm: 1,
      semesterRecords: [
        { semesterNumber: 1, cgpa: 7.9, status: 'Updated' }
      ]
    };

    assert.equal(isDiplomaStudent(diplomaStudent), true);
    assert.equal(getQualificationLabel(diplomaStudent), 'Diploma / Polytechnic');
    assert.equal(getMinApplicableSem(diplomaStudent), 3);
    assert.equal(isSemesterApplicable(diplomaStudent, 1), false);
    assert.equal(isSemesterApplicable(diplomaStudent, 2), false);
    assert.equal(isSemesterApplicable(diplomaStudent, 3), true);
    assert.equal(isSemesterApplicable(diplomaStudent, 4), true);

    assert.deepEqual(
      getStudentEligibleSemesters(diplomaStudent).map((s) => s.semNumber),
      [3, 4]
    );
    assert.equal(getSemesterUpdateStatus(diplomaStudent, 1).status, 'Not Applicable – Lateral Entry');
    assert.equal(getSemesterUpdateStatus(diplomaStudent, 2).status, 'Not Applicable – Lateral Entry');
    assert.equal(getSemesterCgpaDisplay(diplomaStudent, 1).isLateralEntryExcluded, true);
    assert.equal(getSemesterCgpaDisplay(diplomaStudent, 1).display, '—');
    assert.equal(getSemesterUpdateStatus(diplomaStudent, 3).status, 'Submitted');
    assert.equal(getSemesterUpdateStatus(diplomaStudent, 4).status, 'Pending Submission');

    const diplomaLatest = getStudentLatestAcademics(diplomaStudent);
    assert.equal(diplomaLatest.latestSemesterNumber, 3);
    assert.equal(diplomaLatest.latestCgpa, 8.45);

    const diplomaOnlySem1 = {
      interType: 'diploma',
      currentYear: 3,
      currentTerm: 1,
      semesterRecords: [{ semesterNumber: 1, cgpa: 9.5, status: 'Updated' }]
    };
    const dipNoApplicable = getStudentLatestAcademics(diplomaOnlySem1);
    assert.equal(dipNoApplicable.latestSemesterNumber, null);
    assert.equal(dipNoApplicable.latestCgpa, null);
    assert.equal(dipNoApplicable.displayCgpa, 'Not Provided');

    // Intermediate retains Sem 1..4
    assert.equal(isDiplomaStudent(interStudent), false);
    assert.equal(getMinApplicableSem(interStudent), 1);
    assert.deepEqual(
      getStudentEligibleSemesters(interStudent).map((s) => s.semNumber),
      [1, 2, 3, 4]
    );
  });

  test('2. Backend API rejects Sem 1 & 2 CGPA submissions for Diploma students while allowing Sem 3+ and Intermediate students', async () => {
    // Diploma student tries to submit Sem 1 via API manipulation -> HTTP 400
    const resSem1 = await fetch(`${baseUrl}/api/student/records`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer DIPLOMA_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ semesterNumber: 1, cumulativeCgpa: 8.5 })
    });
    assert.equal(resSem1.status, 400);
    const bodySem1 = await resSem1.json();
    assert.match(bodySem1.error, /not applicable for Diploma/i);

    // Diploma student tries to submit Sem 2 via API manipulation -> HTTP 400
    const resSem2 = await fetch(`${baseUrl}/api/student/records`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer DIPLOMA_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ semesterNumber: 2, cumulativeCgpa: 8.5 })
    });
    assert.equal(resSem2.status, 400);

    // Diploma student submits Sem 4 (2-2) -> Succeeds (maxCompletedSem for 3-1 is 4)
    const resSem4 = await fetch(`${baseUrl}/api/student/records`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer DIPLOMA_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ semesterNumber: 4, cumulativeCgpa: 8.65 })
    });
    assert.ok(resSem4.status === 200 || resSem4.status === 201);
    const bodySem4 = await resSem4.json();
    assert.equal(bodySem4.success, true);

    // Intermediate student can still submit Sem 3 normally
    const resInterSem3 = await fetch(`${baseUrl}/api/student/records`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer INTER_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ semesterNumber: 3, cumulativeCgpa: 8.2 })
    });
    assert.ok(resInterSem3.status === 200 || resInterSem3.status === 201);
  });

  test('3. HOD Semester Tracking & Analytics exclude Diploma Sem 1 & 2 from pending counts', async () => {
    // Semester 1 tracking: Diploma student (Year 3-1) is NOT counted as pending or eligible; placed in notYetEligible with Not Applicable label
    const resSem1 = await fetch(`${baseUrl}/api/hod/semester-tracking?semesterNumber=1`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(resSem1.status, 200);
    const bodySem1 = await resSem1.json();

    assert.equal(
      bodySem1.data.pending.some((s) => s.id === DIPLOMA_PROFILE_ID),
      false,
      'Diploma student must never appear in Sem 1 Pending list'
    );
    const dipNotElig = bodySem1.data.notYetEligible.find((s) => s.id === DIPLOMA_PROFILE_ID);
    assert.ok(dipNotElig, 'Diploma student appears under non-applicable / notYetEligible for Sem 1');
    assert.equal(dipNotElig.submissionStatus, 'Not Applicable – Lateral Entry');

    // Semester 3 tracking: Diploma student IS eligible and appears in Submitted list
    const resSem3 = await fetch(`${baseUrl}/api/hod/semester-tracking?semesterNumber=3`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(resSem3.status, 200);
    const bodySem3 = await resSem3.json();
    assert.equal(
      bodySem3.data.submitted.some((s) => s.id === DIPLOMA_PROFILE_ID),
      true,
      'Diploma student must be included normally in Sem 3 tracking'
    );

    // Analytics: Diploma student contributes only 2 eligible slots (Sem 3 & 4), excluding Sem 1 & 2 from pending counts
    // Total across active completed students: Diploma(2) + Inter(4) + Yr4(6) = 12 eligible slots, 5 submitted, 7 pending
    const resAnalytics = await fetch(`${baseUrl}/api/hod/analytics`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(resAnalytics.status, 200);
    const analyticsBody = await resAnalytics.json();
    assert.deepEqual(analyticsBody.data.semesterCompliance, {
      eligibleSlots: 12,
      submittedSlots: 5,
      pendingSlots: 7
    });
  });

  test('4. HOD Directory Export applies exact filters across all scenarios and matches Directory Register Numbers without images or auth fields', async () => {
    // Scenario A: No filters + pagination proof -> returns all 4 profiles across pages without photo/auth leaks
    const resAll = await fetch(`${baseUrl}/api/hod/students/export`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(resAll.status, 200);
    const allBody = await resAll.json();
    assert.equal(allBody.count, 4);

    // Also test paginated GET /api/hod/students?limit=2 vs export (export must return ALL matching rows, not page 1 only)
    const resPaged = await fetch(`${baseUrl}/api/hod/students?completion=completed&page=1&limit=1`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    const pagedBody = await resPaged.json();
    assert.equal(pagedBody.count, 1);

    // Scenario B: Completed profile filter -> excludes PENDING_PROFILE_ID ('24H71A6199')
    const resCompleted = await fetch(`${baseUrl}/api/hod/students/export?completion=completed`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    const completedBody = await resCompleted.json();
    assert.equal(completedBody.count, 3);
    assert.equal(completedBody.data.some((r) => r.registerNumber === '24H71A6199'), false);

    // Scenario C + D: Multiple filters (Completed + Year 3 + Batch 2024 + Location Mangalagiri)
    const resMulti = await fetch(
      `${baseUrl}/api/hod/students/export?completion=completed&year=3&batch=2024&location=Mangalagiri`,
      { headers: { Authorization: 'Bearer HOD_TOKEN' } }
    );
    const multiBody = await resMulti.json();
    assert.deepEqual(
      multiBody.data.map((r) => r.registerNumber).sort(),
      ['24H71A6150', '24H75A6101']
    );

    // Verify exact match against GET /api/hod/students with identical filters
    const resDirMatch = await fetch(
      `${baseUrl}/api/hod/students?completion=completed&year=3&batch=2024&location=Mangalagiri`,
      { headers: { Authorization: 'Bearer HOD_TOKEN' } }
    );
    const dirBody = await resDirMatch.json();
    assert.deepEqual(
      multiBody.data.map((r) => r.registerNumber).sort(),
      dirBody.students.map((s) => s.register_number).sort()
    );

    // Scenario E: Search by Register Number and Name
    const resRegSearch = await fetch(`${baseUrl}/api/hod/students/export?searchRegNo=24H75A6101`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    const regSearchBody = await resRegSearch.json();
    assert.equal(regSearchBody.count, 1);
    assert.equal(regSearchBody.data[0].registerNumber, '24H75A6101');
    assert.equal(regSearchBody.data[0].sem1, 'Not Applicable – Lateral Entry');
    assert.equal(regSearchBody.data[0].sem2, 'Not Applicable – Lateral Entry');
    assert.equal(regSearchBody.data[0].sem3, 8.45);
    assert.equal(regSearchBody.data[0].latestCgpa, 8.45);

    const resNameSearch = await fetch(`${baseUrl}/api/hod/students/export?searchName=Sita`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    const nameSearchBody = await resNameSearch.json();
    assert.equal(nameSearchBody.count, 1);
    assert.equal(nameSearchBody.data[0].registerNumber, '23H71A6105');

    // Privacy & Zero Image Assertion across all exported rows
    for (const row of allBody.data) {
      const keys = Object.keys(row);
      assert.equal(keys.includes('profile_photo_path'), false);
      assert.equal(keys.includes('profile_photo_url'), false);
      assert.equal(keys.includes('profilePhoto'), false);
      assert.equal(keys.includes('user_id'), false);
      assert.equal(keys.includes('email'), false);
      assert.equal(keys.includes('phone_number'), false);
      assert.equal(JSON.stringify(row).includes('signed.example'), false);
      assert.equal(JSON.stringify(row).includes('avatar.jpg'), false);
    }
  });

  test('5. Spreadsheet formula injection sanitization and filtered report naming work safely', () => {
    assert.equal(sanitizeSpreadsheetCell('=HYPERLINK("http://evil")'), "'=HYPERLINK(\"http://evil\")");
    assert.equal(sanitizeSpreadsheetCell('+CMD|calc'), "'+CMD|calc");
    assert.equal(sanitizeSpreadsheetCell('-1+1'), "'-1+1");
    assert.equal(sanitizeSpreadsheetCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
    assert.equal(sanitizeSpreadsheetCell(8.45), 8.45);

    const naming = generateReportNaming({
      type: 'filtered_directory',
      appliedFilters: {
        status: 'Profile Completed',
        year: '3rd Year',
        batch: '2024 Batch',
        location: 'Mangalagiri'
      }
    });
    assert.match(naming.filtersDescription, /Status: Profile Completed/);
    assert.match(naming.filtersDescription, /Year: 3rd Year/);
    assert.match(naming.filtersDescription, /Batch: 2024 Batch/);
    assert.match(naming.filtersDescription, /Location: Mangalagiri/);
  });

  test('6. Student Login Page includes UXI Tech branding asset & https://uxitech.in link without HOD info card', () => {
    const logoPath = path.join(ROOT_DIR, 'client/public/assets/branding/uxi-logo.jpeg');
    assert.equal(fs.existsSync(logoPath), true, 'UXI logo asset must exist in client/public/assets/branding/');

    const loginSource = fs.readFileSync(
      path.join(ROOT_DIR, 'client/src/pages/student/StudentLoginPage.jsx'),
      'utf8'
    );
    assert.match(loginSource, /\/assets\/branding\/uxi-logo\.jpeg/);
    assert.match(loginSource, /rounded-full/);
    assert.match(loginSource, /UXITECH/);
    assert.match(loginSource, /https:\/\/uxitech\.in/);
    assert.match(loginSource, /target="_blank"/);
    assert.match(loginSource, /rel="noopener noreferrer"/);

    // Ensure previously removed department info box was NOT reintroduced
    assert.equal(loginSource.includes('Use the login credentials provided by the department'), false);
    assert.equal(loginSource.includes('Student accounts are created by the HOD'), false);
  });
});
