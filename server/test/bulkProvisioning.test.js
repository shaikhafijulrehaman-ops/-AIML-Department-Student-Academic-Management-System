import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import app from '../src/app.js';
import { setSupabaseAdminMock, resetSupabaseAdminMock } from '../src/config/supabaseAdmin.js';
import {
  MAX_SUFFIXES_PER_PREFIX,
  suffixToIndex,
  indexToSuffix,
  generateRegisterNumberRange
} from '../src/utils/registerNumberSequence.js';
import {
  generateRegisterNumberRange as clientGenerateRange,
  suffixToIndex as clientSuffixToIndex,
  indexToSuffix as clientIndexToSuffix
} from '../../client/src/utils/registerNumberSequence.js';
import { parseBulkStudentFile } from '../src/utils/bulkFileParser.js';

// Load SheetJS from client dependencies solely to generate real binary .xlsx test fixtures
const require = createRequire(import.meta.url);
const XLSX = require('../../client/node_modules/xlsx');

let server;
let baseUrl;

const HOD_ID = '99999999-9999-4999-a999-999999999999';
const STUDENT_USER_ID = 'aaaa1111-1111-4111-a111-111111111111';
const STUDENT_PROFILE_ID = '11111111-1111-4111-a111-111111111111';
const AUTH_ONLY_USER_ID = 'bbbb2222-2222-4222-b222-222222222222';
const PROFILE_ONLY_ID = '33333333-3333-4333-a333-333333333333';
const PROTECTED_STUDENT_ID = '44444444-4444-4444-a444-444444444444';
const PROTECTED_USER_ID = 'cccc4444-4444-4444-c444-444444444444';

let mockUsers = {};
let mockUserPasswords = {};
let mockRoles = {};
let mockProfiles = {};
let mockSemesterRecords = [];
let mockCampaignAssignments = [];
let mockAuditLogs = [];
let removedPhotos = [];
let failCreateAuthForReg = new Set();
let transient429OnceForReg = new Set();
let failProfileInsertForReg = new Set();
let deletedAuthUserIds = [];

function resetMockDb() {
  removedPhotos = [];
  failCreateAuthForReg = new Set();
  transient429OnceForReg = new Set();
  failProfileInsertForReg = new Set();
  deletedAuthUserIds = [];
  mockAuditLogs = [];

  mockUsers = {
    [HOD_ID]: { id: HOD_ID, email: 'hod.aiml@mictech.ac.in', user_metadata: { role: 'hod' } },
    [STUDENT_USER_ID]: { id: STUDENT_USER_ID, email: '24h71a6101@student.aiml.mictech.ac.in', user_metadata: { register_number: '24H71A6101' } },
    [AUTH_ONLY_USER_ID]: { id: AUTH_ONLY_USER_ID, email: '24h71a6199@student.aiml.mictech.ac.in', user_metadata: { register_number: '24H71A6199' } },
    [PROTECTED_USER_ID]: { id: PROTECTED_USER_ID, email: '24h71a6150@student.aiml.mictech.ac.in', user_metadata: { register_number: '24H71A6150' } }
  };

  mockUserPasswords = {
    [STUDENT_USER_ID]: 'ExistingStrongPass#1',
    [PROTECTED_USER_ID]: 'ExistingStrongPass#2'
  };

  mockRoles = {
    [HOD_ID]: { user_id: HOD_ID, role: 'hod', is_active: true },
    [STUDENT_USER_ID]: { user_id: STUDENT_USER_ID, role: 'student', is_active: true },
    [PROTECTED_USER_ID]: { user_id: PROTECTED_USER_ID, role: 'student', is_active: true }
  };

  mockProfiles = {
    [STUDENT_PROFILE_ID]: {
      id: STUDENT_PROFILE_ID,
      user_id: STUDENT_USER_ID,
      register_number: '24H71A6101',
      full_name: 'Existing Clean Student',
      is_active: true,
      must_change_password: false,
      is_profile_completed: true,
      current_year: 2,
      current_term: 1,
      admission_year: 2025,
      profile_photo_path: `${STUDENT_USER_ID}/avatar.jpg`
    },
    [PROFILE_ONLY_ID]: {
      id: PROFILE_ONLY_ID,
      user_id: null,
      register_number: '24H71A61A0',
      full_name: null,
      is_active: true,
      must_change_password: true,
      is_profile_completed: false,
      profile_photo_path: null
    },
    [PROTECTED_STUDENT_ID]: {
      id: PROTECTED_STUDENT_ID,
      user_id: PROTECTED_USER_ID,
      register_number: '24H71A6150',
      full_name: 'Student With Academic History',
      is_active: true,
      must_change_password: false,
      is_profile_completed: true,
      current_year: 3,
      current_term: 1,
      admission_year: 2024,
      profile_photo_path: `${PROTECTED_USER_ID}/photo.png`
    }
  };

  mockSemesterRecords = [
    { id: 'sem-rec-1', student_profile_id: PROTECTED_STUDENT_ID, semester_number: 1, cumulative_cgpa: 8.65 },
    { id: 'sem-rec-2', student_profile_id: PROTECTED_STUDENT_ID, semester_number: 2, cumulative_cgpa: 8.80 }
  ];

  mockCampaignAssignments = [
    { id: 'camp-link-1', campaign_id: 'camp-1', student_profile_id: PROTECTED_STUDENT_ID, status: 'submitted' }
  ];
}

