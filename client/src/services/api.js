/**
 * API Service for AIML Department Academic Management System
 * Handles communication with Express REST API and provides seamless fallback to Supabase Client
 */

import { supabase, isSupabaseConfigured } from './supabaseClient';

// Official Production Render Backend URL:
const DEFAULT_RENDER_BACKEND_URL = 'https://aiml-department-student-academic.onrender.com';

const RAW_API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

// Ensure API_BASE_URL never has a trailing slash or trailing /api
const sanitizeBaseUrl = (raw) => {
  if (!raw) return '';
  let url = String(raw).trim().replace(/\/+$/, '');
  if (url.endsWith('/api')) {
    url = url.slice(0, -4);
  }
  return url;
};

// Use explicit env var if set, otherwise use official Render backend in production or relative /api proxy in development
export const API_BASE_URL = RAW_API_BASE_URL !== undefined 
  ? (RAW_API_BASE_URL === '/api' ? '' : sanitizeBaseUrl(RAW_API_BASE_URL))
  : (import.meta.env.PROD ? DEFAULT_RENDER_BACKEND_URL : '');

/**
 * Builds a clean, fully-qualified API URL guaranteeing /api is prefixed exactly once.
 */
export const buildApiUrl = (endpoint) => {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const normalizedEndpoint = cleanEndpoint.startsWith('/api/') || cleanEndpoint === '/api'
    ? cleanEndpoint
    : `/api${cleanEndpoint}`;

  if (!API_BASE_URL) {
    return normalizedEndpoint;
  }
  return `${API_BASE_URL}${normalizedEndpoint}`;
};

const TOKEN_KEY = 'aiml_auth_token';
const REFRESH_TOKEN_KEY = 'aiml_refresh_token';

export const getAuthToken = () => {
  return localStorage.getItem(TOKEN_KEY) || '';
};

export const getRefreshToken = () => {
  return localStorage.getItem(REFRESH_TOKEN_KEY) || '';
};

export const setAuthToken = (token, refreshToken = null) => {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
    if (refreshToken) {
      localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    }
    // Synchronize Supabase Client session only if client Supabase env vars are configured
    if (isSupabaseConfigured && supabase?.auth?.setSession) {
      const activeRefresh = refreshToken || localStorage.getItem(REFRESH_TOKEN_KEY);
      if (activeRefresh) {
        supabase.auth.setSession({
          access_token: token,
          refresh_token: activeRefresh
        }).catch(() => {});
      }
    }
  } else {
    localStorage.removeItem(TOKEN_KEY);
    if (refreshToken === null) {
      localStorage.removeItem(REFRESH_TOKEN_KEY);
    }
  }
};

export const clearAuthToken = () => {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  if (isSupabaseConfigured && supabase?.auth?.signOut) {
    supabase.auth.signOut().catch(() => {});
  }
};

const REQUEST_TIMEOUT_MS = 25000;

const fetchWithTimeout = async (url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: options.signal || controller.signal
    });
  } finally {
    clearTimeout(timeoutId);
  }
};

const classifyHttpFailure = (status, data, endpoint) => {
  const serverMsg = data?.error || data?.message || '';
  const lower = String(serverMsg).toLowerCase();

  if (status === 401) {
    const isLoginEndpoint = endpoint.includes('/auth/student-login') || endpoint.includes('/auth/login');
    return {
      errorType: isLoginEndpoint ? 'invalid_credentials' : 'expired_session',
      error: serverMsg || (isLoginEndpoint
        ? 'Invalid credentials provided.'
        : 'Unauthorized: Your authentication session has expired. Please log in again.')
    };
  }
  if (status === 403) {
    return {
      errorType: lower.includes('deactivated') || lower.includes('inactive') ? 'inactive_account' : 'forbidden',
      error: serverMsg || 'Access denied for this account.'
    };
  }
  if (status === 404) {
    return {
      errorType: lower.includes('profile') ? 'missing_profile' : 'not_found',
      error: serverMsg || 'Requested resource or profile was not found.'
    };
  }
  if (status === 429) {
    return {
      errorType: 'rate_limited',
      error: serverMsg || 'Too many requests. Please wait a moment and try again.'
    };
  }
  if (status === 502 || status === 503 || status === 504) {
    return {
      errorType: 'backend_unavailable',
      error: 'Authentication server is temporarily unavailable or waking up. Please try again in a few seconds.'
    };
  }
  if (status >= 500) {
    if (lower.includes('unavailable') || lower.includes('database') || lower.includes('configuration') || lower.includes('initialized')) {
      return {
        errorType: 'config_error',
        error: 'Database or authentication service configuration issue. Please contact the department administrator.'
      };
    }
    return {
      errorType: 'backend_unavailable',
      error: serverMsg || 'Internal server error. Please try again shortly.'
    };
  }
  return {
    errorType: 'request_error',
    error: serverMsg || `Request failed with status ${status}`
  };
};

