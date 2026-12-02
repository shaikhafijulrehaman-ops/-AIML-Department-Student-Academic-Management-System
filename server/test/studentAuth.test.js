import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import app from '../src/app.js';
import { setSupabaseAdminMock, resetSupabaseAdminMock } from '../src/config/supabaseAdmin.js';
import {
  validateProfilePhoto,
  MAX_PHOTO_SIZE_BYTES,
  PHOTO_SIZE_EXCEEDED_ERROR
} from '../../client/src/utils/imageCompression.js';

let server;
let baseUrl;

// Sample Valid UUIDs
const PROFILE_ID_A = '11111111-1111-4111-a111-111111111111';
const PROFILE_ID_B = '22222222-2222-4222-a222-222222222222';
const PROFILE_ID_INACTIVE = '33333333-3333-4333-a333-333333333333';
const PROFILE_ID_COMPLETED = '44444444-4444-4444-a444-444444444444';
const PROFILE_ID_READY = '55555555-5555-4555-a555-555555555555';

const USER_ID_A = 'aaaa1111-1111-4111-a111-111111111111';
const USER_ID_B = 'bbbb2222-2222-4222-a222-222222222222';
const USER_ID_INACTIVE = 'cccc3333-3333-4333-a333-333333333333';
const USER_ID_COMPLETED = 'dddd4444-4444-4444-a444-444444444444';
const USER_ID_READY = 'eeee5555-5555-4555-a555-555555555555';

// Mock DB State
let mockProfiles = {};
let mockSemesterRecords = {};
let dbUpdateShouldFail = false;
let authUpdateShouldFail = false;
let authUpdateErrorMessage = 'Password too weak';
let lastAdminUpdateCall = null;

function initializeMockData() {
  dbUpdateShouldFail = false;
  authUpdateShouldFail = false;
  authUpdateErrorMessage = 'Password too weak';
  lastAdminUpdateCall = null;
  mockSemesterRecords = {};

  mockProfiles = {
    [PROFILE_ID_A]: {
      id: PROFILE_ID_A,
      user_id: USER_ID_A,
      register_number: '21B91A5401',
      full_name: null,
      email: null,
      phone_number: null,
      location: null,
      current_year: null,
      current_term: null,
      qualification_type: null,
      ssc_percentage: null,
      intermediate_percentage: null,
      profile_photo_path: null,
      is_active: true,
      must_change_password: true,
      is_profile_completed: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    },
    [PROFILE_ID_B]: {
      id: PROFILE_ID_B,
      user_id: USER_ID_B,
      register_number: '21B91A5402',
      full_name: 'Student B',
      email: 'student.b@mictech.ac.in',
      phone_number: '9876543211',
      location: 'Guntur',
      current_year: 2,
      current_term: 2,
      qualification_type: 'intermediate',
      ssc_percentage: 82.0,
      intermediate_percentage: 80.0,
      profile_photo_path: null,
      is_active: true,
      has_backlogs: false,
      backlog_count: 0,
      must_change_password: false,
      is_profile_completed: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    },
    [PROFILE_ID_INACTIVE]: {
      id: PROFILE_ID_INACTIVE,
      user_id: USER_ID_INACTIVE,
      register_number: '21B91A5403',
      full_name: 'Inactive Student',
      email: 'inactive@mictech.ac.in',
      is_active: false,
      must_change_password: true,
      is_profile_completed: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    },
    [PROFILE_ID_COMPLETED]: {
      id: PROFILE_ID_COMPLETED,
      user_id: USER_ID_COMPLETED,
      register_number: '21B91A5404',
      full_name: 'Completed Student',
      email: 'completed@mictech.ac.in',
      phone_number: '9876543210',
      location: 'Vijayawada',
      current_year: 3,
      current_term: 1, // Max completed semester = ((3-1)*2) + 1 - 1 = 4
      qualification_type: 'intermediate',
      ssc_percentage: 88.5,
      intermediate_percentage: 85.0,
      profile_photo_path: `${USER_ID_COMPLETED}/avatar.png`,
      is_active: true,
      has_backlogs: false,
      backlog_count: 0,
      must_change_password: false,
      is_profile_completed: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    },
    [PROFILE_ID_READY]: {
      id: PROFILE_ID_READY,
      user_id: USER_ID_READY,
      register_number: '21B91A5405',
      full_name: 'Ready Student',
      email: 'ready@mictech.ac.in',
      phone_number: '9988776655',
      location: 'Vijayawada',
      current_year: 3,
      current_term: 1,
      qualification_type: 'intermediate',
      ssc_percentage: 90.0,
      intermediate_percentage: 89.0,
      profile_photo_path: null,
      is_active: true,
      has_backlogs: false,
      backlog_count: 0,
      must_change_password: false, // Initial password changed
      is_profile_completed: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }
  };
}