function createSupabaseMock() {
  let seq = 1;
  return {
    auth: {
      getUser: async (token) => {
        if (token === 'HOD_TOKEN') return { data: { user: mockUsers[HOD_ID] }, error: null };
        if (token === 'STUDENT_TOKEN') return { data: { user: mockUsers[STUDENT_USER_ID] }, error: null };
        if (token?.startsWith('DYNAMIC_TOKEN_')) {
          const uid = token.replace('DYNAMIC_TOKEN_', '');
          return { data: { user: mockUsers[uid] || null }, error: mockUsers[uid] ? null : { message: 'Invalid' } };
        }
        return { data: { user: null }, error: { message: 'Invalid token' } };
      },
      signInWithPassword: async ({ email, password }) => {
        const user = Object.values(mockUsers).find((u) => u.email?.toLowerCase() === String(email || '').toLowerCase());
        if (!user || mockUserPasswords[user.id] !== password) {
          return { data: null, error: { message: 'Invalid login credentials' } };
        }
        const token = `DYNAMIC_TOKEN_${user.id}`;
        return {
          data: {
            user,
            session: {
              access_token: token,
              refresh_token: `REFRESH_${user.id}`,
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              expires_in: 3600
            }
          },
          error: null
        };
      },
      admin: {
        listUsers: async () => ({
          data: { users: Object.values(mockUsers) },
          error: null
        }),
        createUser: async ({ email, password, user_metadata }) => {
          const reg = String(user_metadata?.register_number || '').toUpperCase();
          if (transient429OnceForReg.has(reg)) {
            transient429OnceForReg.delete(reg);
            return { data: null, error: { status: 429, message: 'HTTP 429 Too Many Requests' } };
          }
          if (failCreateAuthForReg.has(reg)) {
            return { data: null, error: { status: 500, message: 'Simulated Auth provider failure' } };
          }
          const existing = Object.values(mockUsers).find((u) => u.email?.toLowerCase() === email?.toLowerCase());
          if (existing) {
            return { data: null, error: { status: 422, message: 'User already registered' } };
          }
          const id = `dddd0000-0000-4000-a000-${String(seq++).padStart(12, '0')}`;
          const newUser = { id, email: email.toLowerCase(), user_metadata };
          mockUsers[id] = newUser;
          mockUserPasswords[id] = password;
          return { data: { user: newUser }, error: null };
        },
        updateUserById: async (uid, attrs) => {
          if (!mockUsers[uid]) return { data: null, error: { message: 'User not found' } };
          if (attrs?.password) mockUserPasswords[uid] = attrs.password;
          return { data: { user: mockUsers[uid] }, error: null };
        },
        deleteUser: async (uid) => {
          deletedAuthUserIds.push(uid);
          delete mockUsers[uid];
          delete mockUserPasswords[uid];
          return { data: {}, error: null };
        }
      }
    },
    storage: {
      from: () => ({
        remove: async (paths) => {
          removedPhotos.push(...(paths || []));
          return { data: paths, error: null };
        },
        createSignedUrl: async (path) => ({
          data: { signedUrl: `https://signed.local/${path}` },
          error: null
        })
      })
    },
    from: (table) => {
      const filters = {};
      const inFilters = {};
      let insertPayload = null;
      let upsertPayload = null;
      let updatePayload = null;
      let isDelete = false;

      const matchRow = (row) => {
        for (const [k, v] of Object.entries(filters)) {
          if (row[k] !== v) return false;
        }
        for (const [k, arr] of Object.entries(inFilters)) {
          if (!arr.includes(row[k])) return false;
        }
        return true;
      };

      const builder = {
        select: () => builder,
        order: () => builder,
        eq: (col, val) => {
          filters[col] = val;
          return builder;
        },
        in: (col, arr) => {
          inFilters[col] = arr;
          return builder;
        },
        insert: (row) => {
          insertPayload = row;
          if (table === 'aiml_audit_logs') {
            mockAuditLogs.push(row);
          }
          return builder;
        },
        upsert: (row) => {
          upsertPayload = row;
          if (table === 'aiml_user_roles' && row?.user_id) {
            mockRoles[row.user_id] = { ...row };
          }
          return builder;
        },
        update: (payload) => {
          updatePayload = payload;
          return builder;
        },
        delete: () => {
          isDelete = true;
          return builder;
        },
        maybeSingle: async () => builder.single(),
        single: async () => {
          if (table === 'aiml_user_roles') {
            if (filters.user_id && mockRoles[filters.user_id]) {
              const r = mockRoles[filters.user_id];
              if (filters.role && r.role !== filters.role) return { data: null, error: { message: 'Not found' } };
              if (filters.is_active !== undefined && r.is_active !== filters.is_active) return { data: null, error: { message: 'Not found' } };
              return { data: r, error: null };
            }
            return { data: null, error: { message: 'Role not found' } };
          }

          if (table === 'aiml_student_profiles') {
            if (insertPayload) {
              const reg = String(insertPayload.register_number || '').toUpperCase();
              if (failProfileInsertForReg.has(reg)) {
                return { data: null, error: { message: 'Simulated DB insert failure' } };
              }
              const duplicate = Object.values(mockProfiles).find((p) => p.register_number === reg);
              if (duplicate) {
                return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint uq_register_number' } };
              }
              const id = `eeee0000-0000-4000-a000-${String(seq++).padStart(12, '0')}`;
              const created = { id, ...insertPayload };
              mockProfiles[id] = created;
              return { data: { ...created }, error: null };
            }

            const matched = Object.values(mockProfiles).filter(matchRow);
            if (matched.length === 0) {
              return { data: null, error: { message: 'Profile not found' } };
            }
            const target = matched[0];
            if (updatePayload) {
              Object.assign(target, updatePayload);
              return { data: { ...target }, error: null };
            }
            return {
              data: {
                ...target,
                aiml_semester_records: mockSemesterRecords.filter((r) => r.student_profile_id === target.id),
                aiml_campaign_students: mockCampaignAssignments.filter((c) => c.student_profile_id === target.id)
              },
              error: null
            };
          }

          if (table === 'aiml_user_roles' && (insertPayload || upsertPayload)) {
            const p = upsertPayload || insertPayload;
            mockRoles[p.user_id] = p;
            return { data: p, error: null };
          }

          return { data: null, error: { message: 'Unsupported table' } };
        },
        then: (resolve) => {
          if (table === 'aiml_student_profiles') {
            if (isDelete) {
              for (const [k, p] of Object.entries(mockProfiles)) {
                if (matchRow(p)) delete mockProfiles[k];
              }
              return resolve({ data: null, error: null });
            }
            const matched = Object.values(mockProfiles).filter(matchRow);
            if (updatePayload) {
              matched.forEach((m) => Object.assign(m, updatePayload));
            }
            return resolve({ data: matched, error: null });
          }

          if (table === 'aiml_user_roles') {
            if (isDelete && filters.user_id) {
              delete mockRoles[filters.user_id];
              return resolve({ error: null });
            }
            if (upsertPayload) {
              mockRoles[upsertPayload.user_id] = { ...upsertPayload };
              return resolve({ data: upsertPayload, error: null });
            }
            if (insertPayload) {
              mockRoles[insertPayload.user_id] = { ...insertPayload };
              return resolve({ data: insertPayload, error: null });
            }
            const matched = Object.values(mockRoles).filter(matchRow);
            return resolve({ data: matched, error: null });
          }

          if (table === 'aiml_semester_records') {
            const matched = mockSemesterRecords.filter(matchRow);
            return resolve({ data: matched, error: null });
          }

          if (table === 'aiml_audit_logs') {
            return resolve({ data: mockAuditLogs, error: null });
          }

          return resolve({ data: [], error: null });
        }
      };
      return builder;
    }
  };
}