let refreshPromise = null;
export const refreshAuthSession = async () => {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const refreshToken = getRefreshToken();
      if (!refreshToken) {
        return { success: false, errorType: 'expired_session', error: 'No refresh token available.' };
      }

      const res = await fetchWithTimeout(buildApiUrl('/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ refreshToken })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.token) {
        setAuthToken(data.token, data.refreshToken || refreshToken);
        return { success: true, token: data.token, refreshToken: data.refreshToken || refreshToken };
      }

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        clearAuthToken();
        return {
          success: false,
          status: res.status,
          errorType: 'expired_session',
          error: data.error || 'Your session has expired. Please log in again.'
        };
      }

      // Transient server error on refresh: do not destroy refresh token
      return {
        success: false,
        status: res.status,
        errorType: 'backend_unavailable',
        error: data.error || 'Unable to reach session service. Please retry.'
      };
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      return {
        success: false,
        errorType: isTimeout ? 'backend_unavailable' : 'network_error',
        error: isTimeout
          ? 'Session verification timed out. Please retry.'
          : 'Network error while verifying session. Please check your connection.'
      };
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
};

const request = async (endpoint, options = {}) => {
  const token = getAuthToken();
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
    ...(options.headers || {})
  };

  const url = buildApiUrl(endpoint);
  try {
    const res = await fetchWithTimeout(url, {
      ...options,
      headers
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // If 401 Unauthorized on non-login endpoint and not retried yet, try token refresh
      const isAuthLogin = endpoint.includes('/auth/login') || endpoint.includes('/auth/student-login');
      if (res.status === 401 && !isAuthLogin && !options._retried && getRefreshToken()) {
        const refreshRes = await refreshAuthSession();
        if (refreshRes.success && refreshRes.token) {
          return request(endpoint, {
            ...options,
            _retried: true,
            headers: {
              ...(options.headers || {}),
              'Authorization': `Bearer ${refreshRes.token}`
            }
          });
        }
        return {
          success: false,
          status: 401,
          errorType: refreshRes.errorType || 'expired_session',
          error: refreshRes.error || 'Your authentication session has expired. Please log in again.',
          code: data.code
        };
      }
      const classified = classifyHttpFailure(res.status, data, endpoint);
      return {
        success: false,
        status: res.status,
        error: classified.error,
        errorType: classified.errorType,
        code: data.code
      };
    }
    return { success: true, ...data };
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return {
      success: false,
      networkError: true,
      errorType: isTimeout ? 'backend_unavailable' : 'network_error',
      error: isTimeout
        ? 'Backend server timed out or is waking up. Please try again in a moment.'
        : 'Unable to reach the authentication server (network or CORS issue). Please verify your internet connection and try again.'
    };
  }
};

export const checkBackendHealth = async () => {
  return request('/api/health', { method: 'GET' });
};

// ==========================================
// AUTHENTICATION APIS (Backend Express API Only — No Direct Supabase Bypass)
// ==========================================

export const loginHOD = async ({ email, password }) => {
  const res = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  if (res.success && res.token) {
    setAuthToken(res.token, res.refreshToken);
    return res;
  }
  return res;
};

export const loginStudent = async ({ registerNumber, password }) => {
  const cleanRegNo = String(registerNumber).trim().toUpperCase();

  const res = await request('/api/auth/student-login', {
    method: 'POST',
    body: JSON.stringify({ registerNumber: cleanRegNo, password })
  });
  if (res.success && res.token) {
    setAuthToken(res.token, res.refreshToken);
    return res;
  }
  return res;
};

let currentUserInFlight = null;
export const getCurrentUser = async () => {
  if (currentUserInFlight) return currentUserInFlight;
  currentUserInFlight = (async () => {
    try {
      return await request('/api/auth/me', { method: 'GET' });
    } finally {
      currentUserInFlight = null;
    }
  })();
  return currentUserInFlight;
};

// ==========================================
// HOD MANAGEMENT APIS
// ==========================================

export const fetchHodStudents = async (filters = {}) => {
  const params = new URLSearchParams();
  if (filters.year) params.append('year', filters.year);
  if (filters.term) params.append('term', filters.term);
  if (filters.status) params.append('status', filters.status);
  if (filters.search) params.append('search', filters.search);
  const query = params.toString() ? `?${params.toString()}` : '';
  const res = await request(`/api/hod/students${query}`, { method: 'GET' });
  const list = res.students || res.data || [];
  return { ...res, students: list, data: list };
};

