import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Home,
  GraduationCap,
  User,
  Phone,
  Mail,
  MapPin,
  Calendar,
  CheckCircle2,
  Clock,
  Camera,
  Edit3,
  Award,
  BookOpen,
  LogOut,
  AlertCircle,
  X,
  ArrowRight,
  Save,
  Layers,
  Upload,
  RotateCcw,
  Sparkles,
  Info,
  Loader2
} from 'lucide-react';
import BRANDING from '../../config/branding';
import CollegeLogo from '../../components/CollegeLogo';
import AppFooter from '../../components/AppFooter';
import ErrorBoundary from '../../components/ErrorBoundary';
import { useAuth } from '../../context/AuthContext';
import { getMaxCompletedSemForTerm, ALL_SEMESTER_TERMS } from '../../data/mockData';
import { getBatchLabel, getMaxCompletedSemesters } from '../../utils/academicYearMapping';
import {
  ALL_SEMESTER_CONFIG,
  getSemesterCgpaDisplay,
  getSemesterUpdateStatus,
  getStudentLatestAcademics,
  isDiplomaStudent,
  getMinApplicableSem,
  getQualificationLabel
} from '../../utils/academicStatusUtils';
import { validateProfilePhoto } from '../../utils/imageCompression';
import { useTheme } from '../../context/ThemeContext';
import { THEMES } from '../../config/theme';
import StudentChangePasswordView from '../../components/StudentChangePasswordView';
import StudentCompleteProfileView from '../../components/StudentCompleteProfileView';