// Build mock Supabase Admin
function createMockSupabaseAdmin() {
  return {
    auth: {
      getUser: async (token) => {
        if (!token || token === 'expired-token' || token === 'invalid-token') {
          return { data: { user: null }, error: { message: 'Invalid or expired token.' } };
        }
        if (token === 'token-student-a') {
          return { data: { user: { id: USER_ID_A, email: 'student.a@mictech.ac.in' } }, error: null };
        }
        if (token === 'token-student-b') {
          return { data: { user: { id: USER_ID_B, email: 'student.b@mictech.ac.in' } }, error: null };
        }
        if (token === 'token-inactive') {
          return { data: { user: { id: USER_ID_INACTIVE, email: 'inactive@mictech.ac.in' } }, error: null };
        }
        if (token === 'token-completed') {
          return { data: { user: { id: USER_ID_COMPLETED, email: 'completed@mictech.ac.in' } }, error: null };
        }
        if (token === 'token-ready') {
          return { data: { user: { id: USER_ID_READY, email: 'ready@mictech.ac.in' } }, error: null };
        }
        if (token.startsWith('fresh-token') || token === 'refreshed-access-token') {
          return { data: { user: { id: USER_ID_A, email: 'student.a@mictech.ac.in' } }, error: null };
        }
        return { data: { user: null }, error: { message: 'Unknown token.' } };
      },
      signInWithPassword: async ({ email, password }) => {
        if (!email || !password || password === 'invalid-password') {
          return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
        }
        const matchedProfile = Object.values(mockProfiles).find(p => p.register_number && email.toLowerCase().includes(p.register_number.toLowerCase())) || mockProfiles[PROFILE_ID_A];
        const matchedUserId = matchedProfile ? matchedProfile.user_id : USER_ID_A;
        return {
          data: {
            user: { id: matchedUserId, email },
            session: {
              access_token: 'fresh-token-' + Date.now(),
              refresh_token: 'fresh-refresh-' + Date.now(),
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              expires_in: 3600
            }
          },
          error: null
        };
      },
      refreshSession: async ({ refresh_token }) => {
        if (!refresh_token || refresh_token === 'invalid-refresh') {
          return { data: { session: null }, error: { message: 'Invalid refresh token' } };
        }
        return {
          data: {
            session: {
              access_token: 'refreshed-access-token',
              refresh_token: 'refreshed-refresh-token',
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              expires_in: 3600
            }
          },
          error: null
        };
      },
      admin: {
        updateUserById: async (userId, attributes) => {
          lastAdminUpdateCall = { userId, attributes };
          if (authUpdateShouldFail) {
            return { data: { user: null }, error: { message: authUpdateErrorMessage } };
          }
          return { data: { user: { id: userId, ...attributes } }, error: null };
        }
      }
    },
    from: (table) => {
      let filter = {};
      let updates = null;
      let isUpsert = false;
      let upsertPayload = null;

      const builder = {
        select: (fields) => builder,
        order: (col, opts) => builder,
        eq: (col, val) => {
          filter[col] = val;
          return builder;
        },
        update: (data) => {
          updates = data;
          return builder;
        },
        upsert: (payload) => {
          isUpsert = true;
          upsertPayload = payload;
          return builder;
        },
        single: async () => {
          if (table === 'aiml_semester_records' && isUpsert) {
            if (dbUpdateShouldFail) {
              return { data: null, error: { message: 'Database write error' } };
            }
            const recId = 'rec-' + upsertPayload.student_profile_id + '-' + upsertPayload.semester_number;
            const saved = {
              id: recId,
              ...upsertPayload,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            };
            mockSemesterRecords[recId] = saved;
            return { data: saved, error: null };
          }

          if (table === 'aiml_student_profiles') {
            if (updates && dbUpdateShouldFail) {
              return { data: null, error: { message: 'Database connection timeout during update' } };
            }

            const rows = Object.values(mockProfiles).filter(p => {
              for (const [k, v] of Object.entries(filter)) {
                if (p[k] !== v) return false;
              }
              return true;
            });

            if (rows.length === 0) {
              return { data: null, error: { message: 'Profile record not found' } };
            }

            const target = rows[0];
            if (updates) {
              Object.assign(target, updates);
            }
            return { data: { ...target }, error: null };
          }

          return { data: null, error: { message: 'Unknown table' } };
        },
        then: (resolve) => {
          if (dbUpdateShouldFail) {
            return resolve({ data: null, error: { message: 'Database error' } });
          }
          if (table === 'aiml_semester_records') {
            const matched = Object.values(mockSemesterRecords).filter(r => {
              for (const [k, v] of Object.entries(filter)) {
                if (r[k] !== v) return false;
              }
              return true;
            });
            return resolve({ data: matched, error: null });
          }
          if (table === 'aiml_student_profiles') {
            const matched = Object.values(mockProfiles).filter(p => {
              for (const [k, v] of Object.entries(filter)) {
                if (p[k] !== v) return false;
              }
              return true;
            });
            if (updates) {
              matched.forEach(p => Object.assign(p, updates));
            }
            return resolve({ data: matched.map(m => ({ id: m.id })), error: null });
          }
          return resolve({ data: [], error: null });
        }
      };

      return builder;
    },
    rpc: async (fnName, params) => {
      if (fnName === 'aiml_complete_student_profile') {
        const profile = mockProfiles[params.p_student_id];
        if (!profile) {
          return { data: null, error: { message: `Student profile ${params.p_student_id} not found.` } };
        }
        if (profile.must_change_password) {
          return { data: null, error: { message: 'Please change your initial password before completing your student profile.' } };
        }
        profile.is_profile_completed = true;
        profile.updated_at = new Date().toISOString();
        return { data: { ...profile }, error: null };
      }
      return { data: null, error: { message: `Unknown RPC ${fnName}` } };
    },
    storage: {
      from: (bucket) => ({
        upload: async (filePath, fileBuffer, options = {}) => {
          if (bucket !== 'aiml-student-photos') {
            return { data: null, error: { message: `Bucket ${bucket} not found` } };
          }
          if (!fileBuffer || fileBuffer.length > 102400) {
            return { data: null, error: { message: 'The object exceeded the maximum allowed size' } };
          }
          return { data: { path: filePath, contentType: options.contentType || 'image/jpeg' }, error: null };
        },
        remove: async (paths = []) => ({ data: paths, error: null }),
        createSignedUrl: async (filePath, expiresIn) => ({
          data: { signedUrl: `https://mock-storage.local/${bucket}/${encodeURIComponent(filePath)}?expires=${expiresIn}` },
          error: null
        })
      })
    }
  };
}