export const exportHodDirectory = async (filters = {}) => {
  const params = new URLSearchParams();
  const scalarKeys = [
    'search',
    'searchName',
    'searchRegNo',
    'year',
    'batch',
    'term',
    'semester',
    'status',
    'completion',
    'backlogStatus',
    'minBacklogs',
    'location',
    'sscOp',
    'sscV1',
    'sscV2',
    'interOp',
    'interV1',
    'interV2',
    'cgpaOp',
    'cgpaV1',
    'cgpaV2',
  ];

  scalarKeys.forEach((key) => {
    const val = filters[key];
    if (val !== undefined && val !== null && val !== '' && val !== 'All' && val !== 'all') {
      params.append(key, String(val));
    }
  });

  const query = params.toString() ? `?${params.toString()}` : '';
  const res = await request(`/api/hod/students/export${query}`, { method: 'GET' });
  const rows = res.data || res.students || [];
  return { ...res, data: rows, count: res.count ?? rows.length };
};

export const fetchHodStudentDetails = async (id) => {
  return request(`/api/hod/students/${id}`, { method: 'GET' });
};

export const createStudentAccount = async ({ registerNumber, initialPassword }) => {
  return request('/api/hod/students', {
    method: 'POST',
    body: JSON.stringify({ registerNumber, initialPassword })
  });
};

export const toggleStudentStatus = async (id, isActive) => {
  return request(`/api/hod/students/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: isActive })
  });
};

export const updateStudentAcademic = async (id, currentYear, currentTerm) => {
  return request(`/api/hod/students/${id}/academic`, {
    method: 'PATCH',
    body: JSON.stringify({ current_year: currentYear, current_term: currentTerm })
  });
};

export const fetchHodSemesterTracking = async (filters = {}) => {
  const params = new URLSearchParams();
  if (filters.semesterNumber !== undefined && filters.semesterNumber !== null) {
    params.append('semesterNumber', String(filters.semesterNumber));
  }
  if (filters.year && filters.year !== 'All') params.append('year', String(filters.year));
  if (filters.batch && filters.batch !== 'All') params.append('batch', String(filters.batch));
  if (filters.term && filters.term !== 'All') params.append('term', String(filters.term));
  if (filters.location && filters.location !== 'All') params.append('location', String(filters.location));
  if (filters.backlogStatus && filters.backlogStatus !== 'All') params.append('backlogStatus', String(filters.backlogStatus));
  if (filters.profileCompletion && filters.profileCompletion !== 'All') params.append('profileCompletion', String(filters.profileCompletion));
  if (filters.search && filters.search.trim()) params.append('search', filters.search.trim());
  if (filters.page) params.append('page', String(filters.page));
  if (filters.pageSize) params.append('pageSize', String(filters.pageSize));
  const query = params.toString() ? `?${params.toString()}` : '';
  return request(`/api/hod/semester-tracking${query}`, { method: 'GET' });
};

export const fetchHodSemesterTrackingExport = async (filters = {}) => {
  const params = new URLSearchParams();
  if (filters.semesterNumber !== undefined && filters.semesterNumber !== null) {
    params.append('semesterNumber', String(filters.semesterNumber));
  }
  if (filters.year && filters.year !== 'All') params.append('year', String(filters.year));
  if (filters.batch && filters.batch !== 'All') params.append('batch', String(filters.batch));
  if (filters.term && filters.term !== 'All') params.append('term', String(filters.term));
  if (filters.location && filters.location !== 'All') params.append('location', String(filters.location));
  if (filters.backlogStatus && filters.backlogStatus !== 'All') params.append('backlogStatus', String(filters.backlogStatus));
  if (filters.profileCompletion && filters.profileCompletion !== 'All') params.append('profileCompletion', String(filters.profileCompletion));
  if (filters.search && filters.search.trim()) params.append('search', filters.search.trim());
  if (filters.bucket) params.append('bucket', String(filters.bucket));
  const query = params.toString() ? `?${params.toString()}` : '';
  return request(`/api/hod/semester-tracking/export${query}`, { method: 'GET' });
};

export const fetchAnalytics = async () => {
  return request('/api/hod/analytics', { method: 'GET' });
};

// ==========================================
// STUDENT ACTIONS APIS
// ==========================================

export const changeInitialPassword = async (newPassword) => {
  // Always invoke backend password change endpoint to verify token and sync database flags
  const res = await request('/api/student/change-initial-password', {
    method: 'POST',
    body: JSON.stringify({ newPassword })
  });
  if (res.success && res.token) {
    setAuthToken(res.token, res.refreshToken);
  }
  return res;
};

export const completeStudentProfile = async (studentProfileId, profileData) => {
  return request('/api/student/complete-profile', {
    method: 'POST',
    body: JSON.stringify({ studentProfileId, ...profileData })
  });
};

export const updateStudentProfile = async (profileData) => {
  return request('/api/student/profile', {
    method: 'PUT',
    body: JSON.stringify(profileData)
  });
};

export const uploadStudentPhoto = async (fileOrFormData) => {
  const url = buildApiUrl('/student/photo');

  const makeAttempt = async (authToken) => {
    let body;
    let headers = {
      'Accept': 'application/json',
      ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
    };

    if (fileOrFormData instanceof FormData) {
      body = fileOrFormData;
    } else if (typeof fileOrFormData === 'object' && fileOrFormData !== null && (fileOrFormData instanceof File || fileOrFormData instanceof Blob)) {
      const formData = new FormData();
      formData.append('photo', fileOrFormData);
      body = formData;
    } else if (typeof fileOrFormData === 'string') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({ photoData: fileOrFormData });
    } else {
      return { success: false, error: 'Invalid photo payload provided.' };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        status: res.status,
        error: data.error || data.message || `Photo upload failed with status ${res.status}`
      };
    }
    return { success: true, ...data };
  };

  try {
    let token = getAuthToken();
    let result = await makeAttempt(token);

    // If 401 Unauthorized, automatically attempt token refresh and retry once
    if (!result.success && result.status === 401 && getRefreshToken()) {
      const refreshRes = await refreshAuthSession();
      if (refreshRes.success && refreshRes.token) {
        result = await makeAttempt(refreshRes.token);
      }
    }
    return result;
  } catch (err) {
    return { success: false, error: err.message || 'Network error uploading profile photo.' };
  }
};

export const submitSemesterRecord = async ({ semesterNumber, cumulativeCgpa }) => {
  return request('/api/student/records', {
    method: 'POST',
    body: JSON.stringify({ semesterNumber, cumulativeCgpa })
  });
};

export const fetchStudentRecords = async () => {
  return request('/api/student/records', { method: 'GET' });
};

export const fetchStudentCampaigns = async () => {
  return request('/api/student/campaigns', { method: 'GET' });
};

export const resetStudentPassword = async (studentId) => {
  return request(`/api/hod/students/${studentId}/reset-password`, {
    method: 'POST'
  });
};

export const updateStudentStatus = async (studentId, isActive) => {
  return request(`/api/hod/students/${studentId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive })
  });
};