export default function StudentDashboardPage() {
  const navigate = useNavigate();
  const { setTheme } = useTheme();

  useEffect(() => {
    setTheme(THEMES.STUDENT);
  }, [setTheme]);
  const {
    loading,
    sessionError,
    retryAuth,
    activeStudent,
    logout,
    updateStudentProfile,
    uploadStudentPhoto,
    updateStudentAcademicDetails,
    changeStudentPassword,
    completeStudentOnboarding
  } = useAuth();

  // Student Navigation strictly limited to the 4 core sections:
  // 1. My Dashboard | 2. My Portfolio | 3. Academic Details | 4. Submission Status
  const [activeTab, setActiveTab] = useState('dashboard'); // 'dashboard' | 'profile' | 'academics' | 'status'

  // Structured toast feedback: { text: string, type: 'success' | 'error' } | null
  const [toastMessage, setToastMessage] = useState(null);
  const [isPhotoUploading, setIsPhotoUploading] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isSavingAcademic, setIsSavingAcademic] = useState(false);

  // ==========================================
  // SECTION 2: STUDENT PROFILE FORM STATE
  // Explicit Save / Cancel behaviour: No automatic saving!
  // ==========================================
  const [profileForm, setProfileForm] = useState({
    name: activeStudent?.name || '',
    registerNumber: activeStudent?.registerNumber || '',
    email: activeStudent?.email || '',
    phone: activeStudent?.phone || '',
    location: activeStudent?.location || '',
    currentYear: activeStudent?.currentYear || 3,
    currentTerm: activeStudent?.currentTerm || 1,
    year: activeStudent?.year || '',
    term: activeStudent?.term || '',
    profilePhoto: activeStudent?.profilePhoto || null,
    hasBacklogs: activeStudent?.hasBacklogs ?? null,
    backlogCount: activeStudent?.backlogCount !== null && activeStudent?.backlogCount !== undefined ? String(activeStudent.backlogCount) : '',
  });

  const [photoPreview, setPhotoPreview] = useState(activeStudent?.profilePhoto || null);
  const [photoError, setPhotoError] = useState('');
  const [isProfileDirty, setIsProfileDirty] = useState(false);

  // Reset form whenever active student changes
  useEffect(() => {
    setProfileForm({
      name: activeStudent?.name || '',
      registerNumber: activeStudent?.registerNumber || '',
      email: activeStudent?.email || '',
      phone: activeStudent?.phone || '',
      location: activeStudent?.location || '',
      currentYear: activeStudent?.currentYear || 3,
      currentTerm: activeStudent?.currentTerm || 1,
      year: activeStudent?.year || '',
      term: activeStudent?.term || '',
      profilePhoto: activeStudent?.profilePhoto || '',
      hasBacklogs: activeStudent?.hasBacklogs ?? null,
      backlogCount: activeStudent?.backlogCount !== null && activeStudent?.backlogCount !== undefined ? String(activeStudent.backlogCount) : '',
    });
    setPhotoPreview(activeStudent?.profilePhoto || null);
    setIsProfileDirty(false);
  }, [activeStudent]);

  const handleProfileFieldChange = (field, value) => {
    setProfileForm((prev) => ({ ...prev, [field]: value }));
    setIsProfileDirty(true);
  };

  const handlePhotoSelect = async (e) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;

    setPhotoError('');
    const validation = await validateProfilePhoto(file);
    if (!validation.success || !validation.file) {
      inputEl.value = '';
      const msg = validation.error || 'Image size must be 100 KB or less. Please select a smaller image.';
      setPhotoError(msg);
      setToastMessage({
        text: msg,
        type: 'error'
      });
      return;
    }

    // Show selected image preview and upload ONLY after strict validation passes
    const localUrl = URL.createObjectURL(validation.file);
    setPhotoPreview(localUrl);
    setIsPhotoUploading(true);

    try {
      const res = await uploadStudentPhoto(validation.file);
      if (res?.success && res.signedUrl) {
        setPhotoPreview(res.signedUrl);
        setPhotoError('');
        setToastMessage({
          text: 'Profile photo uploaded and saved successfully.',
          type: 'success'
        });
        setTimeout(() => setToastMessage(null), 4000);
      } else {
        setPhotoPreview(activeStudent?.profilePhoto || null);
        const msg = res?.error || 'Failed to upload photo. Please try again.';
        setPhotoError(msg);
        setToastMessage({
          text: msg,
          type: 'error'
        });
      }
    } catch (err) {
      setPhotoPreview(activeStudent?.profilePhoto || null);
      const msg = 'Error occurred during photo upload. Please try again.';
      setPhotoError(msg);
      setToastMessage({
        text: msg,
        type: 'error'
      });
    } finally {
      setIsPhotoUploading(false);
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    if (!profileForm.name?.trim()) {
      setToastMessage({ text: 'Full Name is required.', type: 'error' });
      return;
    }
    if (!profileForm.email?.trim() || !profileForm.email.includes('@')) {
      setToastMessage({ text: 'A valid email address is required.', type: 'error' });
      return;
    }
    if (!profileForm.phone?.trim()) {
      setToastMessage({ text: 'Contact Phone Number is required.', type: 'error' });
      return;
    }
    if (!profileForm.location?.trim() || profileForm.location.trim().toLowerCase() === 'other') {
      setToastMessage({ text: 'A valid residential location is required.', type: 'error' });
      return;
    }

    if (profileForm.hasBacklogs === true) {
      const c = parseInt(profileForm.backlogCount, 10);
      if (isNaN(c) || c < 1 || String(profileForm.backlogCount).includes('.')) {
        setToastMessage({ text: 'Number of backlogs must be a positive whole number (at least 1).', type: 'error' });
        return;
      }
    }

    if (activeStudent?.id) {
      setIsSavingProfile(true);
      try {
        const payload = {
          fullName: profileForm.name.trim(),
          name: profileForm.name.trim(),
          email: profileForm.email.trim(),
          phoneNumber: profileForm.phone.trim(),
          phone: profileForm.phone.trim(),
          location: profileForm.location.trim(),
          currentYear: parseInt(profileForm.currentYear, 10),
          currentTerm: parseInt(profileForm.currentTerm, 10)
        };

        if (profileForm.hasBacklogs !== null && profileForm.hasBacklogs !== undefined) {
          payload.hasBacklogs = Boolean(profileForm.hasBacklogs);
          payload.backlogCount = profileForm.hasBacklogs ? parseInt(profileForm.backlogCount, 10) : 0;
        }

        const res = await updateStudentProfile(activeStudent.id, payload);

        if (res?.success) {
          setIsProfileDirty(false);
          setToastMessage({
            text: 'Profile changes saved and verified in database!',
            type: 'success'
          });
          setTimeout(() => setToastMessage(null), 3500);
        } else {
          setToastMessage({
            text: res?.error || 'Failed to update student profile.',
            type: 'error'
          });
          // Form values preserved so user can retry
        }
      } catch (err) {
        setToastMessage({
          text: err?.message || 'Network error updating profile. Please retry.',
          type: 'error'
        });
      } finally {
        setIsSavingProfile(false);
      }
    }
  };

  const handleCancelProfile = () => {
    setProfileForm({
      name: activeStudent?.name || '',
      registerNumber: activeStudent?.registerNumber || '',
      email: activeStudent?.email || '',
      phone: activeStudent?.phone || '',
      location: activeStudent?.location || '',
      currentYear: activeStudent?.currentYear || 3,
      currentTerm: activeStudent?.currentTerm || 1,
      year: activeStudent?.year || '',
      term: activeStudent?.term || '',
      profilePhoto: activeStudent?.profilePhoto || null,
      hasBacklogs: activeStudent?.hasBacklogs ?? null,
      backlogCount: activeStudent?.backlogCount !== null && activeStudent?.backlogCount !== undefined ? String(activeStudent.backlogCount) : '',
    });
    setPhotoPreview(activeStudent?.profilePhoto || null);
    setIsProfileDirty(false);
  };

  // ==========================================
  // SECTION 3: ACADEMIC DETAILS FORM STATE
  // Explicit Save / Cancel behaviour: No automatic saving!
  // ==========================================
  const buildSemesterRecords = (existingRecords = []) => {
    return ALL_SEMESTER_TERMS.map((t) => {
      const existing = (existingRecords || []).find(
        (r) => (r.semNumber === t.semNumber || r.semesterNumber === t.semNumber || r.term === t.term || r.term === `Semester ${t.semNumber}`)
      );
      const rawVal = existing?.cgpa ?? existing?.cumulative_cgpa ?? null;
      return {
        term: t.term,
        semNumber: t.semNumber,
        semesterNumber: t.semNumber,
        cgpa: rawVal !== null && rawVal !== undefined && rawVal !== '' ? String(rawVal) : '',
        status: rawVal !== null && rawVal !== undefined && rawVal !== '' ? 'Updated' : 'Pending Entry',
        submittedAt: existing?.submittedAt || existing?.updated_at || null
      };
    });
  };

  const normalizeQualificationOption = (rawType) =>
    isDiplomaStudent(rawType) ? 'diploma' : 'intermediate';

  const [academicForm, setAcademicForm] = useState({
    sscPercentage: activeStudent?.sscPercentage || '',
    interType: normalizeQualificationOption(activeStudent?.interType),
    interPercentage: activeStudent?.interPercentage || '',
    semesterRecords: buildSemesterRecords(activeStudent?.semesterRecords || []),
  });

  const [isAcademicDirty, setIsAcademicDirty] = useState(false);

  useEffect(() => {
    setAcademicForm({
      sscPercentage: activeStudent?.sscPercentage || '',
      interType: normalizeQualificationOption(activeStudent?.interType),
      interPercentage: activeStudent?.interPercentage || '',
      semesterRecords: buildSemesterRecords(activeStudent?.semesterRecords || []),
    });
    setIsAcademicDirty(false);
  }, [activeStudent]);

  // Max completed semester number based on current year and term
  const maxCompletedSem = (activeStudent?.currentYear && activeStudent?.currentTerm)
    ? getMaxCompletedSemesters(activeStudent.currentYear, activeStudent.currentTerm)
    : getMaxCompletedSemForTerm(activeStudent?.term || '');
  const isDiplomaAcademic = isDiplomaStudent(academicForm.interType || activeStudent);
  const minApplicableAcademicSem = isDiplomaAcademic ? 3 : 1;
  const displayedAcademicTerms = useMemo(
    () => ALL_SEMESTER_TERMS.filter((t) => t.semNumber >= minApplicableAcademicSem),
    [minApplicableAcademicSem]
  );

  const handleSemesterInputChange = (semNumber, field, value) => {
    // Only allow numbers and decimal point, max 5 characters (e.g. 10.00)
    const sanitized = value.replace(/[^0-9.]/g, '');
    // Prevent multiple decimals
    const parts = sanitized.split('.');
    const cleanValue = parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : sanitized;

    setAcademicForm((prev) => {
      const records = Array.isArray(prev.semesterRecords) ? [...prev.semesterRecords] : buildSemesterRecords([]);
      const idx = records.findIndex((r) => r.semNumber === semNumber || r.semesterNumber === semNumber);
      if (idx >= 0) {
        records[idx] = {
          ...records[idx],
          [field]: cleanValue,
          status: cleanValue.trim() !== '' ? 'Updated' : 'Pending Entry'
        };
      } else {
        records.push({
          term: `Term ${semNumber}`,
          semNumber,
          semesterNumber: semNumber,
          [field]: cleanValue,
          status: cleanValue.trim() !== '' ? 'Updated' : 'Pending Entry'
        });
      }
      return { ...prev, semesterRecords: records };
    });
    setIsAcademicDirty(true);
  };

  const handleSaveAcademicDetails = async (e) => {
    e.preventDefault();
    if (!activeStudent?.id) return;

    // Validate all entered CGPAs for applicable completed eligible semesters
    const validRecordsToSave = [];
    for (const rec of academicForm.semesterRecords) {
      const semNum = rec.semNumber || rec.semesterNumber;
      if (semNum < minApplicableAcademicSem) {
        continue; // Diploma lateral-entry excludes Semester 1 and Semester 2
      }
      if (semNum <= maxCompletedSem) {
        const val = String(rec.cgpa || '').trim();
        if (val !== '') {
          const num = parseFloat(val);
          if (isNaN(num) || num < 0.00 || num > 10.00) {
            setToastMessage({
              text: `Invalid CGPA for Semester ${semNum}. Value must be between 0.00 and 10.00.`,
              type: 'error'
            });
            return;
          }
          if (val.includes('.') && val.split('.')[1].length > 2) {
            setToastMessage({
              text: `Invalid format for Semester ${semNum}. Maximum 2 decimal places allowed.`,
              type: 'error'
            });
            return;
          }
          validRecordsToSave.push({
            semNumber: semNum,
            semesterNumber: semNum,
            cumulativeCgpa: Math.round(num * 100) / 100,
            cgpa: Math.round(num * 100) / 100
          });
        }
      } else {
        // Future semester submission guard
        const val = String(rec.cgpa || '').trim();
        if (val !== '') {
          setToastMessage({
            text: `Semester ${semNum} is not yet completed. Future semester CGPAs cannot be submitted.`,
            type: 'error'
          });
          return;
        }
      }
    }

    setIsSavingAcademic(true);
    try {
      const payload = {
        sscPercentage: academicForm.sscPercentage !== '' ? parseFloat(academicForm.sscPercentage) : undefined,
        qualificationType: academicForm.interType,
        intermediatePercentage: academicForm.interPercentage !== '' ? parseFloat(academicForm.interPercentage) : undefined,
        semesterRecords: validRecordsToSave
      };

      const res = await updateStudentAcademicDetails(activeStudent.id, payload);
      if (res?.success) {
        setIsAcademicDirty(false);
        setToastMessage({
          text: 'Academic details and semester CGPAs saved successfully!',
          type: 'success'
        });
        setTimeout(() => setToastMessage(null), 3500);
      } else {
        setToastMessage({
          text: res?.error || 'Failed to save academic details.',
          type: 'error'
        });
      }
    } catch (err) {
      setToastMessage({
        text: err?.message || 'Network error saving academic details. Please retry.',
        type: 'error'
      });
    } finally {
      setIsSavingAcademic(false);
    }
  };

  const handleCancelAcademicDetails = () => {
    setAcademicForm({
      sscPercentage: activeStudent?.sscPercentage || '',
      interType: normalizeQualificationOption(activeStudent?.interType),
      interPercentage: activeStudent?.interPercentage || '',
      semesterRecords: buildSemesterRecords(activeStudent?.semesterRecords || []),
    });
    setIsAcademicDirty(false);
  };

  // ==========================================
  // SECTION 4: DIRECT SEMESTER SUBMISSION STATUS
  // Computed directly from student's saved CGPA records & standing (zero campaign dependency)
  // ==========================================
  const semesterStatusList = useMemo(() => {
    if (!activeStudent) return [];
    return ALL_SEMESTER_CONFIG.map((cfg) => {
      const cgpaInfo = getSemesterCgpaDisplay(activeStudent, cfg.semNumber);
      const statusInfo = getSemesterUpdateStatus(activeStudent, cfg.semNumber);
      const isApplicable = statusInfo.isApplicable !== false;
      const isOngoing = isApplicable && cfg.semNumber === maxCompletedSem + 1;
      const savedRec = (activeStudent.semesterRecords || []).find(
        (r) => (r.semNumber === cfg.semNumber || r.semesterNumber === cfg.semNumber)
      );
      return {
        ...cfg,
        cgpaDisplay: cgpaInfo.display,
        numericCgpa: cgpaInfo.numericCgpa,
        isApplicable,
        isEligible: cgpaInfo.isEligible,
        isOngoing,
        status: isOngoing ? 'Ongoing (Current)' : statusInfo.status,
        badgeClass: isOngoing
          ? 'bg-blue-100 text-blue-800 border-blue-200 font-bold'
          : statusInfo.badgeClass,
        updatedAt: savedRec?.submittedAt || savedRec?.updated_at || null
      };
    });
  }, [activeStudent, maxCompletedSem]);

  const eligibleSemestersCount = useMemo(() => {
    return semesterStatusList.filter((item) => item.isEligible).length;
  }, [semesterStatusList]);

  const pendingEligibleSemesters = useMemo(() => {
    return semesterStatusList.filter((item) => item.isEligible && item.status === 'Pending Submission');
  }, [semesterStatusList]);

  const submittedEligibleCount = useMemo(() => {
    return semesterStatusList.filter((item) => item.isEligible && item.status === 'Submitted').length;
  }, [semesterStatusList]);

  const latestAcademics = useMemo(() => {
    return activeStudent ? getStudentLatestAcademics(activeStudent) : {};
  }, [activeStudent]);

  const handleLogout = () => {
    logout();
    navigate('/student/login');
  };

  // Loading or recoverable error state when activeStudent is resolving
  if (!activeStudent) {
    if (!loading) {
      return (
        <div className="app-shell bg-[#E8E0CF] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-3xl shadow-xl border border-[#D4CAB4] p-6 sm:p-8 text-center space-y-5">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 mx-auto flex items-center justify-center">
              <AlertCircle className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                Unable to Load Student Workspace
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                {sessionError?.message || 'Unable to retrieve your student profile from the server. Please retry or sign in again.'}
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => retryAuth?.()}
                className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#5E8881] hover:bg-[#4A6F68] text-white text-xs font-bold shadow-md transition-all cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Retry</span>
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-all cursor-pointer"
              >
                <LogOut className="w-4 h-4 text-[#E8213A]" />
                <span>Back to Login</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="app-shell bg-[#E8E0CF] flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-4 border-[#3D0C1A] border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-semibold text-[#3D0C1A]">Loading student workspace...</p>
        </div>
      </div>
    );
  }

  // ==========================================
  // ONBOARDING WORKFLOW GUARDS
  // 1. Mandatory First-Login Password Change
  // 2. Mandatory Student Profile Completion
  // ==========================================
  if (activeStudent?.mustChangePassword) {
    return (
      <StudentChangePasswordView
        student={activeStudent}
        onPasswordChanged={async (newPassword) => {
          const res = await changeStudentPassword(activeStudent.id, newPassword);
          if (res?.success) {
            setToastMessage('Password updated successfully! Please now complete your student profile.');
            setTimeout(() => setToastMessage(null), 4000);
          }
          return res;
        }}
        onLogout={handleLogout}
      />
    );
  }

  if (activeStudent?.onboardingStatus === 'Profile Pending') {
    return (
      <StudentCompleteProfileView
        student={activeStudent}
        onCompleteProfile={async (profileData) => {
          const res = await completeStudentOnboarding(activeStudent.id, profileData);
          if (res?.success) {
            setToastMessage('Welcome! Your profile has been completed and saved successfully.');
            setTimeout(() => setToastMessage(null), 5000);
          }
          return res;
        }}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="app-shell bg-[#E8E0CF] text-[#1F2926] font-sans antialiased">
      {/* ============================================================== */}
      {/* MOBILE FLOATING GLASSMORPHISM PILL NAVIGATION (md:hidden)      */}
      {/* ============================================================== */}
      <header
        aria-label="Student Mobile Navigation"
        className="fixed top-3 inset-x-3 z-50 md:hidden bg-white/90 backdrop-blur-xl border border-white/60 shadow-lg rounded-full px-3 py-1.5 flex items-center justify-between max-w-[calc(100vw-24px)] mx-auto"
      >
        {/* Left: Student Identity Badge */}
        <div className="flex items-center gap-1.5 pl-1">
          <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-[#5E8881] text-white shadow-xs">
            STUDENT
          </span>
        </div>

        {/* Center: 4 Floating Navigation Icons */}
        <nav className="flex items-center gap-1 sm:gap-2">
          {/* 1. My Dashboard */}
          <button
            type="button"
            onClick={() => setActiveTab('dashboard')}
            aria-label="My Dashboard"
            title="My Dashboard"
            className={`p-2 rounded-full transition-all cursor-pointer flex items-center justify-center ${
              activeTab === 'dashboard'
                ? 'bg-[#5E8881] text-white shadow-sm ring-1 ring-[#E8213A]'
                : 'text-slate-600 hover:text-slate-900 active:scale-95'
            }`}
          >
            <Home className="w-4 h-4" />
          </button>

          {/* 2. My Portfolio */}
          <button
            type="button"
            onClick={() => setActiveTab('profile')}
            aria-label="My Portfolio"
            title="My Portfolio"
            className={`p-2 rounded-full transition-all cursor-pointer flex items-center justify-center relative ${
              activeTab === 'profile'
                ? 'bg-[#5E8881] text-white shadow-sm ring-1 ring-[#E8213A]'
                : 'text-slate-600 hover:text-slate-900 active:scale-95'
            }`}
          >
            <User className="w-4 h-4" />
            {isProfileDirty && (
              <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#E8213A] ring-1 ring-white"></span>
            )}
          </button>

          {/* 3. Academic Details */}
          <button
            type="button"
            onClick={() => setActiveTab('academics')}
            aria-label="Academic Details"
            title="Academic Details"
            className={`p-2 rounded-full transition-all cursor-pointer flex items-center justify-center relative ${
              activeTab === 'academics'
                ? 'bg-[#5E8881] text-white shadow-sm ring-1 ring-[#E8213A]'
                : 'text-slate-600 hover:text-slate-900 active:scale-95'
            }`}
          >
            <BookOpen className="w-4 h-4" />
            {isAcademicDirty && (
              <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#E8213A] ring-1 ring-white"></span>
            )}
          </button>

          {/* 4. Submission Status */}
          <button
            type="button"
            onClick={() => setActiveTab('status')}
            aria-label="Submission Status"
            title="Submission Status"
            className={`p-2 rounded-full transition-all cursor-pointer flex items-center justify-center relative ${
              activeTab === 'status'
                ? 'bg-[#5E8881] text-white shadow-sm ring-1 ring-[#E8213A]'
                : 'text-slate-600 hover:text-slate-900 active:scale-95'
            }`}
          >
            <Clock className="w-4 h-4" />
            {pendingEligibleSemesters.length > 0 && (
              <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#E8213A] ring-1 ring-white"></span>
            )}
          </button>
        </nav>

        {/* Right: Logout Icon */}
        <button
          type="button"
          onClick={handleLogout}
          aria-label="Logout"
          title="Logout"
          className="p-1.5 rounded-full text-slate-500 hover:text-rose-600 active:scale-95 transition-colors cursor-pointer"
        >
          <LogOut className="w-4 h-4 text-[#E8213A]" />
        </button>
      </header>

      {/* Mobile Branding Bar (Below floating navigation, md:hidden) */}
      <div className="md:hidden px-3 pt-16 pb-2 w-full max-w-full min-w-0">
        <div className="flex items-center gap-2.5 p-2 rounded-2xl bg-white/70 backdrop-blur-xs border border-[#D4CAB4]/70 shadow-2xs">
          <CollegeLogo size="sm" badge />
          <div className="leading-tight flex-1 min-w-0">
            <h1 className="text-xs font-bold text-slate-900 truncate">
              {BRANDING.collegeName}
            </h1>
            <p className="text-[10px] font-semibold text-[#5E8881] truncate">
              {BRANDING.departmentName} &bull; Student Portal
            </p>
          </div>
        </div>
      </div>

      {/* ============================================================== */}
      {/* DESKTOP TOP BAR & HORIZONTAL NAVIGATION (hidden md:block)       */}
      {/* ============================================================== */}
      <header className="hidden md:block bg-[#5E8881] text-white shadow-md sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <CollegeLogo size="sm" badge />
            <div className="leading-tight">
              <h1 className="text-xs sm:text-sm font-bold tracking-tight text-white">
                {BRANDING.collegeName}
              </h1>
              <p className="text-[11px] font-semibold text-[#F5F1E8]">
                {BRANDING.departmentName} &bull; Student Portal
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 sm:gap-4">
            <div className="hidden sm:flex flex-col text-right leading-tight">
              <span className="text-xs font-bold text-white">{activeStudent.name}</span>
              <span className="text-[10px] text-white/80 font-mono">{activeStudent.registerNumber}</span>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 active:scale-95 text-xs font-bold text-white border border-white/20 transition-all cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 text-[#E8213A]" />
              <span>Logout</span>
            </button>
          </div>
        </div>

        {/* Student Navigation Bar strictly with 4 tabs */}
        <div className="bg-[#48706A] border-t border-white/10 px-4 sm:px-8">
          <div className="max-w-6xl mx-auto flex items-center gap-1 sm:gap-3 overflow-x-auto">
            {/* 1. My Dashboard */}
            <button
              type="button"
              onClick={() => setActiveTab('dashboard')}
              className={`py-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                activeTab === 'dashboard'
                  ? 'border-[#E8213A] text-white'
                  : 'border-transparent text-white/75 hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-white" />
              <span>1. My Dashboard</span>
            </button>

            {/* 2. My Portfolio (renamed from My Profile) */}
            <button
              type="button"
              onClick={() => setActiveTab('profile')}
              className={`py-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                activeTab === 'profile'
                  ? 'border-[#E8213A] text-white'
                  : 'border-transparent text-white/75 hover:text-white'
              }`}
            >
              <User className="w-3.5 h-3.5 text-white" />
              <span>2. My Portfolio</span>
              {isProfileDirty && (
                <span className="w-2 h-2 rounded-full bg-[#E8213A]"></span>
              )}
            </button>

            {/* 3. Academic Details */}
            <button
              type="button"
              onClick={() => setActiveTab('academics')}
              className={`py-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                activeTab === 'academics'
                  ? 'border-[#E8213A] text-white'
                  : 'border-transparent text-white/75 hover:text-white'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 text-white" />
              <span>3. Academic Details</span>
              {isAcademicDirty && (
                <span className="w-2 h-2 rounded-full bg-[#E8213A]"></span>
              )}
            </button>

            {/* 4. Submission Status */}
            <button
              type="button"
              onClick={() => setActiveTab('status')}
              className={`py-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                activeTab === 'status'
                  ? 'border-[#E8213A] text-white'
                  : 'border-transparent text-white/75 hover:text-white'
              }`}
            >
              <Clock className="w-3.5 h-3.5 text-white" />
              <span>4. Submission Status</span>
              {pendingEligibleSemesters.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#E8213A] text-white font-bold">
                  {pendingEligibleSemesters.length}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Body */}
      <main className="max-w-6xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 w-full flex-1 space-y-4 sm:space-y-6 min-w-0 overflow-x-hidden">
        {/* Toast Feedback with Strict Error / Success Alert Styling */}
        {toastMessage && (
          <div className={`p-3.5 rounded-2xl border text-xs font-semibold flex items-center justify-between shadow-sm animate-in fade-in ${
            (typeof toastMessage === 'object' && toastMessage.type === 'error')
              ? 'bg-rose-50 border-rose-300 text-rose-800'
              : 'bg-emerald-50 border-emerald-300 text-emerald-800'
          }`}>
            <div className="flex items-center gap-2">
              {(typeof toastMessage === 'object' && toastMessage.type === 'error') ? (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              )}
              <span>{typeof toastMessage === 'object' ? toastMessage.text : toastMessage}</span>
            </div>
            <button
              onClick={() => setToastMessage(null)}
              className={
                (typeof toastMessage === 'object' && toastMessage.type === 'error')
                  ? 'text-rose-700 hover:text-rose-900 cursor-pointer'
                  : 'text-emerald-700 hover:text-emerald-900 cursor-pointer'
              }
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <ErrorBoundary compact onReset={() => setActiveTab('dashboard')}>
        {/* ============================================================== */}
        {/* TAB 1: MY DASHBOARD                                            */}
        {/* ============================================================== */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            {/* Welcome Banner */}
            <div className="bg-white rounded-3xl p-5 sm:p-8 border border-[#D4CAB4] shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-5 sm:gap-6 overflow-hidden">
              <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1">
                <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl overflow-hidden bg-slate-100 border-2 border-[#7FA8A1] shadow-sm flex items-center justify-center text-slate-400 font-bold text-base sm:text-lg shrink-0">
                  {activeStudent.profilePhoto ? (
                    <img src={activeStudent.profilePhoto} alt={activeStudent.name} className="w-full h-full object-cover" />
                  ) : (
                    <span>{activeStudent.name ? activeStudent.name.substring(0, 2).toUpperCase() : 'ST'}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <h2 className="text-base sm:text-xl font-bold text-slate-900 truncate max-w-full">
                      Welcome, {activeStudent.name}
                    </h2>
                    <span className="px-2 py-0.5 rounded-md bg-[#7FA8A1]/20 text-[#3D6660] text-[11px] sm:text-xs font-mono font-bold shrink-0">
                      {activeStudent.registerNumber}
                    </span>
                  </div>
                  <p className="text-[11px] sm:text-xs text-slate-600 mt-1 font-medium truncate">
                    {activeStudent.batch || getBatchLabel(activeStudent.currentYear)} &bull; Term {activeStudent.currentTerm || 1} &bull; {BRANDING.departmentAbbr}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setActiveTab('profile')}
                  className="px-3.5 sm:px-4 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-xs font-bold text-slate-700 transition-colors cursor-pointer"
                >
                  Edit Profile
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('academics')}
                  className="px-3.5 sm:px-4 py-2 rounded-xl bg-[#5E8881] hover:bg-[#4A6F68] text-white text-xs font-bold shadow-sm transition-colors cursor-pointer"
                >
                  Academic Details
                </button>
              </div>
            </div>

            {/* Academic Highlights Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 text-xs">
              <div className="bg-white rounded-2xl p-4 border border-[#D4CAB4] shadow-sm">
                <span className="text-slate-500 font-bold block">Current Term</span>
                <div className="text-2xl font-extrabold text-slate-900 mt-1">
                  {activeStudent.term}
                </div>
                <span className="text-[10px] text-slate-400">{activeStudent.year} Cohort</span>
              </div>

              <div className="bg-white rounded-2xl p-4 border border-[#D4CAB4] shadow-sm">
                <span className="text-slate-500 font-bold block">Latest Completed</span>
                <div className="text-2xl font-extrabold text-[#5E8881] mt-1">
                  {latestAcademics.displaySemester || (latestAcademics.latestSemester ? `Sem ${latestAcademics.latestSemester}` : 'Not Provided')}
                </div>
                <span className="text-[10px] text-slate-400">Recorded semester</span>
              </div>

              <div className="bg-white rounded-2xl p-4 border border-[#D4CAB4] shadow-sm">
                <span className="text-slate-500 font-bold block">Prior Education</span>
                <div className="text-base font-extrabold text-slate-900 mt-1">
                  <span>{activeStudent.sscPercentage}%</span>
                  <span className="text-slate-400 font-normal"> / </span>
                  <span className="text-[#5E8881]">{activeStudent.interPercentage}%</span>
                </div>
                <span className="text-[10px] text-slate-400">SSC / {getQualificationLabel(activeStudent)}</span>
              </div>

              <div className="bg-white rounded-2xl p-4 border border-[#D4CAB4] shadow-sm">
                <span className="text-slate-500 font-bold block">Latest CGPA</span>
                <div className="text-2xl font-extrabold text-emerald-700 mt-1">
                  {latestAcademics.displayCgpa || (latestAcademics.latestCgpa !== null ? Number(latestAcademics.latestCgpa).toFixed(2) : 'Not Provided')}
                </div>
                <span className="text-[10px] text-slate-400">Cumulative score</span>
              </div>

              <div className="bg-white rounded-2xl p-4 border border-[#D4CAB4] shadow-sm">
                <span className="text-slate-500 font-bold block">Backlogs</span>
                <div className="text-base font-extrabold mt-1">
                  {(activeStudent.hasBacklogs === false || activeStudent.has_backlogs === false) ? (
                    <span className="text-emerald-700 font-bold">No Backlogs</span>
                  ) : (activeStudent.hasBacklogs === true || activeStudent.has_backlogs === true) ? (
                    <span className="text-rose-700 font-bold">
                      {(activeStudent.backlogCount ?? activeStudent.backlog_count) > 0
                        ? `${activeStudent.backlogCount ?? activeStudent.backlog_count} Backlog${(activeStudent.backlogCount ?? activeStudent.backlog_count) > 1 ? 's' : ''}`
                        : '1 Backlog'}
                    </span>
                  ) : (
                    <span className="text-slate-500 font-medium">Not Provided</span>
                  )}
                </div>
                <span className="text-[10px] text-slate-400">Academic Standing</span>
              </div>
            </div>

            {/* Direct Eligible Semester Submission Reminder (No Campaign Dependency) */}
            {pendingEligibleSemesters.length > 0 ? (
              <div className="p-5 rounded-3xl border border-[#E8213A]/40 bg-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#E8213A] text-white shadow-md shadow-[#E8213A]/20 flex items-center justify-center flex-shrink-0 mt-0.5">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm text-slate-900">
                        Pending Semester CGPA Entries
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#E8213A]/15 text-[#E8213A]">
                        {pendingEligibleSemesters.length} Eligible Semester{pendingEligibleSemesters.length > 1 ? 's' : ''} Pending
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Please enter your verified CGPA for completed semester{pendingEligibleSemesters.length > 1 ? 's' : ''}:{' '}
                      <strong>{pendingEligibleSemesters.map((s) => `Term ${s.term}`).join(', ')}</strong>.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab('academics')}
                  className="px-4 py-2 rounded-xl bg-[#E8213A] hover:bg-[#C7152D] text-white font-bold text-xs shadow-md transition-all self-start sm:self-auto cursor-pointer flex items-center gap-1.5 shrink-0"
                >
                  <span>Enter Semester CGPA</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : eligibleSemestersCount > 0 && (
              <div className="p-4 rounded-3xl border border-emerald-300 bg-emerald-50 text-emerald-950 shadow-sm flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center flex-shrink-0">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <span className="font-bold text-xs sm:text-sm block">
                    All Eligible Semester CGPAs Submitted
                  </span>
                  <span className="text-[11px] text-emerald-800">
                    Your academic records up to Semester {maxCompletedSem} are recorded and synchronized with the department.
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ============================================================== */}
        {/* TAB 2: MY PROFILE (FULL EDITING WITH SAVE / CANCEL)            */}
        {/* ============================================================== */}
        {activeTab === 'profile' && (
          <div className="bg-white rounded-3xl p-6 sm:p-8 border border-[#D4CAB4] shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                  Student Portfolio &amp; Profile Details
                </h3>
                <p className="text-xs text-slate-500">
                  Full editing enabled. Changes are only applied when you click explicit "Save Changes".
                </p>
              </div>

              {isProfileDirty && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold animate-pulse">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Unsaved changes present
                </span>
              )}
            </div>

            <form onSubmit={handleSaveProfile} className="space-y-6">
              {/* Profile Photo Picker & Preview */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-2">
                  Profile Photo
                </label>
                <div className="flex flex-col sm:flex-row sm:items-center gap-5">
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden bg-slate-100 border-2 border-[#7FA8A1] shadow-sm flex items-center justify-center text-slate-400 font-bold shrink-0 relative">
                    {photoPreview ? (
                      <img src={photoPreview} alt="Preview" className="w-full h-full object-cover" />
                    ) : (
                      <User className="w-10 h-10 text-[#5E8881]" />
                    )}
                    {isPhotoUploading && (
                      <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                        <Loader2 className="w-6 h-6 text-white animate-spin" />
                      </div>
                    )}
                  </div>
                  <div className="space-y-2">
                    <label
                      htmlFor="profile-photo-input"
                      className={`inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#5E8881] hover:bg-[#4A6F68] text-white text-xs font-bold shadow-sm transition-colors ${
                        isPhotoUploading ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                      }`}
                    >
                      {isPhotoUploading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Uploading Image...</span>
                        </>
                      ) : (
                        <>
                          <Camera className="w-4 h-4" />
                          <span>{photoPreview ? 'Change Photo' : 'Select Photo'}</span>
                        </>
                      )}
                      <input
                        id="profile-photo-input"
                        type="file"
                        accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                        disabled={isPhotoUploading}
                        onChange={handlePhotoSelect}
                        className="hidden"
                      />
                    </label>
                    <p className="text-[11px] text-slate-500">
                      Supports JPG, JPEG, and PNG (Max 100 KB). Your profile photo is securely stored.
                    </p>
                    {photoError && (
                      <p role="alert" className="text-[11px] text-rose-700 font-semibold">
                        {photoError}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Editable Fields Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                {/* Full Name */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1" htmlFor="prof-name">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="prof-name"
                    type="text"
                    required
                    value={profileForm.name}
                    onChange={(e) => handleProfileFieldChange('name', e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300 outline-none focus:ring-1 focus:ring-[#5E8881] text-sm font-semibold"
                  />
                </div>

                {/* Register Number (Institutional ID - Read-only) */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1" htmlFor="prof-regno">
                    Register Number (Institutional ID)
                  </label>
                  <input
                    id="prof-regno"
                    type="text"
                    readOnly
                    disabled
                    value={profileForm.registerNumber}
                    className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-100 text-slate-600 font-mono font-bold cursor-not-allowed text-sm"
                  />
                </div>

                {/* Email */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1" htmlFor="prof-email">
                    Personal Email <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="prof-email"
                    type="email"
                    required
                    value={profileForm.email}
                    onChange={(e) => handleProfileFieldChange('email', e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300 outline-none focus:ring-1 focus:ring-[#5E8881]"
                  />
                </div>

                {/* Contact Number */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1" htmlFor="prof-phone">
                    Contact Phone Number <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="prof-phone"
                    type="tel"
                    required
                    value={profileForm.phone}
                    onChange={(e) => handleProfileFieldChange('phone', e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300 outline-none focus:ring-1 focus:ring-[#5E8881]"
                  />
                </div>

                {/* Location */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1" htmlFor="prof-loc">
                    Current Location / Town <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="prof-loc"
                    type="text"
                    required
                    value={profileForm.location}
                    onChange={(e) => handleProfileFieldChange('location', e.target.value)}
                    placeholder="e.g. Bhimavaram, Vijayawada, Guntur..."
                    className="w-full p-2.5 rounded-xl border border-slate-300 outline-none focus:ring-1 focus:ring-[#5E8881]"
                  />
                </div>

                {/* Backlog Status */}
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 sm:col-span-2 space-y-2.5">
                  <label className="block font-bold text-slate-800 text-xs">
                    Do you have any backlogs? <span className="text-red-500">*</span>
                  </label>
                  <div className="flex items-center gap-6">
                    <label className="flex items-center gap-2 cursor-pointer font-bold text-xs text-slate-700">
                      <input
                        type="radio"
                        name="prof-has-backlogs"
                        checked={profileForm.hasBacklogs === true}
                        onChange={() => {
                          handleProfileFieldChange('hasBacklogs', true);
                          if (!profileForm.backlogCount || profileForm.backlogCount === '0') {
                            handleProfileFieldChange('backlogCount', '1');
                          }
                        }}
                        className="w-4 h-4 text-[#5E8881] focus:ring-[#5E8881]"
                      />
                      <span>Yes</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer font-bold text-xs text-slate-700">
                      <input
                        type="radio"
                        name="prof-has-backlogs"
                        checked={profileForm.hasBacklogs === false}
                        onChange={() => {
                          handleProfileFieldChange('hasBacklogs', false);
                          handleProfileFieldChange('backlogCount', '0');
                        }}
                        className="w-4 h-4 text-[#5E8881] focus:ring-[#5E8881]"
                      />
                      <span>No</span>
                    </label>
                  </div>

                  {profileForm.hasBacklogs === true && (
                    <div className="pt-1 max-w-xs">
                      <label htmlFor="prof-backlog-count" className="block font-bold text-slate-700 mb-1 text-xs">
                        Number of Backlogs <span className="text-red-500">*</span>
                      </label>
                      <input
                        id="prof-backlog-count"
                        type="number"
                        min="1"
                        step="1"
                        value={profileForm.backlogCount}
                        onChange={(e) => handleProfileFieldChange('backlogCount', e.target.value)}
                        placeholder="e.g. 1, 2, 3..."
                        className="w-full p-2.5 rounded-xl border border-slate-300 bg-white font-bold text-slate-900 outline-none focus:ring-1 focus:ring-[#5E8881]"
                      />
                    </div>
                  )}
                </div>

                {/* Academic Year & Batch Selection */}
                <div>
                  <label htmlFor="prof-year" className="block font-bold text-slate-700 mb-1 text-xs">
                    Current Academic Year &amp; Batch <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="prof-year"
                    value={profileForm.currentYear}
                    onChange={(e) => {
                      const yr = parseInt(e.target.value, 10);
                      handleProfileFieldChange('currentYear', yr);
                    }}
                    className="w-full p-2.5 rounded-xl border border-slate-300 bg-white font-semibold text-slate-900 outline-none focus:ring-1 focus:ring-[#5E8881]"
                  >
                    <option value={2}>2nd Year (2025 Batch)</option>
                    <option value={3}>3rd Year (2024 Batch)</option>
                    <option value={4}>4th Year (2023 Batch)</option>
                  </select>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Batch: <span className="font-bold text-[#5E8881]">{getBatchLabel(profileForm.currentYear)}</span>
                  </p>
                </div>

                {/* Current Semester / Term */}
                <div className="sm:col-span-2">
                  <label htmlFor="prof-term" className="block font-bold text-slate-700 mb-1 text-xs">
                    Current Semester / Term <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="prof-term"
                    value={profileForm.currentTerm}
                    onChange={(e) => {
                      const tr = parseInt(e.target.value, 10);
                      handleProfileFieldChange('currentTerm', tr);
                    }}
                    className="w-full p-2.5 rounded-xl border border-slate-300 bg-white font-semibold text-slate-900 outline-none focus:ring-1 focus:ring-[#5E8881]"
                  >
                    <option value={1}>Term 1 ({profileForm.currentYear}-1)</option>
                    <option value={2}>Term 2 ({profileForm.currentYear}-2)</option>
                  </select>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Selected Standing: <span className="font-bold text-[#5E8881]">Term {profileForm.currentTerm} ({profileForm.currentYear}-{profileForm.currentTerm})</span>
                  </p>
                </div>
              </div>

              {/* Explicit Action Buttons: Save Changes & Cancel */}
              <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={handleCancelProfile}
                  disabled={isSavingProfile || isPhotoUploading}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer text-center"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingProfile || isPhotoUploading}
                  className="px-6 py-2.5 rounded-xl bg-[#5E8881] hover:bg-[#4A6F68] disabled:opacity-50 text-white font-bold text-xs shadow-md transition-all cursor-pointer flex items-center justify-center gap-1.5"
                >
                  {isSavingProfile ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving Changes...</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-4 h-4" />
                      <span>Save Changes</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* ============================================================== */}
        {/* TAB 3: ACADEMIC DETAILS (CGPA FOR ELIGIBLE COMPLETED TERMS) */}
        {/* ============================================================== */}
        {activeTab === 'academics' && (
          <div className="bg-white rounded-3xl p-6 sm:p-8 border border-[#D4CAB4] shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                  Student Academic Details &amp; Semester Records
                </h3>
                <p className="text-xs text-slate-500">
                  Students may update completed semesters at any time. Changes persist upon clicking "Save Academic Details".
                </p>
              </div>

              {isAcademicDirty && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold animate-pulse">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Unsaved academic updates
                </span>
              )}
            </div>

            <form onSubmit={handleSaveAcademicDetails} className="space-y-6 text-xs">
              {/* SSC & Intermediate / Diploma Section */}
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4">
                {/* SSC % */}
                <div>
                  <label className="block font-bold text-slate-800 mb-1" htmlFor="acad-ssc">
                    SSC Percentage (%)
                  </label>
                  <input
                    id="acad-ssc"
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    required
                    value={academicForm.sscPercentage}
                    onChange={(e) => {
                      setAcademicForm((prev) => ({ ...prev, sscPercentage: e.target.value }));
                      setIsAcademicDirty(true);
                    }}
                    className="w-full p-2 rounded-xl border border-slate-300 bg-white font-bold"
                  />
                </div>

                {/* Education Type: Intermediate or Diploma */}
                <div>
                  <label className="block font-bold text-slate-800 mb-1" htmlFor="acad-inter-type">
                    Pre-University Education Type
                  </label>
                  <select
                    id="acad-inter-type"
                    value={academicForm.interType}
                    onChange={(e) => {
                      setAcademicForm((prev) => ({ ...prev, interType: e.target.value }));
                      setIsAcademicDirty(true);
                    }}
                    className="w-full p-2 rounded-xl border border-slate-300 bg-white font-bold"
                  >
                    <option value="intermediate">Intermediate (10+2)</option>
                    <option value="diploma">Diploma (Polytechnic)</option>
                  </select>
                </div>

                {/* Percentage */}
                <div>
                  <label className="block font-bold text-slate-800 mb-1" htmlFor="acad-inter-pct">
                    {isDiplomaAcademic ? 'Diploma (Polytechnic) Percentage (%)' : 'Intermediate Percentage (%)'}
                  </label>
                  <input
                    id="acad-inter-pct"
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    required
                    value={academicForm.interPercentage}
                    onChange={(e) => {
                      setAcademicForm((prev) => ({ ...prev, interPercentage: e.target.value }));
                      setIsAcademicDirty(true);
                    }}
                    className="w-full p-2 rounded-xl border border-slate-300 bg-white font-bold"
                  />
                </div>
              </div>

              {/* Exact Eligibility Notice */}
              <div className="p-3.5 rounded-2xl bg-[#E8E0CF]/60 border border-[#D4CAB4] flex items-start gap-2.5">
                <Info className="w-4 h-4 text-[#5E8881] flex-shrink-0 mt-0.5" />
                <div className="text-slate-700 space-y-0.5">
                  <p className="font-semibold text-slate-900">
                    Semester Eligibility Rules ({activeStudent.term} Student):
                  </p>
                  <p className="text-[11px] text-slate-600">
                    {isDiplomaAcademic ? (
                      <>
                        Polytechnic / Diploma lateral-entry students begin B.Tech academic records from <strong>Semester 2-1 (Sem 3)</strong> onwards. Semester 1-1 and Semester 1-2 are <strong>Not Applicable</strong> and excluded.{' '}
                        {eligibleSemestersCount > 0
                          ? `As a ${activeStudent.term} student, you can enter verified CGPA from Semester 2-1 up to Semester ${maxCompletedSem}.`
                          : 'No completed B.Tech semesters require CGPA entry yet.'}
                      </>
                    ) : (
                      <>
                        As a {activeStudent.term} student, you are eligible to enter and update completed semesters up to Semester {maxCompletedSem}. You are not asked to enter ongoing or future semester marks.
                      </>
                    )}
                  </p>
                </div>
              </div>

              {/* DESKTOP VIEW: Semester Table with CGPA Input Field (hidden md:block) */}
              <div className="hidden md:block overflow-x-auto rounded-2xl border border-slate-200">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100/80 text-slate-800 border-b border-slate-200">
                      <th className="py-3 px-4 font-bold">Semester</th>
                      <th className="py-3 px-3 font-bold">Term</th>
                      <th className="py-3 px-4 font-bold">CGPA</th>
                      <th className="py-3 px-3 font-bold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {displayedAcademicTerms.map((termDef) => {
                      const record = academicForm.semesterRecords.find((r) => r.semNumber === termDef.semNumber || r.semesterNumber === termDef.semNumber) || {
                        term: termDef.term,
                        semNumber: termDef.semNumber,
                        semesterNumber: termDef.semNumber,
                        cgpa: '',
                        status: 'Pending Entry'
                      };

                      const isCompletedEligible = termDef.semNumber <= maxCompletedSem;
                      const isOngoing = termDef.semNumber === maxCompletedSem + 1;
                      const hasCgpa = record.cgpa !== null && record.cgpa !== undefined && String(record.cgpa).trim() !== '';

                      return (
                        <tr key={termDef.term} className={isCompletedEligible ? 'hover:bg-slate-50' : 'bg-slate-50/50'}>
                          <td className="py-3 px-4 font-bold text-slate-900">
                            {termDef.title}
                          </td>
                          <td className="py-3 px-3 font-mono font-bold text-[#5E8881]">
                            {termDef.term}
                          </td>

                          {/* CGPA Input (Eligible Completed Semesters Only) */}
                          <td className="py-2.5 px-4">
                            {isCompletedEligible ? (
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder="e.g. 8.50"
                                value={record.cgpa !== null && record.cgpa !== undefined ? record.cgpa : ''}
                                onChange={(e) => handleSemesterInputChange(termDef.semNumber, 'cgpa', e.target.value)}
                                className="w-28 p-1.5 rounded-lg border border-slate-300 bg-white font-bold text-emerald-700 outline-none focus:ring-1 focus:ring-[#5E8881]"
                              />
                            ) : (
                              <span className="text-slate-400 font-medium">
                                {isOngoing ? 'Current Ongoing' : 'Not Yet Eligible'}
                              </span>
                            )}
                          </td>

                          {/* Status */}
                          <td className="py-3 px-3">
                            {isCompletedEligible ? (
                              hasCgpa ? (
                                <span className="inline-block px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                  Updated
                                </span>
                              ) : (
                                <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]">
                                  Pending Entry
                                </span>
                              )
                            ) : isOngoing ? (
                              <span className="inline-block px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 font-bold text-[10px]">
                                Ongoing (Current)
                              </span>
                            ) : (
                              <span className="inline-block px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-600 font-bold text-[10px]">
                                Not Yet Eligible
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* MOBILE DEDICATED VIEW: Semester CGPA Cards (md:hidden) */}
              <div className="md:hidden space-y-3">
                {displayedAcademicTerms.map((termDef) => {
                  const record = academicForm.semesterRecords.find((r) => r.semNumber === termDef.semNumber || r.semesterNumber === termDef.semNumber) || {
                    term: termDef.term,
                    semNumber: termDef.semNumber,
                    semesterNumber: termDef.semNumber,
                    cgpa: '',
                    status: 'Pending Entry'
                  };

                  const isCompletedEligible = termDef.semNumber <= maxCompletedSem;
                  const isOngoing = termDef.semNumber === maxCompletedSem + 1;
                  const hasCgpa = record.cgpa !== null && record.cgpa !== undefined && String(record.cgpa).trim() !== '';

                  return (
                    <div
                      key={termDef.term}
                      className={`p-3.5 rounded-2xl border transition-all ${
                        isCompletedEligible
                          ? 'bg-white border-[#D4CAB4] shadow-xs'
                          : 'bg-slate-50/70 border-slate-200/60 opacity-80'
                      }`}
                    >
                      {/* Card Top Row: Semester Title, Term badge, and Status pill */}
                      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-xs text-slate-900">{termDef.title}</span>
                          <span className="px-2 py-0.5 rounded-full font-mono font-bold text-[10px] bg-[#5E8881]/15 text-[#5E8881]">
                            Term {termDef.term}
                          </span>
                        </div>

                        {isCompletedEligible ? (
                          hasCgpa ? (
                            <span className="inline-block px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                              Updated
                            </span>
                          ) : (
                            <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]">
                              Pending Entry
                            </span>
                          )
                        ) : isOngoing ? (
                          <span className="inline-block px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 font-bold text-[10px]">
                            Ongoing (Current)
                          </span>
                        ) : (
                          <span className="inline-block px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-600 font-bold text-[10px]">
                            Not Yet Eligible
                          </span>
                        )}
                      </div>

                      {/* Card Body: CGPA Input or locked message */}
                      <div className="pt-2.5">
                        {isCompletedEligible ? (
                          <div className="space-y-1">
                            <label
                              htmlFor={`m-cgpa-${termDef.term}`}
                              className="block text-[11px] font-bold text-slate-700"
                            >
                              Enter Verified CGPA:
                            </label>
                            <input
                              id={`m-cgpa-${termDef.term}`}
                              type="text"
                              inputMode="decimal"
                              placeholder="e.g. 8.50"
                              value={record.cgpa !== null && record.cgpa !== undefined ? record.cgpa : ''}
                              onChange={(e) => handleSemesterInputChange(termDef.semNumber, 'cgpa', e.target.value)}
                              className="w-full p-2.5 rounded-xl border border-slate-300 bg-white font-extrabold text-sm text-emerald-800 outline-none focus:ring-1 focus:ring-[#5E8881]"
                            />
                          </div>
                        ) : isOngoing ? (
                          <p className="text-[11px] text-blue-700 bg-blue-50/70 p-2 rounded-xl font-medium">
                            Currently ongoing semester. Grades will be entered after examination results.
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-500 bg-slate-100/60 p-2 rounded-xl font-medium">
                            Upcoming semester (not yet eligible).
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Explicit Action Buttons: Save Academic Details & Cancel */}
              <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={handleCancelAcademicDetails}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-50 transition-colors cursor-pointer text-center"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 rounded-xl bg-[#5E8881] hover:bg-[#4A6F68] text-white font-bold text-xs shadow-md transition-all cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Save className="w-4 h-4" />
                  <span>Save Academic Details</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* ============================================================== */}
        {/* TAB 4: DIRECT SEMESTER SUBMISSION STATUS                       */}
        {/* ============================================================== */}
        {activeTab === 'status' && (
          <div className="bg-white rounded-3xl p-5 sm:p-8 border border-[#D4CAB4] shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                  Semester Submission Status
                </h3>
                <p className="text-xs text-slate-500">
                  Real-time status of your B.Tech semester CGPA records based on your academic standing ({activeStudent.term}).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('academics')}
                className="px-4 py-2 rounded-xl bg-[#5E8881] hover:bg-[#4A6F68] text-white font-bold text-xs shadow-sm transition-all cursor-pointer inline-flex items-center gap-1.5 self-start sm:self-auto"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Update Academic Details</span>
              </button>
            </div>

            {/* Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 font-bold block text-[11px]">Eligible Completed</span>
                <span className="text-xl font-black text-slate-900 mt-0.5 block">{eligibleSemestersCount}</span>
              </div>
              <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200">
                <span className="text-emerald-700 font-bold block text-[11px]">Submitted</span>
                <span className="text-xl font-black text-emerald-800 mt-0.5 block">{submittedEligibleCount}</span>
              </div>
              <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200">
                <span className="text-amber-700 font-bold block text-[11px]">Pending Entry</span>
                <span className="text-xl font-black text-amber-800 mt-0.5 block">{pendingEligibleSemesters.length}</span>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 font-bold block text-[11px]">Latest CGPA</span>
                <span className="text-xl font-black text-[#5E8881] mt-0.5 block">
                  {latestAcademics.displayCgpa || 'Not Provided'}
                </span>
              </div>
            </div>

            {/* Semester-by-Semester Status List */}
            <div className="space-y-3">
              {semesterStatusList.map((item) => (
                <div
                  key={item.semNumber}
                  className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    !item.isEligible
                      ? 'bg-slate-50/70 border-slate-200/80 opacity-80'
                      : item.status === 'Submitted'
                      ? 'bg-emerald-50/40 border-emerald-200'
                      : 'bg-amber-50/50 border-amber-300'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-bold text-xs sm:text-sm text-slate-900">{item.title}</h4>
                      <span className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] font-bold text-[#5E8881]">
                        Term {item.term}
                      </span>
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] border ${item.badgeClass}`}>
                        {item.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600">
                      {!item.isApplicable
                        ? 'Not Applicable – Lateral Entry (Diploma students begin B.Tech academic records from Semester 2-1 onwards).'
                        : !item.isEligible
                        ? item.isOngoing
                          ? 'Currently ongoing semester — CGPA entry unlocks upon semester completion.'
                          : 'Upcoming semester — not yet eligible for submission.'
                        : item.status === 'Submitted'
                        ? `Recorded CGPA: ${item.cgpaDisplay}${item.updatedAt ? ` • Last updated ${new Date(item.updatedAt).toLocaleDateString('en-IN')}` : ''}`
                        : 'Eligible completed semester — please submit your verified CGPA.'}
                    </p>
                  </div>

                  {item.isEligible && (
                    <div className="flex items-center gap-3 self-start sm:self-auto">
                      {item.status === 'Submitted' && (
                        <span className="px-3 py-1 rounded-xl bg-emerald-100 text-emerald-900 font-mono font-extrabold text-xs">
                          CGPA: {item.cgpaDisplay}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setActiveTab('academics')}
                        className={`px-3.5 py-2 rounded-xl font-bold text-xs transition-all cursor-pointer ${
                          item.status === 'Submitted'
                            ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                            : 'bg-[#E8213A] hover:bg-[#C7152D] text-white shadow-sm'
                        }`}
                      >
                        {item.status === 'Submitted' ? 'Edit CGPA' : 'Enter CGPA'}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        </ErrorBoundary>
      </main>

      {/* Footer */}
      <AppFooter variant="student" portalLabel="Student Academic Portal" />
    </div>
  );
}