describe('Custom Alphanumeric Sequence & Bulk Student Account Provisioning Suite', () => {
  before(async () => {
    resetMockDb();
    setSupabaseAdminMock(createSupabaseMock());
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    resetSupabaseAdminMock();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    resetMockDb();
  });

  test('1. Exact custom sequence transitions (01-99 -> A0-Z9) across backend and client helpers', () => {
    const pairs = [
      ['01', '02'],
      ['09', '10'],
      ['98', '99'],
      ['99', 'A0'],
      ['A0', 'A1'],
      ['A8', 'A9'],
      ['A9', 'B0'],
      ['B9', 'C0'],
      ['C9', 'D0'],
      ['Y9', 'Z0']
    ];

    assert.equal(MAX_SUFFIXES_PER_PREFIX, 359);

    for (const [curr, next] of pairs) {
      const idxCurr = suffixToIndex(curr);
      const idxNext = suffixToIndex(next);
      assert.notEqual(idxCurr, null, `Expected suffix ${curr} to be valid`);
      assert.equal(idxNext, idxCurr + 1, `Expected ${curr} -> ${next}`);
      assert.equal(indexToSuffix(idxCurr), curr);
      assert.equal(indexToSuffix(idxNext), next);

      // Client helper parity
      assert.equal(clientSuffixToIndex(curr), idxCurr);
      assert.equal(clientIndexToSuffix(idxNext), next);
    }

    // Continuous multi-boundary range generation: 98 -> C9
    const rangeRes = generateRegisterNumberRange('24H71A6198', '24H71A61C9');
    assert.equal(rangeRes.success, true);
    assert.equal(rangeRes.prefix, '24H71A61');
    assert.equal(rangeRes.totalCount, 32); // 98, 99 + A0..A9 (10) + B0..B9 (10) + C0..C9 (10) = 32
    assert.equal(rangeRes.registerNumbers[0], '24H71A6198');
    assert.equal(rangeRes.registerNumbers[1], '24H71A6199');
    assert.equal(rangeRes.registerNumbers[2], '24H71A61A0');
    assert.equal(rangeRes.registerNumbers[11], '24H71A61A9');
    assert.equal(rangeRes.registerNumbers[12], '24H71A61B0');
    assert.equal(rangeRes.registerNumbers[22], '24H71A61C0');
    assert.equal(rangeRes.registerNumbers[31], '24H71A61C9');

    // Never generates 3-character suffixes like A10, B10, C10
    for (const reg of rangeRes.registerNumbers) {
      assert.equal(reg.length, 10);
      assert.ok(!/(A10|B10|C10)$/.test(reg));
    }

    // Client range matches server range 100%
    const clientRange = clientGenerateRange('24h71a6198', '24h71a61c9');
    assert.deepEqual(clientRange.registerNumbers, rangeRes.registerNumbers);
  });

  test('2. Lowercase normalization and rejection of invalid suffixes, mismatched prefixes, reversed ranges', () => {
    const norm = generateRegisterNumberRange('24h71a6101', '24h71a6105');
    assert.equal(norm.success, true);
    assert.deepEqual(norm.registerNumbers, ['24H71A6101', '24H71A6102', '24H71A6103', '24H71A6104', '24H71A6105']);

    // Invalid suffixes
    assert.equal(suffixToIndex('00'), null);
    assert.equal(suffixToIndex('AA'), null);
    assert.equal(suffixToIndex('1A'), null);
    assert.equal(suffixToIndex('A10'), null);
    assert.equal(generateRegisterNumberRange('24H71A6100', '24H71A6105').success, false);
    assert.equal(generateRegisterNumberRange('24H71A61AA', '24H71A61A9').success, false);

    // Three-char suffix mismatch (e.g. A10 against prefix 24H71A61)
    assert.equal(generateRegisterNumberRange('24H71A6198', '24H71A61A10').success, false);

    // Different prefixes
    const diffPrefix = generateRegisterNumberRange('23H71A6101', '24H71A6110');
    assert.equal(diffPrefix.success, false);
    assert.match(diffPrefix.error, /Prefix mismatch/);

    // Reversed range
    const reversed = generateRegisterNumberRange('24H71A61A0', '24H71A6198');
    assert.equal(reversed.success, false);
    assert.match(reversed.error, /Reversed/);
  });

  test('3. CSV and real XLSX file parsers validate format, detect errors, and block disguised uploads', () => {
    // Valid CSV with duplicates, whitespace, and bad entry
    const csvBuf = Buffer.from('\uFEFFregister_number\r\n24h71a6105\r\n24H71A6106\r\n24H71A6105\r\n=CMD()\r\n', 'utf8');
    const csvParsed = parseBulkStudentFile(csvBuf, 'students.csv', 'text/csv');
    assert.equal(csvParsed.success, true);
    assert.equal(csvParsed.rows.length, 4);
    assert.equal(csvParsed.rows[0].rowNumber, 2);
    assert.equal(csvParsed.rows[0].rawValue, '24h71a6105');

    // Genuine binary XLSX created via SheetJS
    const ws = XLSX.utils.aoa_to_sheet([
      ['register_number'],
      ['24H71A61B0'],
      ['24H71A61B1'],
      ['INVALID-REG']
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Students');
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const xlsxParsed = parseBulkStudentFile(xlsxBuf, 'batch.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.equal(xlsxParsed.success, true);
    assert.equal(xlsxParsed.fileType, 'xlsx');
    assert.deepEqual(
      xlsxParsed.rows.map((r) => r.rawValue),
      ['24H71A61B0', '24H71A61B1', 'INVALID-REG']
    );

    // Disguised ZIP binary uploaded as .csv -> Reject
    const fakeCsv = parseBulkStudentFile(xlsxBuf, 'fake.csv', 'text/csv');
    assert.equal(fakeCsv.success, false);

    // Disguised plain text uploaded as .xlsx -> Reject
    const fakeXlsx = parseBulkStudentFile(Buffer.from('not an xlsx'), 'fake.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.equal(fakeXlsx.success, false);
  });

  test('4. Authorization: Student role cannot access bulk provisioning or dependency APIs (HTTP 403)', async () => {
    const endpoints = [
      ['GET', '/api/hod/students/bulk/config'],
      ['POST', '/api/hod/students/bulk/preview', { mode: 'range', startRegisterNumber: '24H71A6102', endRegisterNumber: '24H71A6104' }],
      ['POST', '/api/hod/students/bulk/create', { registerNumbers: ['24H71A6102'] }],
      ['POST', '/api/hod/students/reconcile', { registerNumber: '24H71A6199' }],
      ['GET', `/api/hod/students/${PROTECTED_STUDENT_ID}/dependencies`]
    ];

    for (const [method, path, body] of endpoints) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: 'Bearer STUDENT_TOKEN',
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      assert.equal(res.status, 403, `Expected 403 for student calling ${method} ${path}`);
    }
  });

  test('5. Authoritative Preview detects Existing, Duplicate, Invalid, and Auth/Profile mismatches', async () => {
    // Range preview 24H71A6198 .. 24H71A61A2 (includes Auth-only 99 and Profile-only A0)
    const rangeRes = await fetch(`${baseUrl}/api/hod/students/bulk/preview`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer HOD_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        mode: 'range',
        startRegisterNumber: '24H71A6198',
        endRegisterNumber: '24H71A61A2'
      })
    });
    assert.equal(rangeRes.status, 200);
    const rangeJson = await rangeRes.json();
    assert.equal(rangeJson.summary.totalRequested, 5);
    assert.equal(rangeJson.summary.newAccountsCount, 3); // 98, A1, A2
    assert.equal(rangeJson.summary.inconsistentCount, 2); // 99 (auth only), A0 (profile only)

    const statusByReg = Object.fromEntries(rangeJson.items.map((i) => [i.registerNumber, i.status]));
    assert.equal(statusByReg['24H71A6199'], 'INCONSISTENT_AUTH_ONLY');
    assert.equal(statusByReg['24H71A61A0'], 'INCONSISTENT_PROFILE_ONLY');

    // CSV multipart preview with existing (01), new (02), duplicate (02), invalid (=HACK)
    const csvForm = new FormData();
    csvForm.append(
      'file',
      new Blob(['register_number\n24H71A6101\n24H71A6102\n24H71A6102\n=HACK\n'], { type: 'text/csv' }),
      'upload.csv'
    );
    const csvRes = await fetch(`${baseUrl}/api/hod/students/bulk/preview`, {
      method: 'POST',
      headers: { Authorization: 'Bearer HOD_TOKEN' },
      body: csvForm
    });
    assert.equal(csvRes.status, 200);
    const csvJson = await csvRes.json();
    assert.equal(csvJson.summary.totalRequested, 4);
    assert.equal(csvJson.summary.alreadyExistsCount, 1);
    assert.equal(csvJson.summary.newAccountsCount, 1);
    assert.equal(csvJson.summary.duplicateCount, 1);
    assert.equal(csvJson.summary.invalidCount, 1);
  });

  test('6. Bulk creation issues unique cryptographic temporary passwords, enforces onboarding flags, never leaks passwords to logs, and supports login + password change', async () => {
    const createRes = await fetch(`${baseUrl}/api/hod/students/bulk/create`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer HOD_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        registerNumbers: ['24H71A6101', '24H71A6102', '24H71A6103', '24H71A6199', '24H71A61A0'],
        cohort: { currentYear: 2, currentTerm: 1 }
      })
    });

    assert.equal(createRes.status, 200);
    const json = await createRes.json();
    assert.equal(json.summary.createdCount, 2); // Only 02 & 03 created
    assert.equal(json.summary.alreadyExistsCount, 1); // 01 skipped, password untouched
    assert.equal(json.summary.inconsistentCount, 2); // 99 & A0 skipped for reconciliation
    assert.equal(json.createdCredentials.length, 2);

    // Existing account password NOT overwritten
    assert.equal(mockUserPasswords[STUDENT_USER_ID], 'ExistingStrongPass#1');

    // Temporary passwords unique, >= 12 chars, not derived from regNo
    const passwords = json.createdCredentials.map((c) => c.temporaryPassword);
    assert.notEqual(passwords[0], passwords[1]);
    for (const cred of json.createdCredentials) {
      assert.ok(cred.temporaryPassword.length >= 12);
      assert.ok(!cred.temporaryPassword.includes(cred.registerNumber));
    }

    // No plaintext password in audit logs
    const serializedLogs = JSON.stringify(mockAuditLogs);
    for (const pwd of passwords) {
      assert.equal(serializedLogs.includes(pwd), false, 'Plaintext temporary password leaked into audit logs');
    }

    // Verify DB profile fields & batch mapping (Year 2 -> 2025)
    const p02 = Object.values(mockProfiles).find((p) => p.register_number === '24H71A6102');
    assert.equal(p02.is_active, true);
    assert.equal(p02.must_change_password, true);
    assert.equal(p02.is_profile_completed, false);
    assert.equal(p02.current_year, 2);
    assert.equal(p02.current_term, 1);
    assert.equal(p02.admission_year, 2025);
    assert.equal(mockRoles[p02.user_id]?.role, 'student');

    // Newly created student can log in with issued temporary password & is gated until password change
    const cred02 = json.createdCredentials.find((c) => c.registerNumber === '24H71A6102');
    const loginRes = await fetch(`${baseUrl}/api/auth/student-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        registerNumber: '24H71A6102',
        password: cred02.temporaryPassword
      })
    });
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    assert.equal(loginJson.mustChangePassword, true);

    // Blocked before changing password
    const blockedRes = await fetch(`${baseUrl}/api/student/dashboard`, {
      headers: { Authorization: `Bearer ${loginJson.token}` }
    });
    assert.equal(blockedRes.status, 403);

    // Student changes initial password cleanly
    const changeRes = await fetch(`${baseUrl}/api/student/change-initial-password`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${loginJson.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ newPassword: 'StudentNewStrongPass#2026' })
    });
    assert.equal(changeRes.status, 200);
    const updatedP02 = Object.values(mockProfiles).find((p) => p.register_number === '24H71A6102');
    assert.equal(updatedP02.must_change_password, false);
  });

  test('7. Partial failures, HTTP 429 retry recovery, compensating rollback, interrupted retry & concurrent duplicate safety', async () => {
    // 24H71A6110: transient 429 once -> retries and succeeds
    // 24H71A6111: Auth create fails -> FAILED
    // 24H71A6112: Profile insert fails -> Auth user created by this op rolled back; pre-existing users untouched
    transient429OnceForReg.add('24H71A6110');
    failCreateAuthForReg.add('24H71A6111');
    failProfileInsertForReg.add('24H71A6112');

    const res1 = await fetch(`${baseUrl}/api/hod/students/bulk/create`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer HOD_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        registerNumbers: ['24H71A6110', '24H71A6111', '24H71A6112']
      })
    });
    assert.equal(res1.status, 200);
    const j1 = await res1.json();
    assert.equal(j1.partialSuccess, true);
    assert.equal(j1.summary.createdCount, 1); // 6110 recovered from 429
    assert.equal(j1.summary.failedCount, 2); // 6111 and 6112

    // Verify 6112 orphaned Auth user was rolled back and NO unrelated user was deleted
    assert.equal(deletedAuthUserIds.length, 1);
    assert.ok(mockUsers[STUDENT_USER_ID]);
    assert.ok(mockUsers[AUTH_ONLY_USER_ID]);

    // Clear simulated failures and resume/retry whole list (simulating interrupted batch retry)
    failCreateAuthForReg.clear();
    failProfileInsertForReg.clear();

    const retryRes = await fetch(`${baseUrl}/api/hod/students/bulk/create`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer HOD_TOKEN',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        registerNumbers: ['24H71A6110', '24H71A6111', '24H71A6112']
      })
    });
    assert.equal(retryRes.status, 200);
    const jRetry = await retryRes.json();
    // 6110 must NOT duplicate or issue another password; 6111 and 6112 succeed now!
    assert.equal(jRetry.summary.alreadyExistsCount, 1);
    assert.equal(jRetry.summary.createdCount, 2);
    assert.equal(jRetry.createdCredentials.length, 2);

    // Concurrent duplicate requests for 24H71A6120 -> exactly 1 created, zero crashes/duplicates
    const [c1, c2] = await Promise.all([
      fetch(`${baseUrl}/api/hod/students/bulk/create`, {
        method: 'POST',
        headers: { Authorization: 'Bearer HOD_TOKEN', 'Content-Type': 'application/json' },
        body: JSON.stringify({ registerNumbers: ['24H71A6120'] })
      }).then((r) => r.json()),
      fetch(`${baseUrl}/api/hod/students/bulk/create`, {
        method: 'POST',
        headers: { Authorization: 'Bearer HOD_TOKEN', 'Content-Type': 'application/json' },
        body: JSON.stringify({ registerNumbers: ['24H71A6120'] })
      }).then((r) => r.json())
    ]);
    const totalCreatedConcurrent = (c1.summary?.createdCount || 0) + (c2.summary?.createdCount || 0);
    assert.equal(totalCreatedConcurrent, 1);
    assert.equal(
      Object.values(mockProfiles).filter((p) => p.register_number === '24H71A6120').length,
      1
    );
  });

  test('8. Reconciliation, Deactivation/Reactivation, Dependency Pre-Check, and Safe Deletion Safeguards', async () => {
    // 1. Reconcile Auth-only record 24H71A6199 -> creates profile without touching existing Auth user
    const recRes = await fetch(`${baseUrl}/api/hod/students/reconcile`, {
      method: 'POST',
      headers: { Authorization: 'Bearer HOD_TOKEN', 'Content-Type': 'application/json' },
      body: JSON.stringify({ registerNumber: '24H71A6199' })
    });
    assert.equal(recRes.status, 200);
    const recJson = await recRes.json();
    assert.equal(recJson.resolution, 'CREATED_MISSING_PROFILE');
    const recProfile = Object.values(mockProfiles).find((p) => p.register_number === '24H71A6199');
    assert.equal(recProfile.user_id, AUTH_ONLY_USER_ID);

    // 2. Dependencies endpoint reports semester records, campaign relationships, and photo status
    const depRes = await fetch(`${baseUrl}/api/hod/students/${PROTECTED_STUDENT_ID}/dependencies`, {
      headers: { Authorization: 'Bearer HOD_TOKEN' }
    });
    assert.equal(depRes.status, 200);
    const depJson = await depRes.json();
    assert.equal(depJson.data.semesterRecordCount, 2);
    assert.equal(depJson.data.campaignAssignmentCount, 1);
    assert.equal(depJson.data.hasProfilePhoto, true);
    assert.equal(depJson.data.canDeletePermanently, false);

    // 3. Permanent deletion blocked when historical academic records exist
    const blockedDel = await fetch(`${baseUrl}/api/hod/students/${PROTECTED_STUDENT_ID}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer HOD_TOKEN', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmationRegisterNumber: '24H71A6150' })
    });
    assert.equal(blockedDel.status, 400);
    assert.equal(mockSemesterRecords.length, 2); // Academic history remains 100% intact

    // 4. Deactivate protected student -> blocks login, preserves academic records, then Reactivate -> restores login
    const deactRes = await fetch(`${baseUrl}/api/hod/students/${PROTECTED_STUDENT_ID}/status`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer HOD_TOKEN', 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: false })
    });
    assert.equal(deactRes.status, 200);
    assert.equal(mockProfiles[PROTECTED_STUDENT_ID].is_active, false);

    const deactivatedLogin = await fetch(`${baseUrl}/api/auth/student-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ registerNumber: '24H71A6150', password: 'ExistingStrongPass#2' })
    });
    assert.equal(deactivatedLogin.status, 403);

    const reactRes = await fetch(`${baseUrl}/api/hod/students/${PROTECTED_STUDENT_ID}/status`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer HOD_TOKEN', 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: true })
    });
    assert.equal(reactRes.status, 200);

    const reactivatedLogin = await fetch(`${baseUrl}/api/auth/student-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ registerNumber: '24H71A6150', password: 'ExistingStrongPass#2' })
    });
    assert.equal(reactivatedLogin.status, 200);

    // 5. Safe permanent deletion when 0 semester records & 0 campaign links (24H71A6101)
    const delSafe = await fetch(`${baseUrl}/api/hod/students/${STUDENT_PROFILE_ID}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer HOD_TOKEN', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmationRegisterNumber: '24H71A6101' })
    });
    assert.equal(delSafe.status, 200);
    assert.equal(mockProfiles[STUDENT_PROFILE_ID], undefined);
    assert.equal(mockUsers[STUDENT_USER_ID], undefined);
    assert.ok(removedPhotos.includes(`${STUDENT_USER_ID}/avatar.jpg`));
  });
});
