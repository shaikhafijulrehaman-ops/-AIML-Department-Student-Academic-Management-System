import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import * as api from '../services/api';
import { getBatchLabel, getAcademicYearDisplay } from '../utils/academicYearMapping';

const AuthContext = createContext(null);

const STORAGE_KEYS = {
  AUTH_ROLE: 'aiml_auth_role',
  ACTIVE_STUDENT_ID: 'aiml_active_student_id',
};

export const AuthProvider = ({ children }) => {
  const [currentRole, setCurrentRole] = useState(() => {
    return localStorage.getItem(STORAGE_KEYS.AUTH_ROLE) || null;
  });

  const [loading, setLoading] = useState(true);

  // Official HOD Profile (persisted per DVR & Dr. HS MIC College of Technology standards)
  const [hodUser] = useState({
    name: 'Dr. Thatibalamuralikrishna',
    title: 'Professor & Head of Department',
    department: 'Department of Artificial Intelligence and Machine Learning',
    email: 'hod.aiml@mictech.ac.in',
    cabin: 'Room #204, Tech Block',
    role: 'Head of Department'
  });

  // State managed from database API
  const [students, setStudents] = useState([]);
  const [updateRequests, setUpdateRequests] = useState([]);
  const [activeStudent, setActiveStudent] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [sessionError, setSessionError] = useState(null);
  const initPromiseRef = useRef(null);

  const mapStudentProfile = useCallback((profile) => {
    const cy = profile.current_year || profile.currentYear;
    const ct = profile.current_term || profile.currentTerm;
    const rawMustChange = profile.must_change_password ?? profile.mustChangePassword;
    return {
      id: profile.id,
      registerNumber: profile.register_number || profile.registerNumber,
      name: profile.full_name || profile.fullName || 'Profile Pending',
      email: profile.email,
      phone: profile.phone_number || profile.phoneNumber,
      location: profile.location,
      currentYear: cy,
      currentTerm: ct,
      year: cy ? getAcademicYearDisplay(cy) : 'Not Provided',
      batch: cy ? getBatchLabel(cy) : 'Academic Batch Pending',
      term: (cy && ct) ? `${cy}-${ct}` : 'Not Provided',
      sscPercentage: profile.ssc_percentage || profile.sscPercentage,
      interType: profile.qualification_type || profile.qualificationType,
      interPercentage: profile.intermediate_percentage || profile.intermediatePercentage,
      profilePhoto: profile.profile_photo_url || profile.profilePhotoUrl || null,
      hasBacklogs: profile.has_backlogs ?? profile.hasBacklogs ?? null,
      backlogCount: profile.backlog_count ?? profile.backlogCount ?? null,
      mustChangePassword: rawMustChange !== false,
      onboardingStatus: (profile.is_profile_completed || profile.isProfileCompleted) ? 'Profile Completed' : 'Profile Pending',
      studentStatus: (profile.is_active || profile.isActive) ? 'Active' : 'Inactive',
      semesterRecords: (profile.semester_records || profile.aiml_semester_records || []).map((r) => ({
        term: `Semester ${r.semester_number}`,
        semNumber: r.semester_number,
        semesterNumber: r.semester_number,
        cgpa: r.cumulative_cgpa,
        status: r.cumulative_cgpa !== null && r.cumulative_cgpa !== undefined && r.cumulative_cgpa !== '' ? 'Updated' : 'Pending Entry',
        submittedAt: r.submitted_at || r.updated_at
      }))
    };
  }, []);

  // Initialize / restore session from backend token (deduplicated & timeout-safe)
  const initializeAuth = useCallback(async () => {
    if (initPromiseRef.current) return initPromiseRef.current;

    const run = (async () => {
      setLoading(true);
      setSessionError(null);
      try {
        const token = api.getAuthToken();
        if (!token) {
          localStorage.removeItem(STORAGE_KEYS.AUTH_ROLE);
          setCurrentRole(null);
          setActiveStudent(null);
          return;
        }

        const res = await api.getCurrentUser();

        if (res.success) {
          const role = res.user?.role === 'hod' ? 'admin' : 'student';

          if (role === 'admin') {
            setCurrentRole('admin');
            localStorage.setItem(STORAGE_KEYS.AUTH_ROLE, 'admin');
            setSessionError(null);
            return;
          }

          const profile = res.profile || res.user?.studentProfile;
          if (!profile) {
            api.clearAuthToken();
            localStorage.removeItem(STORAGE_KEYS.AUTH_ROLE);
            setCurrentRole(null);
            setActiveStudent(null);
            setSessionError({
              type: 'missing_profile',
              message: 'Student profile record was not found. Please contact the AIML Department HOD.'
            });
            return;
          }

          setCurrentRole('student');
          localStorage.setItem(STORAGE_KEYS.AUTH_ROLE, 'student');
          setActiveStudent(mapStudentProfile(profile));
          setSessionError(null);
        } else {
          const isTransient = ['network_error', 'backend_unavailable', 'config_error'].includes(res.errorType);
          if (isTransient) {
            // Preserve valid tokens so user can retry when backend / network recovers
            setSessionError({
              type: res.errorType,
              message: res.error || 'Unable to verify session with the server. Please retry.'
            });
          } else {
            api.clearAuthToken();
            localStorage.removeItem(STORAGE_KEYS.AUTH_ROLE);
            setCurrentRole(null);
            setActiveStudent(null);
            setSessionError({
              type: res.errorType || 'expired_session',
              message: res.error || 'Your authentication session has expired. Please log in again.'
            });
          }
        }
      } catch (err) {
        setSessionError({
          type: 'network_error',
          message: 'Unable to verify session. Please check your connection and retry.'
        });
      } finally {
        setLoading(false);
        initPromiseRef.current = null;
      }
    })();

    initPromiseRef.current = run;
    return run;
  }, [mapStudentProfile]);

  useEffect(() => {
    initializeAuth();
  }, [initializeAuth]);

  // Fetch HOD data if role is admin
  const refreshHodData = useCallback(async () => {
    if (currentRole !== 'admin') return;
    const [studentsRes, analyticsRes] = await Promise.all([
      api.fetchHodStudents(),
      api.fetchAnalytics()
    ]);

    const rawStudents = studentsRes?.students || studentsRes?.data || [];
    if (studentsRes?.success && Array.isArray(rawStudents)) {
      // Map API schema to UI expectations
      const mapped = rawStudents.map((s) => ({
        id: s.id,
        registerNumber: s.register_number,
        name: s.full_name || 'Profile Pending',
        email: s.email,
        phone: s.phone_number,
        location: s.location,
        year: s.current_year ? getAcademicYearDisplay(s.current_year) : 'Not Provided',
        batch: s.current_year ? getBatchLabel(s.current_year) : 'Academic Batch Pending',
        term: (s.current_year && s.current_term) ? `${s.current_year}-${s.current_term}` : 'Not Provided',
        currentYear: s.current_year,
        currentTerm: s.current_term,
        sscPercentage: s.ssc_percentage,
        interType: s.qualification_type,
        interPercentage: s.intermediate_percentage,
        profilePhoto: s.profile_photo_url || null,
        hasBacklogs: s.has_backlogs ?? s.hasBacklogs ?? null,
        backlogCount: s.backlog_count ?? s.backlogCount ?? null,
        mustChangePassword: Boolean(s.must_change_password),
        onboardingStatus: s.is_profile_completed ? 'Profile Completed' : 'Profile Pending',
        studentStatus: s.is_active ? 'Active' : 'Inactive',
        is_active: s.is_active,
        semesterRecords: (s.aiml_semester_records || []).map((r) => ({
          term: `Semester ${r.semester_number}`,
          semesterNumber: r.semester_number,
          semNumber: r.semester_number,
          cgpa: r.cumulative_cgpa,
          status: 'Updated',
          submittedAt: r.submitted_at || r.updated_at
        }))
      }));
      setStudents(mapped);
    }

    if (analyticsRes.success) {
      setAnalytics(analyticsRes.analytics);
    }
  }, [currentRole]);

  useEffect(() => {
    if (currentRole === 'admin') {
      refreshHodData();
    }
  }, [currentRole, refreshHodData]);

  // Login as HOD / Admin
  const loginAsAdmin = async (email, password) => {
    if (!email || !password) {
      return { success: false, errorType: 'validation', error: 'Please enter both Email and Password.' };
    }

    setSessionError(null);
    const res = await api.loginHOD({ email: email.trim(), password: password.trim() });
    if (res.success) {
      setCurrentRole('admin');
      localStorage.setItem(STORAGE_KEYS.AUTH_ROLE, 'admin');
      setLoading(false);
      await refreshHodData();
      return { success: true };
    }
    return { success: false, error: res.error || 'Authentication failed.', errorType: res.errorType };
  };

  // Login as Student
  const loginAsStudent = async (registerNumber, password) => {
    if (!registerNumber || !password) {
      return { success: false, errorType: 'validation', error: 'Please enter Register Number and Password.' };
    }

    setSessionError(null);
    const res = await api.loginStudent({
      registerNumber: registerNumber.trim(),
      password: password.trim()
    });

    if (res.success) {
      const profile = res.profile || res.user?.studentProfile;
      if (!profile) {
        api.clearAuthToken();
        return {
          success: false,
          errorType: 'missing_profile',
          error: 'Student profile record not found in department directory.'
        };
      }

      const studentObj = mapStudentProfile(profile);
      setCurrentRole('student');
      localStorage.setItem(STORAGE_KEYS.AUTH_ROLE, 'student');
      setActiveStudent(studentObj);
      setLoading(false);
      return {
        success: true,
        student: studentObj,
        mustChangePassword: studentObj.mustChangePassword,
        onboardingStatus: studentObj.onboardingStatus
      };
    }

    return { success: false, error: res.error || 'Authentication failed.', errorType: res.errorType };
  };

  // Create Student Account by HOD
  const createStudentAccount = async ({ registerNumber, initialPassword }) => {
    if (!registerNumber || !initialPassword) {
      return { success: false, error: 'Register Number and Initial Password are required.' };
    }

    const res = await api.createStudentAccount({
      registerNumber: registerNumber.trim().toUpperCase(),
      initialPassword: initialPassword.trim()
    });

    if (res.success) {
      await refreshHodData();
      return { success: true, student: res.student };
    }
    return { success: false, error: res.error || 'Failed to create student account' };
  };

  // Student changes initial password
  const changeStudentPassword = async (studentId, newPassword) => {
    const res = await api.changeInitialPassword(newPassword);
    if (res.success) {
      if (res.token) {
        api.setAuthToken(res.token, res.refreshToken);
      }
      setActiveStudent((prev) => (prev ? { ...prev, mustChangePassword: false } : prev));
      return { success: true };
    }
    return { success: false, error: res.error || 'Password update failed.' };
  };

  // Student completes onboarding profile
  const completeStudentOnboarding = async (studentId, profileData) => {
    const targetId = studentId || activeStudent?.id;
    const res = await api.completeStudentProfile(targetId, profileData);
    if (res.success) {
      const serverProfile = res.data || {};
      setActiveStudent((prev) => {
        const cy = serverProfile.currentYear || serverProfile.current_year || profileData.currentYear || prev?.currentYear;
        const ct = serverProfile.currentTerm || serverProfile.current_term || profileData.currentTerm || prev?.currentTerm;
        return {
          ...prev,
          name: serverProfile.fullName || serverProfile.full_name || profileData.fullName || profileData.name || prev?.name,
          email: serverProfile.email || profileData.email || prev?.email,
          phone: serverProfile.phoneNumber || serverProfile.phone_number || profileData.phone || profileData.phoneNumber || prev?.phone,
          location: serverProfile.location || profileData.location || prev?.location,
          currentYear: cy,
          currentTerm: ct,
          year: cy ? getAcademicYearDisplay(cy) : 'Not Provided',
          batch: cy ? getBatchLabel(cy) : 'Academic Batch Pending',
          term: (cy && ct) ? `${cy}-${ct}` : 'Not Provided',
          sscPercentage: serverProfile.sscPercentage || serverProfile.ssc_percentage || profileData.sscPercentage || prev?.sscPercentage,
          interType: serverProfile.qualificationType || serverProfile.qualification_type || profileData.qualificationType || profileData.interType || prev?.interType,
          interPercentage: serverProfile.intermediatePercentage || serverProfile.intermediate_percentage || profileData.intermediatePercentage || profileData.interPercentage || prev?.interPercentage,
          hasBacklogs: serverProfile.hasBacklogs ?? serverProfile.has_backlogs ?? profileData.hasBacklogs ?? prev?.hasBacklogs,
          backlogCount: serverProfile.backlogCount ?? serverProfile.backlog_count ?? profileData.backlogCount ?? prev?.backlogCount,
          onboardingStatus: 'Profile Completed',
          studentStatus: 'Active',
          mustChangePassword: false,
          semesterRecords: (serverProfile.semester_records || serverProfile.semesterRecords || profileData.semesterRecords || []).map((r) => ({
            term: `Semester ${r.semester_number ?? r.semesterNumber ?? r.semNumber}`,
            semNumber: r.semester_number ?? r.semesterNumber ?? r.semNumber,
            semesterNumber: r.semester_number ?? r.semesterNumber ?? r.semNumber,
            cgpa: r.cumulative_cgpa ?? r.cgpa,
            status: (r.cumulative_cgpa ?? r.cgpa) !== null && (r.cumulative_cgpa ?? r.cgpa) !== undefined && (r.cumulative_cgpa ?? r.cgpa) !== '' ? 'Updated' : 'Pending Entry',
            submittedAt: r.submitted_at || r.updated_at
          }))
        };
      });
      return { success: true, data: res.data };
    }
    return { success: false, error: res.error || 'Profile completion failed' };
  };

  // Student updates profile details (My Portfolio)
  const updateStudentProfile = async (studentId, profileData) => {
    const res = await api.updateStudentProfile(profileData);
    if (res.success) {
      const serverData = res.data || {};
      const newYear = serverData.current_year ?? profileData.currentYear;
      const newTerm = serverData.current_term ?? profileData.currentTerm;
      setActiveStudent((prev) => {
        if (!prev) return prev;
        const cy = newYear !== undefined && newYear !== null ? Number(newYear) : prev.currentYear;
        const ct = newTerm !== undefined && newTerm !== null ? Number(newTerm) : prev.currentTerm;
        const newRecords = serverData.semester_records || profileData.semesterRecords;
        return {
          ...prev,
          name: serverData.full_name || profileData.name || profileData.fullName || prev.name,
          email: serverData.email ?? profileData.email ?? prev.email,
          phone: serverData.phone_number ?? profileData.phone ?? profileData.phoneNumber ?? prev.phone,
          location: serverData.location ?? profileData.location ?? prev.location,
          currentYear: cy,
          currentTerm: ct,
          year: cy ? getAcademicYearDisplay(cy) : prev.year,
          batch: cy ? getBatchLabel(cy) : prev.batch,
          term: (cy && ct) ? `${cy}-${ct}` : prev.term,
          sscPercentage: serverData.ssc_percentage ?? profileData.sscPercentage ?? prev.sscPercentage,
          interType: serverData.qualification_type ?? profileData.qualificationType ?? profileData.interType ?? prev.interType,
          interPercentage: serverData.intermediate_percentage ?? profileData.intermediatePercentage ?? profileData.interPercentage ?? prev.interPercentage,
          hasBacklogs: serverData.has_backlogs ?? profileData.hasBacklogs ?? prev.hasBacklogs,
          backlogCount: serverData.backlog_count ?? profileData.backlogCount ?? prev.backlogCount,
          profilePhoto: serverData.profile_photo_url || res.signedUrl || prev.profilePhoto,
          semesterRecords: Array.isArray(newRecords)
            ? newRecords.map((r) => ({
                term: `Semester ${r.semester_number ?? r.semNumber}`,
                semNumber: r.semester_number ?? r.semNumber,
                semesterNumber: r.semester_number ?? r.semNumber,
                cgpa: r.cumulative_cgpa ?? r.cgpa,
                status: (r.cumulative_cgpa ?? r.cgpa) !== null && (r.cumulative_cgpa ?? r.cgpa) !== undefined && (r.cumulative_cgpa ?? r.cgpa) !== '' ? 'Updated' : 'Pending Entry',
                submittedAt: r.submitted_at || r.updated_at
              }))
            : prev.semesterRecords
        };
      });
      return { success: true, data: res.data };
    }
    return { success: false, error: res.error || 'Failed to update student profile.' };
  };

  // Student uploads profile photo to Supabase Storage
  const uploadStudentPhoto = async (fileOrFormData) => {
    const res = await api.uploadStudentPhoto(fileOrFormData);
    if (res.success) {
      setActiveStudent((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          profilePhoto: res.signedUrl || prev.profilePhoto,
          profilePhotoPath: res.profilePhotoPath || prev.profilePhotoPath
        };
      });
      return { success: true, signedUrl: res.signedUrl, profilePhotoPath: res.profilePhotoPath };
    }
    return { success: false, error: res.error || 'Failed to upload photo.' };
  };

  // Student updates academic details (SSC, Inter, CGPAs)
  const updateStudentAcademicDetails = async (studentId, academicData) => {
    const res = await api.updateStudentProfile(academicData);
    if (res.success) {
      const serverData = res.data || {};
      const newRecords = serverData.semester_records || academicData.semesterRecords;
      setActiveStudent((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          sscPercentage: serverData.ssc_percentage ?? academicData.sscPercentage ?? prev.sscPercentage,
          interType: serverData.qualification_type ?? academicData.qualificationType ?? academicData.interType ?? prev.interType,
          interPercentage: serverData.intermediate_percentage ?? academicData.interPercentage ?? academicData.intermediatePercentage ?? prev.interPercentage,
          semesterRecords: Array.isArray(newRecords)
            ? newRecords.map((r) => ({
                term: `Semester ${r.semester_number ?? r.semNumber}`,
                semNumber: r.semester_number ?? r.semNumber,
                semesterNumber: r.semester_number ?? r.semNumber,
                cgpa: r.cumulative_cgpa ?? r.cgpa,
                status: (r.cumulative_cgpa ?? r.cgpa) !== null && (r.cumulative_cgpa ?? r.cgpa) !== undefined && (r.cumulative_cgpa ?? r.cgpa) !== '' ? 'Updated' : 'Pending Entry',
                submittedAt: r.submitted_at || r.updated_at
              }))
            : prev.semesterRecords
        };
      });
      return { success: true, data: res.data };
    }
    return { success: false, error: res.error || 'Failed to update academic details' };
  };

  // Student submits or updates a semester record
  const submitSemesterCgpa = async ({ semesterNumber, cumulativeCgpa }) => {
    const res = await api.submitSemesterRecord({ semesterNumber, cumulativeCgpa });
    if (res.success) {
      const recordsRes = await api.fetchStudentRecords();
      const rawRecords = recordsRes.data || recordsRes.records || [];
      if (recordsRes.success && Array.isArray(rawRecords)) {
        const updatedRecords = rawRecords.map((r) => ({
          term: `Semester ${r.semester_number ?? r.semesterNumber}`,
          semNumber: r.semester_number ?? r.semesterNumber,
          semesterNumber: r.semester_number ?? r.semesterNumber,
          cgpa: r.cumulative_cgpa ?? r.cumulativeCgpa ?? r.cgpa,
          status: 'Updated',
          submittedAt: r.submitted_at || r.updated_at || r.updatedAt
        }));
        setActiveStudent((prev) => (prev ? { ...prev, semesterRecords: updatedRecords } : prev));
      }
      return { success: true };
    }
    return { success: false, error: res.error || 'Failed to submit semester CGPA' };
  };

  // HOD Direct Semester-Wise Tracking
  const fetchSemesterTracking = useCallback(async (filters) => {
    return api.fetchHodSemesterTracking(filters);
  }, []);

  const exportSemesterTracking = useCallback(async (filters) => {
    return api.fetchHodSemesterTrackingExport(filters);
  }, []);

  // Administrative Student Actions (HOD)
  const resetStudentPassword = async (studentId) => {
    const res = await api.resetStudentPassword(studentId);
    if (res.success) {
      await refreshHodData();
    }
    return res;
  };

  const updateStudentStatus = async (studentId, isActive) => {
    const res = await api.updateStudentStatus(studentId, isActive);
    if (res.success) {
      await refreshHodData();
    }
    return res;
  };

  const deleteStudentAccount = async (studentId, confirmationRegisterNumber) => {
    const res = await api.deleteStudentAccount(studentId, confirmationRegisterNumber);
    if (res.success) {
      await refreshHodData();
    }
    return res;
  };

  const logout = () => {
    api.clearAuthToken();
    setCurrentRole(null);
    setActiveStudent(null);
    setSessionError(null);
    setLoading(false);
    localStorage.removeItem(STORAGE_KEYS.AUTH_ROLE);
    localStorage.removeItem(STORAGE_KEYS.ACTIVE_STUDENT_ID);
  };

  return (
    <AuthContext.Provider
      value={{
        loading,
        sessionError,
        retryAuth: initializeAuth,
        currentRole,
        isAdminAuthenticated: currentRole === 'admin',
        isStudentAuthenticated: currentRole === 'student',
        hodUser,
        activeStudent,
        students,
        analytics,
        loginAsAdmin,
        loginAsHod: loginAsAdmin,
        loginAsStudent,
        logout,
        createStudentAccount,
        changeStudentPassword,
        completeStudentOnboarding,
        updateStudentProfile,
        uploadStudentPhoto,
        updateStudentAcademicDetails,
        submitSemesterCgpa,
        fetchSemesterTracking,
        exportSemesterTracking,
        resetStudentPassword,
        updateStudentStatus,
        deleteStudentAccount,
        refreshHodData
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export default AuthContext;