export const deleteStudentAccount = async (studentId, confirmationRegisterNumber) => {
  return request(`/api/hod/students/${studentId}`, {
    method: 'DELETE',
    body: JSON.stringify({ confirmationRegisterNumber })
  });
};

export const fetchStudentById = async (studentId) => {
  return request(`/api/hod/students/${studentId}`, {
    method: 'GET'
  });
};

export const fetchStudentDependencies = async (studentId) => {
  return request(`/api/hod/students/${studentId}/dependencies`, {
    method: 'GET'
  });
};

export const fetchBulkProvisionConfig = async () => {
  return request('/api/hod/students/bulk/config', {
    method: 'GET'
  });
};

export const previewBulkRange = async ({ startRegisterNumber, endRegisterNumber }) => {
  return request('/api/hod/students/bulk/preview', {
    method: 'POST',
    body: JSON.stringify({
      mode: 'range',
      startRegisterNumber,
      endRegisterNumber
    })
  });
};

export const previewBulkImportFile = async (file) => {
  const url = buildApiUrl('/api/hod/students/bulk/preview');
  const makeAttempt = async (authToken) => {
    const formData = new FormData();
    formData.append('file', file);
    const headers = {
      'Accept': 'application/json',
      ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
    };
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers,
      body: formData
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        status: res.status,
        error: data.error || data.message || `Import preview failed with status ${res.status}`
      };
    }
    return { success: true, ...data };
  };

  try {
    const token = getAuthToken();
    let result = await makeAttempt(token);
    if (!result.success && result.status === 401 && getRefreshToken()) {
      const refreshRes = await refreshAuthSession();
      if (refreshRes.success && refreshRes.token) {
        result = await makeAttempt(refreshRes.token);
      }
    }
    return result;
  } catch (err) {
    return {
      success: false,
      error: err?.name === 'AbortError'
        ? 'Bulk import preview timed out. Please try a smaller file.'
        : (err?.message || 'Network error while inspecting import file.')
    };
  }
};

export const createBulkStudentChunk = async ({ registerNumbers, cohort = null, concurrency = 3 }) => {
  return request('/api/hod/students/bulk/create', {
    method: 'POST',
    body: JSON.stringify({ registerNumbers, cohort, concurrency })
  });
};

export const reconcileStudentAccount = async ({ registerNumber, cohort = null }) => {
  return request('/api/hod/students/reconcile', {
    method: 'POST',
    body: JSON.stringify({ registerNumber, cohort })
  });
};