describe('Student Authentication & Profile Hardening Suite', () => {
  before(async () => {
    initializeMockData();
    setSupabaseAdminMock(createMockSupabaseAdmin());

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    resetSupabaseAdminMock();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    initializeMockData();
  });

  // --------------------------------------------------------------------------
  // 1. Password Update via Admin API with Verified req.user.id
  // --------------------------------------------------------------------------
  describe('1. Admin Password Update Security', () => {
    test('Password update uses verified req.user.id and ignores arbitrary user IDs in body', async () => {
      const res = await fetch(`${baseUrl}/api/student/change-initial-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-student-a'
        },
        body: JSON.stringify({
          userId: 'attacker-arbitrary-user-id',
          studentProfileId: PROFILE_ID_B,
          newPassword: 'ValidSecurePassword123'
        })
      });

      assert.equal(res.status, 200);
      assert.notEqual(lastAdminUpdateCall, null);
      // Strictly verified req.user.id used:
      assert.equal(lastAdminUpdateCall.userId, USER_ID_A);
      assert.notEqual(lastAdminUpdateCall.userId, 'attacker-arbitrary-user-id');
    });

    test('Password whitespace is preserved without trimming', async () => {
      const passwordWithSpaces = '  my secret pass 123  ';
      const res = await fetch(`${baseUrl}/api/student/change-initial-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-student-a'
        },
        body: JSON.stringify({
          newPassword: passwordWithSpaces
        })
      });

      assert.equal(res.status, 200);
      assert.equal(lastAdminUpdateCall.attributes.password, passwordWithSpaces);
    });

    test('Password update returns replacement token, refresh token, and session metadata', async () => {
      const res = await fetch(`${baseUrl}/api/student/change-initial-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-student-a'
        },
        body: JSON.stringify({
          newPassword: 'BrandNewSecurePassword123!'
        })
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.ok(data.token, 'Should return replacement access token');
      assert.ok(data.refreshToken, 'Should return replacement refresh token');
      assert.equal(data.data.mustChangePassword, false);
    });

    test('Session refresh endpoint POST /api/auth/refresh returns new tokens for valid refresh token', async () => {
      const res = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          refreshToken: 'valid-test-refresh-token'
        })
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(data.token, 'refreshed-access-token');
      assert.equal(data.refreshToken, 'refreshed-refresh-token');
    });

    test('Session refresh endpoint POST /api/auth/refresh rejects missing or invalid refresh token with 400/401', async () => {
      const res1 = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({})
      });
      assert.equal(res1.status, 400);

      const res2 = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ refreshToken: 'invalid-refresh' })
      });
      assert.equal(res2.status, 401);
    });

    test('Whitespace-only or empty passwords are rejected with 400', async () => {
      const res = await fetch(`${baseUrl}/api/student/change-initial-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-student-a'
        },
        body: JSON.stringify({
          newPassword: '     '
        })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /New password is required/);
    });

    test('Auth failure leaves must_change_password unchanged', async () => {
      authUpdateShouldFail = true;
      authUpdateErrorMessage = 'Password breached in previous leaks';

      const res = await fetch(`${baseUrl}/api/student/change-initial-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-student-a'
        },
        body: JSON.stringify({
          newPassword: 'BreachedPassword123'
        })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /Password breached/);
      // Database flag remains true
      assert.equal(mockProfiles[PROFILE_ID_A].must_change_password, true);
    });

    test('Database flag update failure is recoverable with AUTH_UPDATED_FLAG_SYNC_FAILED', async () => {
      authUpdateShouldFail = false;
      dbUpdateShouldFail = true;

      const res = await fetch(`${baseUrl}/api/student/change-initial-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-student-a'
        },
        body: JSON.stringify({
          newPassword: 'RecoverablePassword123'
        })
      });

      assert.equal(res.status, 500);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.equal(data.code, 'AUTH_UPDATED_FLAG_SYNC_FAILED');
    });
  });

  // --------------------------------------------------------------------------
  // 2. Profile Photo Ownership & Traversal Protection
  // --------------------------------------------------------------------------
  describe('2. Profile Photo Storage Ownership & Path Security', () => {
    test('Photo path belonging to another user is rejected with 403', async () => {
      const res = await fetch(`${baseUrl}/api/student/complete-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-ready'
        },
        body: JSON.stringify({
          studentProfileId: PROFILE_ID_READY,
          fullName: 'Ananya Sharma',
          email: 'ananya.sharma@mictech.ac.in',
          phoneNumber: '9988776655',
          location: 'Vijayawada',
          currentYear: 3,
          currentTerm: 1,
          qualificationType: 'intermediate',
          sscPercentage: 92.0,
          intermediatePercentage: 90.0,
          profilePhotoPath: `${USER_ID_B}/other-photo.jpg` // Belongs to User B!
        })
      });

      assert.equal(res.status, 403);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /must reside directly inside your own user storage directory/);
    });

    test('Photo path with directory traversal is rejected with 403', async () => {
      const res = await fetch(`${baseUrl}/api/student/complete-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-ready'
        },
        body: JSON.stringify({
          studentProfileId: PROFILE_ID_READY,
          fullName: 'Ananya Sharma',
          email: 'ananya.sharma@mictech.ac.in',
          phoneNumber: '9988776655',
          location: 'Vijayawada',
          currentYear: 3,
          currentTerm: 1,
          qualificationType: 'intermediate',
          sscPercentage: 92.0,
          intermediatePercentage: 90.0,
          profilePhotoPath: `${USER_ID_READY}/../../../etc/passwd`
        })
      });

      assert.equal(res.status, 403);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /path traversal/);
    });

    test('Valid owned photo path is accepted', async () => {
      const validPhoto = `${USER_ID_READY}/profile-photo.png`;
      const res = await fetch(`${baseUrl}/api/student/complete-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-ready'
        },
        body: JSON.stringify({
          studentProfileId: PROFILE_ID_READY,
          fullName: 'Ananya Sharma',
          email: 'ananya.sharma@mictech.ac.in',
          phoneNumber: '9988776655',
          location: 'Vijayawada',
          currentYear: 3,
          currentTerm: 1,
          qualificationType: 'intermediate',
          sscPercentage: 92.0,
          intermediatePercentage: 90.0,
          hasBacklogs: false,
          backlogCount: 0,
          profilePhotoPath: validPhoto
        })
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(data.data.profilePhotoPath, validPhoto);
    });
  });

  // --------------------------------------------------------------------------
  // 3. Strengthened Profile Updates
  // --------------------------------------------------------------------------
  describe('3. Profile Update Preconditions', () => {
    test('Profile update requires ownership, active status, and incomplete state', async () => {
      // Completed student trying to run complete-profile again
      const res = await fetch(`${baseUrl}/api/student/complete-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          studentProfileId: PROFILE_ID_COMPLETED
        })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.match(data.error, /already completed/);
    });
  });

  // --------------------------------------------------------------------------
  // 4. Real Academic Records CGPA Persistence
  // --------------------------------------------------------------------------
  describe('4. Real Academic Semester CGPA Persistence', () => {
    test('Completed student can submit valid completed semester CGPA', async () => {
      // Student Completed is Year 3, Term 1.
      // Max completed semester = ((3 - 1) * 2) + 1 - 1 = 4.
      // Semester 4 is valid!
      const res = await fetch(`${baseUrl}/api/student/records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          semesterNumber: 4,
          cumulativeCgpa: 8.75
        })
      });

      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(data.data.semesterNumber, 4);
      assert.equal(data.data.cumulativeCgpa, 8.75);

      // Verify persistence in mock database
      const recId = 'rec-' + PROFILE_ID_COMPLETED + '-4';
      assert.equal(mockSemesterRecords[recId].cumulative_cgpa, 8.75);
    });

    test('Ongoing or future semester submission is rejected with 400', async () => {
      // Student Completed is Year 3, Term 1. Max completed sem is 4.
      // Submitting Semester 5 (ongoing/future) should be rejected!
      const res = await fetch(`${baseUrl}/api/student/records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          semesterNumber: 5,
          cumulativeCgpa: 9.10
        })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /ongoing or future semester/);
    });

    test('Invalid semester number (0 or > 8) is rejected with 400', async () => {
      const res = await fetch(`${baseUrl}/api/student/records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          semesterNumber: 9,
          cumulativeCgpa: 8.00
        })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /between 1 and 8/);
    });

    test('Invalid CGPA (< 0 or > 10) is rejected with 400', async () => {
      const res = await fetch(`${baseUrl}/api/student/records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          semesterNumber: 2,
          cumulativeCgpa: 11.5
        })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /between 0.00 and 10.00/);
    });
  });

  // --------------------------------------------------------------------------
  // 5. First-Login Flow & Access Control Restrictions
  // --------------------------------------------------------------------------
  describe('5. First-Login Gate Restrictions', () => {
    test('Student with must_change_password = true cannot access dashboard or records', async () => {
      const resDash = await fetch(`${baseUrl}/api/student/dashboard`, {
        headers: { Authorization: 'Bearer token-student-a' }
      });
      assert.equal(resDash.status, 403);
      const dashData = await resDash.json();
      assert.equal(dashData.code, 'MUST_CHANGE_PASSWORD');

      const resRec = await fetch(`${baseUrl}/api/student/records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-student-a'
        },
        body: JSON.stringify({ semesterNumber: 2, cumulativeCgpa: 8.5 })
      });
      assert.equal(resRec.status, 403);
      const recData = await resRec.json();
      assert.equal(recData.code, 'MUST_CHANGE_PASSWORD');
    });

    test('Student with null or missing must_change_password is strictly rejected with 403 MUST_CHANGE_PASSWORD', async () => {
      // Simulate database record having null must_change_password
      mockProfiles[PROFILE_ID_A].must_change_password = null;

      const resDash = await fetch(`${baseUrl}/api/student/dashboard`, {
        headers: { Authorization: 'Bearer token-student-a' }
      });
      assert.equal(resDash.status, 403);
      const dashData = await resDash.json();
      assert.equal(dashData.code, 'MUST_CHANGE_PASSWORD');

      const resComplete = await fetch(`${baseUrl}/api/student/complete-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-student-a'
        },
        body: JSON.stringify({
          studentProfileId: PROFILE_ID_A,
          fullName: 'Test Student',
          email: 'test@mictech.ac.in',
          phoneNumber: '9876543210',
          location: 'Vijayawada',
          currentYear: 2,
          currentTerm: 1,
          qualificationType: 'intermediate',
          sscPercentage: 80,
          intermediatePercentage: 80
        })
      });
      assert.equal(resComplete.status, 403);
      const completeData = await resComplete.json();
      assert.equal(completeData.code, 'MUST_CHANGE_PASSWORD');
    });

    test('Student with must_change_password = false but incomplete profile cannot access records', async () => {
      const resRec = await fetch(`${baseUrl}/api/student/records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-ready'
        },
        body: JSON.stringify({ semesterNumber: 2, cumulativeCgpa: 8.5 })
      });
      assert.equal(resRec.status, 403);
      const recData = await resRec.json();
      assert.equal(recData.code, 'PROFILE_COMPLETION_REQUIRED');
    });
  });

  describe('6. Student Profile Portfolio Persistence & Ownership', () => {
    test('Student successfully updates portfolio details through authenticated backend', async () => {
      const res = await fetch(`${baseUrl}/api/student/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          fullName: 'Updated Completed Student',
          phoneNumber: '9988776611',
          location: 'Kanchikacherla'
        })
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(data.data.full_name, 'Updated Completed Student');
      assert.equal(data.data.phone_number, '9988776611');
      assert.equal(data.data.location, 'Kanchikacherla');
    });

    test('Completed student can update academic standing (current_year, current_term) within valid bounds (2..4, 1..2)', async () => {
      const res = await fetch(`${baseUrl}/api/student/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          currentYear: 4,
          currentTerm: 2
        })
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(data.data.current_year, 4);
      assert.equal(data.data.current_term, 2);
      assert.equal(data.data.admission_year, 2023);
    });

    test('Student updating academic standing with invalid year/term is rejected with 400', async () => {
      const res = await fetch(`${baseUrl}/api/student/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          currentYear: 5,
          currentTerm: 1
        })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /Academic year must be between 2/i);
    });

    test('Student can save valid completed semester CGPAs via PUT /api/student/profile', async () => {
      const res = await fetch(`${baseUrl}/api/student/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          currentYear: 3,
          currentTerm: 2,
          semesterRecords: [
            { semNumber: 1, cgpa: 8.5 },
            { semNumber: 2, cgpa: 8.75 },
            { semNumber: 3, cgpa: 9.0 }
          ]
        })
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(data.data.current_year, 3);
      assert.equal(data.data.current_term, 2);
    });

    test('Student submitting future semester via PUT /api/student/profile is rejected with 400', async () => {
      const res = await fetch(`${baseUrl}/api/student/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({
          currentYear: 2,
          currentTerm: 1, // max completed is 2
          semesterRecords: [
            { semNumber: 4, cgpa: 8.5 } // semester 4 is future
          ]
        })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /ongoing or future semester|not yet eligible/i);
    });

    test('Unauthenticated request to PUT /api/student/profile is strictly rejected with 401', async () => {
      const res = await fetch(`${baseUrl}/api/student/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ fullName: 'Malicious Actor' })
      });

      assert.equal(res.status, 401);
    });

    test('Photo upload rejects empty or invalid binary data', async () => {
      const res = await fetch(`${baseUrl}/api/student/photo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({ photoData: 'data:image/jpeg;base64,invalid' })
      });

      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.match(data.error, /Invalid file content|No image/);
    });

    test('Frontend validator enforces strict 100 KB limit and magic-byte image checks', async () => {
      const makeJpegBytes = (size) => {
        const buf = Buffer.alloc(size, 0x11);
        buf[0] = 0xFF;
        buf[1] = 0xD8;
        buf[2] = 0xFF;
        return buf;
      };
      const makePngBytes = (size) => {
        const buf = Buffer.alloc(size, 0x22);
        buf.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 0);
        return buf;
      };

      // Accepted sizes: 50 KB, 99 KB, 100 KB (exact 102,400 bytes)
      for (const [label, size, bytes, mime, ext] of [
        ['50 KB JPEG', 50 * 1024, makeJpegBytes(50 * 1024), 'image/jpeg', 'photo-50kb.jpg'],
        ['50 KB PNG', 50 * 1024, makePngBytes(50 * 1024), 'image/png', 'photo-50kb.png'],
        ['99 KB JPEG', 99 * 1024, makeJpegBytes(99 * 1024), 'image/jpeg', 'photo-99kb.jpeg'],
        ['100 KB JPEG', MAX_PHOTO_SIZE_BYTES, makeJpegBytes(MAX_PHOTO_SIZE_BYTES), 'image/jpeg', 'photo-100kb.jpg']
      ]) {
        const file = new File([bytes], ext, { type: mime });
        const result = await validateProfilePhoto(file);
        assert.equal(result.success, true, `Expected ${label} to be accepted`);
        assert.equal(result.file, file);
        assert.equal(result.file.size, size);
      }

      // Rejected sizes: 101 KB (and 102,401 B), 500 KB, 2 MB
      for (const [label, size] of [
        ['100 KB + 1 byte', MAX_PHOTO_SIZE_BYTES + 1],
        ['101 KB', 101 * 1024],
        ['500 KB', 500 * 1024],
        ['2 MB', 2 * 1024 * 1024]
      ]) {
        const file = new File([makeJpegBytes(size)], `oversized-${size}.jpg`, { type: 'image/jpeg' });
        const result = await validateProfilePhoto(file);
        assert.equal(result.success, false, `Expected ${label} to be rejected`);
        assert.equal(result.error, PHOTO_SIZE_EXCEEDED_ERROR);
      }

      // Disguised invalid text file with .jpg extension & image/jpeg MIME -> Reject
      const fakeTextJpg = new File([Buffer.from('not really a jpeg image')], 'fake.jpg', { type: 'image/jpeg' });
      const fakeTextRes = await validateProfilePhoto(fakeTextJpg);
      assert.equal(fakeTextRes.success, false);
      assert.match(fakeTextRes.error, /Invalid image content/i);

      // Disguised PNG bytes with image/jpeg MIME -> Reject
      const mismatchedJpg = new File([makePngBytes(2048)], 'mismatched.jpg', { type: 'image/jpeg' });
      const mismatchedRes = await validateProfilePhoto(mismatchedJpg);
      assert.equal(mismatchedRes.success, false);

      // Disallowed MIME type (webp) -> Reject
      const webpFile = new File([Buffer.from('RIFF....WEBP')], 'avatar.webp', { type: 'image/webp' });
      const webpRes = await validateProfilePhoto(webpFile);
      assert.equal(webpRes.success, false);
    });

    test('Backend POST /api/student/photo accepts 50 KB, 99 KB, and 100 KB JPG/PNG images', async () => {
      const makeJpegBytes = (size) => {
        const buf = Buffer.alloc(size, 0x11);
        buf[0] = 0xFF;
        buf[1] = 0xD8;
        buf[2] = 0xFF;
        return buf;
      };
      const makePngBytes = (size) => {
        const buf = Buffer.alloc(size, 0x22);
        buf.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 0);
        return buf;
      };

      for (const [label, buf, mime, filename] of [
        ['50 KB JPEG', makeJpegBytes(50 * 1024), 'image/jpeg', 'p50.jpg'],
        ['99 KB PNG', makePngBytes(99 * 1024), 'image/png', 'p99.png'],
        ['100 KB JPEG', makeJpegBytes(MAX_PHOTO_SIZE_BYTES), 'image/jpeg', 'p100.jpg']
      ]) {
        const formData = new FormData();
        formData.append('photo', new Blob([buf], { type: mime }), filename);
        const res = await fetch(`${baseUrl}/api/student/photo`, {
          method: 'POST',
          headers: { Authorization: 'Bearer token-completed' },
          body: formData
        });
        assert.equal(res.status, 200, `Expected HTTP 200 for ${label}`);
        const data = await res.json();
        assert.equal(data.success, true);
        assert.ok(data.profilePhotoPath.startsWith(`${USER_ID_COMPLETED}/`));
        assert.ok(data.signedUrl);
      }

      // 100 KB JSON base64 upload also accepted
      const exactJsonBuf = makeJpegBytes(MAX_PHOTO_SIZE_BYTES);
      const jsonRes = await fetch(`${baseUrl}/api/student/photo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-completed'
        },
        body: JSON.stringify({ photoData: `data:image/jpeg;base64,${exactJsonBuf.toString('base64')}` })
      });
      assert.equal(jsonRes.status, 200);
      const jsonData = await jsonRes.json();
      assert.equal(jsonData.success, true);
    });

    test('Backend POST /api/student/photo rejects 101 KB, 500 KB, and 2 MB uploads with HTTP 413 and blocks disguised files', async () => {
      const makeJpegBytes = (size) => {
        const buf = Buffer.alloc(size, 0x11);
        buf[0] = 0xFF;
        buf[1] = 0xD8;
        buf[2] = 0xFF;
        return buf;
      };

      // Reject > 100 KB with HTTP 413 on multipart (102401 B, 101 KB, 500 KB, 2 MB)
      for (const [label, size] of [
        ['100 KB + 1 B', MAX_PHOTO_SIZE_BYTES + 1],
        ['101 KB', 101 * 1024],
        ['500 KB', 500 * 1024],
        ['2 MB', 2 * 1024 * 1024]
      ]) {
        const oversizedBuf = makeJpegBytes(size);
        const formData = new FormData();
        formData.append('photo', new Blob([oversizedBuf], { type: 'image/jpeg' }), `large-${size}.jpg`);
        const multipartRes = await fetch(`${baseUrl}/api/student/photo`, {
          method: 'POST',
          headers: { Authorization: 'Bearer token-completed' },
          body: formData
        });
        assert.equal(multipartRes.status, 413, `Expected HTTP 413 for multipart ${label}`);
        const multipartData = await multipartRes.json();
        assert.equal(multipartData.success, false);
        assert.equal(multipartData.error, PHOTO_SIZE_EXCEEDED_ERROR);
      }

      // Reject > 100 KB JSON base64 uploads with HTTP 413 (101 KB, 500 KB, 2 MB)
      for (const [label, size] of [
        ['101 KB', 101 * 1024],
        ['500 KB', 500 * 1024],
        ['2 MB', 2 * 1024 * 1024]
      ]) {
        const oversizedBuf = makeJpegBytes(size);
        const jsonRes = await fetch(`${baseUrl}/api/student/photo`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-completed'
          },
          body: JSON.stringify({ photoData: `data:image/jpeg;base64,${oversizedBuf.toString('base64')}` })
        });
        assert.equal(jsonRes.status, 413, `Expected HTTP 413 for JSON ${label}`);
      }

      // Reject disguised file: text/script content uploaded as .jpg with image/jpeg MIME
      const disguisedForm = new FormData();
      disguisedForm.append('photo', new Blob([Buffer.from('#!/bin/sh\necho fake')], { type: 'image/jpeg' }), 'evil.jpg');
      const disguisedMultipartRes = await fetch(`${baseUrl}/api/student/photo`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-completed' },
        body: disguisedForm
      });
      assert.equal(disguisedMultipartRes.status, 400);
      const disguisedMultipartData = await disguisedMultipartRes.json();
      assert.match(disguisedMultipartData.error, /Invalid file content/);

      // Reject disguised file: PNG bytes sent with image/jpeg header
      const pngBytes = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00]);
      const mismatchForm = new FormData();
      mismatchForm.append('photo', new Blob([pngBytes], { type: 'image/jpeg' }), 'actually-png.jpg');
      const mismatchRes = await fetch(`${baseUrl}/api/student/photo`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-completed' },
        body: mismatchForm
      });
      assert.equal(mismatchRes.status, 400);
      const mismatchData = await mismatchRes.json();
      assert.match(mismatchData.error, /Disguised or mismatched/);
    });

    test('POST /api/auth/student-login returns has_backlogs, backlog_count, and semester_records', async () => {
      const res = await fetch(`${baseUrl}/api/auth/student-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          registerNumber: '21B91A5404',
          password: 'CompletedPass123!'
        })
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.notEqual(data.profile.has_backlogs, undefined);
      assert.notEqual(data.profile.backlog_count, undefined);
      assert.ok(Array.isArray(data.profile.semester_records));
    });

    test('GET /api/auth/me returns has_backlogs, backlog_count, and semester_records for authenticated student', async () => {
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        method: 'GET',
        headers: {
          Authorization: 'Bearer token-completed'
        }
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.notEqual(data.profile.has_backlogs, undefined);
      assert.notEqual(data.profile.backlog_count, undefined);
      assert.ok(Array.isArray(data.profile.semester_records));
    });

    test('GET /api/auth/me rejects inactive student account with 403 ACCOUNT_INACTIVE', async () => {
      mockProfiles[PROFILE_ID_COMPLETED].is_active = false;
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        method: 'GET',
        headers: {
          Authorization: 'Bearer token-completed'
        }
      });

      assert.equal(res.status, 403);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.equal(data.code, 'ACCOUNT_INACTIVE');
    });

    test('GET /api/auth/me rejects missing student profile with 404 PROFILE_NOT_FOUND', async () => {
      delete mockProfiles[PROFILE_ID_COMPLETED];
      const res = await fetch(`${baseUrl}/api/auth/me`, {
        method: 'GET',
        headers: {
          Authorization: 'Bearer token-completed'
        }
      });

      assert.equal(res.status, 404);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.equal(data.code, 'PROFILE_NOT_FOUND');
    });

    test('POST /api/student/complete-profile with semesterRecords persists records', async () => {
      const validPhoto = `${USER_ID_READY}/profile-photo-sem.png`;
      const res = await fetch(`${baseUrl}/api/student/complete-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-ready'
        },
        body: JSON.stringify({
          studentProfileId: PROFILE_ID_READY,
          fullName: 'Ananya Sharma',
          email: 'ananya.sharma@mictech.ac.in',
          phoneNumber: '9988776655',
          location: 'Vijayawada',
          currentYear: 3,
          currentTerm: 1,
          qualificationType: 'intermediate',
          sscPercentage: 92.0,
          intermediatePercentage: 90.0,
          hasBacklogs: false,
          backlogCount: 0,
          profilePhotoPath: validPhoto,
          semesterRecords: [
            { semNumber: 1, cgpa: 8.5 },
            { semNumber: 2, cgpa: 8.75 }
          ]
        })
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.ok(Array.isArray(data.data.semester_records));
    });
  });
});
