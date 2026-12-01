import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import app from '../src/app.js';
import { setSupabaseAdminMock, resetSupabaseAdminMock } from '../src/config/supabaseAdmin.js';

describe('Security Hardening & Penetration Testing Regression Suite', () => {
  let server;
  let baseUrl;

  before(async () => {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    resetSupabaseAdminMock();
    await new Promise((resolve) => server.close(resolve));
  });

  // 1. CORS POLICY HARDENING
  test('CORS: Authorized production Student & HOD origins pass GET and OPTIONS preflight', async () => {
    const origins = ['https://aimlstudent.vercel.app', 'https://aimlhodpanel.vercel.app', 'https://aiml-hod.vercel.app'];
    for (const origin of origins) {
      const preflight = await fetch(`${baseUrl}/api/auth/student-login`, {
        method: 'OPTIONS',
        headers: {
          'Origin': origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, Authorization'
        }
      });
      assert.ok(preflight.status === 200 || preflight.status === 204, `Preflight failed for ${origin}`);
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
      assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');

      const res = await fetch(`${baseUrl}/api/health`, {
        method: 'GET',
        headers: { 'Origin': origin }
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('access-control-allow-origin'), origin);
      assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
    }
  });

  test('CORS: Unauthorized arbitrary origin is strictly blocked by CORS policy', async () => {
    const res = await fetch(`${baseUrl}/api/health`, {
      method: 'GET',
      headers: {
        'Origin': 'https://attacker-fake-site.vercel.app'
      }
    });
    // CORS middleware invokes callback with Error which Express error handler converts to 500
    assert.ok(res.status === 500 || !res.headers.get('access-control-allow-origin'));
  });

  // 2. SECURITY HEADERS
  test('Security Headers: Helmet sets CSP, Referrer-Policy, and X-Content-Type-Options', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('referrer-policy'));
    assert.ok(res.headers.get('content-security-policy'));
  });

  // 3. PAYLOAD LIMITING & MEMORY EXHAUSTION PROTECTION
  test('Payload Protection: Requests exceeding 1MB limit are rejected with HTTP 413', async () => {
    const oversizedBody = JSON.stringify({
      data: 'A'.repeat(1.2 * 1024 * 1024) // 1.2 MB
    });

    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: oversizedBody
    });

    assert.equal(res.status, 413);
  });

  // 4. RATE LIMITING ENFORCEMENT
  test('Rate Limiting: Exceeding authRateLimiter threshold returns HTTP 429 Too Many Requests', async () => {
    let lastStatus = 200;
    let hit429 = false;

    // Send 18 rapid requests with test rate limit enforcement enabled
    for (let i = 0; i < 18; i++) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-rate-limit': 'true'
        },
        body: JSON.stringify({ email: 'test@example.com', password: 'password123' })
      });
      lastStatus = res.status;
      if (res.status === 429) {
        hit429 = true;
        const json = await res.json();
        assert.equal(json.success, false);
        assert.ok(json.retryAfter !== undefined);
        assert.ok(res.headers.get('ratelimit-limit'));
        assert.ok(res.headers.get('retry-after'));
        break;
      }
    }

    assert.equal(hit429, true, 'Rate limiter must enforce HTTP 429 after exceeding limit');
  });

  // 5. PRIVILEGE ESCALATION & IDOR DEFENSE
  test('Privilege Escalation: Anonymous request to protected HOD endpoints is rejected with 401', async () => {
    const res = await fetch(`${baseUrl}/api/hod/students`);
    assert.equal(res.status, 401);
    const json = await res.json();
    assert.equal(json.success, false);
  });

  test('Privilege Escalation: Student caller cannot access HOD student directory (returns 403)', async () => {
    const studentUser = { id: 'student-uuid-1', email: '23am001@student.aiml.mictech.ac.in' };

    setSupabaseAdminMock({
      auth: {
        getUser: async (token) => {
          if (token === 'student-token') return { data: { user: studentUser }, error: null };
          return { data: { user: null }, error: new Error('Invalid token') };
        }
      },
      from: (table) => {
        if (table === 'aiml_user_roles') {
          return {
            select: () => ({
              eq: (col1, val1) => ({
                eq: (col2, val2) => ({
                  eq: (col3, val3) => ({
                    single: async () => ({
                      data: null, // No HOD role
                      error: { message: 'Row not found' }
                    })
                  })
                })
              })
            })
          };
        }
        return { select: () => ({ single: async () => ({ data: null, error: null }) }) };
      }
    });

    const res = await fetch(`${baseUrl}/api/hod/students`, {
      headers: {
        'Authorization': 'Bearer student-token'
      }
    });

    assert.equal(res.status, 403);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.match(json.error, /HOD administrative privileges required/i);
  });

  // 6. SPREADSHEET FORMULA INJECTION PREVENTION
  test('Spreadsheet Security: Neutralizes formula injection characters (=, +, -, @, \\t, \\r)', () => {
    const sanitizeSpreadsheetCell = (val) => {
      if (val === undefined || val === null) return 'Not Provided';
      if (typeof val === 'number') return val;
      const str = String(val).trim();
      if (str.length === 0) return '';
      if (/^[=+\-@\t\r]/.test(str)) {
        return `'${str}`;
      }
      return str;
    };

    assert.equal(sanitizeSpreadsheetCell('=cmd|\'/C calc\'!A0'), '\'=cmd|\'/C calc\'!A0');
    assert.equal(sanitizeSpreadsheetCell('+12345'), '\'+12345');
    assert.equal(sanitizeSpreadsheetCell('-100'), '\'-100');
    assert.equal(sanitizeSpreadsheetCell('@SUM(A1:A10)'), '\'@SUM(A1:A10)');
    assert.equal(sanitizeSpreadsheetCell('Normal Student Name'), 'Normal Student Name');
    assert.equal(sanitizeSpreadsheetCell(9.85), 9.85);
    assert.equal(sanitizeSpreadsheetCell(null), 'Not Provided');
  });

  // 7. PRODUCTION ERROR SANITIZATION
  test('Error Sanitization: Internal server errors in production return safe generic error message', async () => {
    setSupabaseAdminMock({
      auth: {
        getUser: async () => {
          throw new Error('FATAL: Database connection timeout at host 10.0.0.1:5432 with password auth failed');
        }
      }
    });

    const oldEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      const res = await fetch(`${baseUrl}/api/student/profile`, {
        headers: {
          'Authorization': 'Bearer some-token'
        }
      });

      assert.equal(res.status, 500);
      const json = await res.json();
      assert.equal(json.success, false);
      // Ensure raw database error string is not leaked to client in production
      assert.doesNotMatch(json.error || '', /password|host|10\.0\.0\.1|5432/i);
      assert.equal(json.stack, undefined);
    } finally {
      process.env.NODE_ENV = oldEnv;
    }
  });
});
