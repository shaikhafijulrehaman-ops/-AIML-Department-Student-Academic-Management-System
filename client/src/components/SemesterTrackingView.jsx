import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Calendar,
  Search,
  Filter,
  RotateCcw,
  CheckCircle2,
  Clock,
  AlertCircle,
  Eye,
  FileText,
  FileSpreadsheet,
  Users,
  Percent,
  UserCheck,
  UserMinus,
  ChevronLeft,
  ChevronRight,
  Loader2,
  X
} from 'lucide-react';
import { ALL_SEMESTER_CONFIG } from '../utils/academicStatusUtils';
import { downloadExcelReport, downloadPdfReport, generateReportNaming } from '../utils/reportExporter';

/**
 * SemesterTrackingView
 * Direct Semester-Wise Academic Record Tracking (HOD Portal).
 * Queries public.aiml_semester_records via authenticated backend /api/hod/semester-tracking.
 * Completely replaces campaign/update-request-based tracking.
 */
export default function SemesterTrackingView({
  availableLocations = ['All'],
  fetchSemesterTracking,
  exportSemesterTracking,
  onViewStudent,
  onShowToast
}) {
  // Primary filter: Semester 1..8 (1-1 through 4-2)
  const [selectedSemester, setSelectedSemester] = useState(1);

  // Secondary HOD filters
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterYear, setFilterYear] = useState('All');
  const [filterBatch, setFilterBatch] = useState('All');
  const [filterTerm, setFilterTerm] = useState('All');
  const [filterLocation, setFilterLocation] = useState('All');
  const [filterBacklogStatus, setFilterBacklogStatus] = useState('All');
  const [filterProfileCompletion, setFilterProfileCompletion] = useState('All');
  const [showFilters, setShowFilters] = useState(false);

  // Pagination & view switcher
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [activeBucketView, setActiveBucketView] = useState('eligible'); // 'eligible' | 'submitted' | 'pending' | 'not_eligible' | 'incomplete'
  const [mobileEligibleTab, setMobileEligibleTab] = useState('pending'); // 'pending' | 'submitted'

  // Backend response state
  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [trackingState, setTrackingState] = useState({
    semesterNumber: 1,
    semesterLabel: 'Semester 1-1',
    summary: {
      totalEligibleStudents: 0,
      submittedStudents: 0,
      pendingStudents: 0,
      submissionPercentage: 0,
      notYetEligibleStudents: 0,
      academicDetailsPending: 0
    },
    pagination: {
      submitted: { total: 0, totalPages: 1 },
      pending: { total: 0, totalPages: 1 },
      notYetEligible: { total: 0, totalPages: 1 },
      academicDetailsPending: { total: 0, totalPages: 1 }
    },
    data: {
      submitted: [],
      pending: [],
      notYetEligible: [],
      academicDetailsPending: []
    }
  });

  // Debounce search input cleanly
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const semesterOptions = useMemo(() => {
    return ALL_SEMESTER_CONFIG.map((s) => ({
      value: s.semNumber,
      label: `Semester ${s.term}`,
      subLabel: `${s.title} (Sem ${s.semNumber})`
    }));
  }, []);

  const currentSemMeta = useMemo(() => {
    return ALL_SEMESTER_CONFIG.find((s) => s.semNumber === Number(selectedSemester)) || ALL_SEMESTER_CONFIG[0];
  }, [selectedSemester]);

  const loadTrackingData = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const res = await fetchSemesterTracking({
        semesterNumber: selectedSemester,
        year: filterYear,
        batch: filterBatch,
        term: filterTerm,
        location: filterLocation,
        backlogStatus: filterBacklogStatus,
        profileCompletion: filterProfileCompletion,
        search: debouncedSearch,
        page,
        pageSize
      });

      if (res?.success) {
        setTrackingState({
          semesterNumber: res.semesterNumber ?? selectedSemester,
          semesterLabel: res.semesterLabel ?? `Semester ${currentSemMeta.term}`,
          summary: res.summary || {
            totalEligibleStudents: 0,
            submittedStudents: 0,
            pendingStudents: 0,
            submissionPercentage: 0,
            notYetEligibleStudents: 0,
            academicDetailsPending: 0
          },
          pagination: res.pagination || {
            submitted: { total: 0, totalPages: 1 },
            pending: { total: 0, totalPages: 1 },
            notYetEligible: { total: 0, totalPages: 1 },
            academicDetailsPending: { total: 0, totalPages: 1 }
          },
          data: res.data || {
            submitted: [],
            pending: [],
            notYetEligible: [],
            academicDetailsPending: []
          }
        });
      } else {
        setLoadError(res?.error || 'Failed to load semester tracking data.');
      }
    } catch (err) {
      setLoadError('Unable to retrieve semester tracking records. Please retry.');
    } finally {
      setIsLoading(false);
    }
  }, [
    fetchSemesterTracking,
    selectedSemester,
    filterYear,
    filterBatch,
    filterTerm,
    filterLocation,
    filterBacklogStatus,
    filterProfileCompletion,
    debouncedSearch,
    page,
    pageSize,
    currentSemMeta.term
  ]);

  useEffect(() => {
    loadTrackingData();
  }, [loadTrackingData]);

  const handleResetFilters = () => {
    setSearchQuery('');
    setDebouncedSearch('');
    setFilterYear('All');
    setFilterBatch('All');
    setFilterTerm('All');
    setFilterLocation('All');
    setFilterBacklogStatus('All');
    setFilterProfileCompletion('All');
    setPage(1);
  };

  const activeFilterCount = useMemo(() => {
    let cnt = 0;
    if (filterYear !== 'All') cnt++;
    if (filterBatch !== 'All') cnt++;
    if (filterTerm !== 'All') cnt++;
    if (filterLocation !== 'All') cnt++;
    if (filterBacklogStatus !== 'All') cnt++;
    if (filterProfileCompletion !== 'All') cnt++;
    return cnt;
  }, [filterYear, filterBatch, filterTerm, filterLocation, filterBacklogStatus, filterProfileCompletion]);

  // Export Handler (fetches authenticated full matching list from backend)
  const handleExport = async (bucket, format) => {
    setIsExporting(true);
    try {
      const res = await exportSemesterTracking({
        semesterNumber: selectedSemester,
        year: filterYear,
        batch: filterBatch,
        term: filterTerm,
        location: filterLocation,
        backlogStatus: filterBacklogStatus,
        profileCompletion: filterProfileCompletion,
        search: debouncedSearch,
        bucket
      });

      if (!res?.success || !Array.isArray(res.data)) {
        onShowToast?.(res?.error || 'Failed to generate export dataset.', 'error');
        return;
      }

      const reportType =
        bucket === 'submitted'
          ? 'semester_submitted'
          : bucket === 'pending'
          ? 'semester_pending'
          : 'semester_complete';

      const naming = generateReportNaming({
        type: reportType,
        semesterLabel: `Semester ${currentSemMeta.term}`,
        semesterNumber: currentSemMeta.semNumber,
        appliedFilters: {
          year: filterYear,
          batch: filterBatch,
          term: filterTerm,
          location: filterLocation,
          backlogStatus: filterBacklogStatus
        }
      });

      const exportColumns = [
        { header: 'Selected Semester', accessor: 'selectedSemester' },
        { header: 'Batch', accessor: 'batch' },
        { header: 'Student Name', accessor: 'fullName' },
        { header: 'Register Number', accessor: 'registerNumber' },
        {
          header: 'CGPA',
          accessor: (row) => (row.cgpa !== null && row.cgpa !== undefined ? Number(row.cgpa).toFixed(2) : '—'),
          align: 'center'
        },
        { header: 'Submission Status', accessor: 'submissionStatus', align: 'center' }
      ];

      const params = {
        title: naming.title,
        filename: naming.filename,
        filtersDescription: naming.filtersDescription,
        columns: exportColumns,
        data: res.data
      };

      if (format === 'excel') {
        downloadExcelReport(params);
      } else {
        downloadPdfReport(params);
      }
      onShowToast?.(`Exported ${res.data.length} record(s) for Semester ${currentSemMeta.term}.`, 'success');
    } catch (err) {
      onShowToast?.('Failed to export semester report.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const formatLastUpdated = (iso) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    } catch {
      return '—';
    }
  };

  const { summary, data, pagination } = trackingState;
  const maxPagesForView = useMemo(() => {
    if (activeBucketView === 'submitted') return pagination.submitted.totalPages;
    if (activeBucketView === 'pending') return pagination.pending.totalPages;
    if (activeBucketView === 'not_eligible') return pagination.notYetEligible.totalPages;
    if (activeBucketView === 'incomplete') return pagination.academicDetailsPending.totalPages;
    return Math.max(pagination.submitted.totalPages, pagination.pending.totalPages, 1);
  }, [activeBucketView, pagination]);

  const renderPhotoAvatar = (std) => (
    <div className="w-8 h-8 rounded-full overflow-hidden bg-slate-200 border border-slate-300 flex items-center justify-center text-slate-600 font-bold text-[10px] shrink-0">
      {std.profilePhotoUrl ? (
        <img src={std.profilePhotoUrl} alt={std.fullName} className="w-full h-full object-cover" />
      ) : (
        <span>{(std.fullName && std.fullName !== 'Profile Pending' ? std.fullName.substring(0, 2) : 'ST').toUpperCase()}</span>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* ============================================================== */}
      {/* TOP BAR: SEMESTER SELECTOR + EXPORTS                           */}
      {/* ============================================================== */}
      <div className="bg-white rounded-3xl p-4 sm:p-6 border border-[#C1C8B7] shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full bg-[#4A192B]/10 text-[#4A192B] font-bold text-xs inline-flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-[#FF6B1A]" />
                <span>Direct Semester-Wise Academic Tracking</span>
              </span>
              <span className="text-[11px] text-slate-500 font-medium">
                Source of truth: Verified CGPA records in department database
              </span>
            </div>

            {/* Primary Semester Dropdown (1-1 through 4-2 -> semester_number 1..8) */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
              <label htmlFor="hod-semester-selector" className="text-xs font-extrabold text-slate-800 shrink-0">
                Select Semester:
              </label>
              <select
                id="hod-semester-selector"
                value={selectedSemester}
                onChange={(e) => {
                  setSelectedSemester(parseInt(e.target.value, 10));
                  setPage(1);
                }}
                className="w-full sm:w-80 p-2.5 rounded-xl border-2 border-[#4A192B]/30 focus:border-[#4A192B] bg-white font-bold text-xs sm:text-sm text-[#4A192B] outline-none shadow-2xs cursor-pointer"
              >
                {semesterOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} &mdash; {opt.subLabel}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Export Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 p-1.5 rounded-xl bg-slate-50 border border-slate-200">
              <span className="text-[10px] font-bold text-slate-600 uppercase px-1.5">
                Sem {currentSemMeta.term} Report:
              </span>
              <button
                type="button"
                disabled={isExporting}
                onClick={() => handleExport('all', 'pdf')}
                className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold border border-rose-200 transition-colors cursor-pointer flex items-center gap-1 disabled:opacity-50"
                title="Download Semester Report PDF"
              >
                <FileText className="w-3.5 h-3.5 text-rose-600" />
                <span>PDF</span>
              </button>
              <button
                type="button"
                disabled={isExporting}
                onClick={() => handleExport('all', 'excel')}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold border border-emerald-200 transition-colors cursor-pointer flex items-center gap-1 disabled:opacity-50"
                title="Download Semester Report XLSX"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                <span>XLSX</span>
              </button>
            </div>
          </div>
        </div>

        {/* Search + Filter Toggle Row */}
        <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="relative flex-1">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Register Number (e.g. 24H71A6132) or Student Name..."
              aria-label="Search students in semester tracking"
              className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-800 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-[#4A192B]/20 focus:border-[#4A192B]"
            />
            <Search className="w-4 h-4 text-[#4A192B] absolute left-3 top-2.5 pointer-events-none" />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
            >
              <Filter className="w-3.5 h-3.5 text-[#FF6B1A]" />
              <span>{showFilters ? 'Hide Filters' : 'Filters'}</span>
              {activeFilterCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-[#4A192B] text-white text-[10px]">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {(activeFilterCount > 0 || searchQuery) && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#FF6B1A]" />
                <span>Reset</span>
              </button>
            )}

            <select
              aria-label="Page size"
              value={pageSize}
              onChange={(e) => {
                setPageSize(parseInt(e.target.value, 10));
                setPage(1);
              }}
              className="p-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 outline-none cursor-pointer"
            >
              <option value={10}>10 / page</option>
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>
          </div>
        </div>

        {/* Collapsible Secondary Filters Grid */}
        {showFilters && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 pt-3 border-t border-slate-100 text-xs">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Academic Year</label>
              <select
                value={filterYear}
                onChange={(e) => { setFilterYear(e.target.value); setPage(1); }}
                className="w-full p-2 rounded-xl border border-slate-300 bg-white outline-none focus:ring-1 focus:ring-[#4A192B]"
              >
                <option value="All">All Years</option>
                <option value="2">2nd Year</option>
                <option value="3">3rd Year</option>
                <option value="4">4th Year</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Batch</label>
              <select
                value={filterBatch}
                onChange={(e) => { setFilterBatch(e.target.value); setPage(1); }}
                className="w-full p-2 rounded-xl border border-slate-300 bg-white outline-none focus:ring-1 focus:ring-[#4A192B]"
              >
                <option value="All">All Batches</option>
                <option value="2025">2025 Batch</option>
                <option value="2024">2024 Batch</option>
                <option value="2023">2023 Batch</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Current Term</label>
              <select
                value={filterTerm}
                onChange={(e) => { setFilterTerm(e.target.value); setPage(1); }}
                className="w-full p-2 rounded-xl border border-slate-300 bg-white outline-none focus:ring-1 focus:ring-[#4A192B]"
              >
                <option value="All">All Terms</option>
                <option value="1">Term 1</option>
                <option value="2">Term 2</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Location</label>
              <select
                value={filterLocation}
                onChange={(e) => { setFilterLocation(e.target.value); setPage(1); }}
                className="w-full p-2 rounded-xl border border-slate-300 bg-white outline-none focus:ring-1 focus:ring-[#4A192B]"
              >
                {availableLocations.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc === 'All' ? 'All Locations' : loc}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Backlog Status</label>
              <select
                value={filterBacklogStatus}
                onChange={(e) => { setFilterBacklogStatus(e.target.value); setPage(1); }}
                className="w-full p-2 rounded-xl border border-slate-300 bg-white outline-none focus:ring-1 focus:ring-[#4A192B]"
              >
                <option value="All">All Statuses</option>
                <option value="No Backlogs">No Backlogs</option>
                <option value="With Backlogs">With Backlogs</option>
                <option value="Not Provided">Not Provided</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Profile Status</label>
              <select
                value={filterProfileCompletion}
                onChange={(e) => { setFilterProfileCompletion(e.target.value); setPage(1); }}
                className="w-full p-2 rounded-xl border border-slate-300 bg-white outline-none focus:ring-1 focus:ring-[#4A192B]"
              >
                <option value="All">All Profiles</option>
                <option value="Profile Completed">Profile Completed</option>
                <option value="Profile Pending">Academic Details Pending</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* ============================================================== */}
      {/* 6 SUMMARY CARDS (Reconciled from real database records)        */}
      {/* ============================================================== */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white rounded-2xl p-3.5 border border-[#C1C8B7] shadow-xs">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[10px] font-bold uppercase tracking-wider">Eligible Students</span>
            <Users className="w-3.5 h-3.5 text-[#4A192B]" />
          </div>
          <div className="text-2xl font-black text-[#4A192B] mt-1">{summary.totalEligibleStudents}</div>
          <span className="text-[10px] text-slate-500">Completed Sem {currentSemMeta.term}</span>
        </div>

        <div
          onClick={() => setActiveBucketView('submitted')}
          className="bg-white rounded-2xl p-3.5 border border-emerald-200 shadow-xs cursor-pointer hover:shadow-md transition-all"
        >
          <div className="flex items-center justify-between text-emerald-700">
            <span className="text-[10px] font-bold uppercase tracking-wider">Submitted</span>
            <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
          </div>
          <div className="text-2xl font-black text-emerald-700 mt-1">{summary.submittedStudents}</div>
          <span className="text-[10px] text-emerald-700">Saved CGPA records</span>
        </div>

        <div
          onClick={() => setActiveBucketView('pending')}
          className="bg-white rounded-2xl p-3.5 border border-amber-200 shadow-xs cursor-pointer hover:shadow-md transition-all"
        >
          <div className="flex items-center justify-between text-amber-700">
            <span className="text-[10px] font-bold uppercase tracking-wider">Pending</span>
            <Clock className="w-3.5 h-3.5 text-amber-600" />
          </div>
          <div className="text-2xl font-black text-amber-700 mt-1">{summary.pendingStudents}</div>
          <span className="text-[10px] text-amber-700">Awaiting entry</span>
        </div>

        <div className="bg-white rounded-2xl p-3.5 border border-[#C1C8B7] shadow-xs">
          <div className="flex items-center justify-between text-[#4A192B]">
            <span className="text-[10px] font-bold uppercase tracking-wider">Submission Rate</span>
            <Percent className="w-3.5 h-3.5 text-[#FF6B1A]" />
          </div>
          <div className="text-2xl font-black text-slate-900 mt-1">{summary.submissionPercentage}%</div>
          <span className="text-[10px] text-slate-500">Of eligible cohort</span>
        </div>

        <div
          onClick={() => setActiveBucketView('not_eligible')}
          className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs cursor-pointer hover:shadow-md transition-all"
        >
          <div className="flex items-center justify-between text-slate-600">
            <span className="text-[10px] font-bold uppercase tracking-wider">Not Yet Eligible</span>
            <UserMinus className="w-3.5 h-3.5 text-slate-400" />
          </div>
          <div className="text-2xl font-black text-slate-700 mt-1">{summary.notYetEligibleStudents}</div>
          <span className="text-[10px] text-slate-500">Ongoing / future term</span>
        </div>

        <div
          onClick={() => setActiveBucketView('incomplete')}
          className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs cursor-pointer hover:shadow-md transition-all"
        >
          <div className="flex items-center justify-between text-slate-600">
            <span className="text-[10px] font-bold uppercase tracking-wider">Details Pending</span>
            <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
          </div>
          <div className="text-2xl font-black text-slate-700 mt-1">{summary.academicDetailsPending}</div>
          <span className="text-[10px] text-slate-500">Incomplete profiles</span>
        </div>
      </div>

      {/* View Bucket Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {[
          { id: 'eligible', label: `Submitted & Pending (${summary.totalEligibleStudents})` },
          { id: 'submitted', label: `Submitted Only (${summary.submittedStudents})` },
          { id: 'pending', label: `Pending Only (${summary.pendingStudents})` },
          { id: 'not_eligible', label: `Not Yet Eligible (${summary.notYetEligibleStudents})` },
          { id: 'incomplete', label: `Academic Details Pending (${summary.academicDetailsPending})` }
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => { setActiveBucketView(tab.id); setPage(1); }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              activeBucketView === tab.id
                ? 'bg-[#4A192B] text-white shadow-sm'
                : 'bg-white text-slate-700 border border-[#C1C8B7] hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loadError && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-800 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span className="font-semibold">{loadError}</span>
        </div>
      )}

      {isLoading ? (
        <div className="bg-white rounded-3xl p-12 border border-[#C1C8B7] flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-7 h-7 animate-spin text-[#4A192B]" />
          <p className="text-xs font-semibold text-slate-600">
            Loading Semester {currentSemMeta.term} academic records...
          </p>
        </div>
      ) : (
        <>
          {/* ============================================================ */}
          {/* SUBMITTED & PENDING LISTS                                    */}
          {/* ============================================================ */}
          {(activeBucketView === 'eligible' || activeBucketView === 'submitted' || activeBucketView === 'pending') && (
            <div className="space-y-5">
              {/* Mobile Segmented Switcher when viewing both */}
              {activeBucketView === 'eligible' && (
                <div className="lg:hidden flex p-1 bg-slate-200/80 rounded-2xl">
                  <button
                    type="button"
                    onClick={() => setMobileEligibleTab('pending')}
                    className={`flex-1 py-2 text-xs font-bold rounded-xl transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                      mobileEligibleTab === 'pending'
                        ? 'bg-white text-amber-950 shadow-xs ring-1 ring-amber-400'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5 text-amber-600" />
                    <span>Pending ({summary.pendingStudents})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileEligibleTab('submitted')}
                    className={`flex-1 py-2 text-xs font-bold rounded-xl transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                      mobileEligibleTab === 'submitted'
                        ? 'bg-white text-emerald-950 shadow-xs ring-1 ring-emerald-400'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Submitted ({summary.submittedStudents})</span>
                  </button>
                </div>
              )}

              {/* A. SUBMITTED STUDENTS SECTION */}
              {(activeBucketView === 'submitted' || activeBucketView === 'eligible') && (
                <section
                  className={`${
                    activeBucketView === 'eligible' && mobileEligibleTab !== 'submitted' ? 'hidden lg:flex' : 'flex'
                  } bg-white rounded-3xl border border-emerald-300 shadow-sm overflow-hidden flex-col`}
                >
                  <div className="p-4 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <h4 className="font-bold text-sm text-emerald-950">
                        Submitted Students &mdash; Semester {currentSemMeta.term} ({summary.submittedStudents})
                      </h4>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => handleExport('submitted', 'pdf')}
                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-100 text-rose-700 text-xs font-bold border border-emerald-300 transition-colors cursor-pointer flex items-center gap-1"
                      >
                        <FileText className="w-3.5 h-3.5 text-rose-600" />
                        <span>PDF</span>
                      </button>
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => handleExport('submitted', 'excel')}
                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-100 text-emerald-800 text-xs font-bold border border-emerald-300 transition-colors cursor-pointer flex items-center gap-1"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                        <span>XLSX</span>
                      </button>
                    </div>
                  </div>

                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <th className="py-2.5 px-3 font-bold">Photo</th>
                          <th className="py-2.5 px-3 font-bold">Student Name</th>
                          <th className="py-2.5 px-3 font-bold">Register Number</th>
                          <th className="py-2.5 px-3 font-bold">Batch</th>
                          <th className="py-2.5 px-3 font-bold">Current Term</th>
                          <th className="py-2.5 px-3 text-center font-bold">CGPA</th>
                          <th className="py-2.5 px-3 text-center font-bold">Last Updated</th>
                          <th className="py-2.5 px-3 text-right font-bold">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.submitted.length === 0 ? (
                          <tr>
                            <td colSpan="8" className="py-8 text-center text-slate-500">
                              No students have submitted CGPA for Semester {currentSemMeta.term} matching the current filters.
                            </td>
                          </tr>
                        ) : (
                          data.submitted.map((std) => (
                            <tr key={std.id} className="hover:bg-slate-50">
                              <td className="py-2.5 px-3">{renderPhotoAvatar(std)}</td>
                              <td className="py-2.5 px-3 font-semibold text-slate-900">{std.fullName}</td>
                              <td className="py-2.5 px-3 font-mono font-bold text-[#4A192B]">{std.registerNumber}</td>
                              <td className="py-2.5 px-3 text-slate-600">{std.batch}</td>
                              <td className="py-2.5 px-3 font-mono font-bold text-slate-700">{std.termLabel}</td>
                              <td className="py-2.5 px-3 text-center">
                                <span className="px-2.5 py-0.5 rounded-lg bg-emerald-100 text-emerald-900 font-extrabold font-mono">
                                  {Number(std.cgpa).toFixed(2)}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-center text-slate-500">{formatLastUpdated(std.lastUpdated)}</td>
                              <td className="py-2.5 px-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => onViewStudent?.(std.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#4A192B] hover:bg-[#35101E] text-white font-bold text-xs cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5 text-[#FF6B1A]" />
                                  <span>View</span>
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Cards */}
                  <div className="md:hidden p-3 space-y-2.5">
                    {data.submitted.length === 0 ? (
                      <p className="text-center py-6 text-xs text-slate-500">
                        No submitted records found for Semester {currentSemMeta.term}.
                      </p>
                    ) : (
                      data.submitted.map((std) => (
                        <div key={std.id} className="p-3 rounded-2xl bg-emerald-50/50 border border-emerald-200 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {renderPhotoAvatar(std)}
                            <div className="min-w-0">
                              <h5 className="font-bold text-xs text-slate-900 truncate">{std.fullName}</h5>
                              <span className="font-mono text-xs font-bold text-[#4A192B] block">{std.registerNumber}</span>
                              <span className="text-[10px] text-slate-500 block">
                                {std.batch} &bull; Term {std.termLabel} &bull; {formatLastUpdated(std.lastUpdated)}
                              </span>
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1.5 shrink-0">
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-extrabold font-mono text-xs">
                              {Number(std.cgpa).toFixed(2)}
                            </span>
                            <button
                              type="button"
                              onClick={() => onViewStudent?.(std.id)}
                              className="px-2.5 py-1 rounded-lg bg-[#4A192B] text-white text-[10px] font-bold cursor-pointer"
                            >
                              View Profile
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              )}

              {/* B. PENDING STUDENTS SECTION */}
              {(activeBucketView === 'pending' || activeBucketView === 'eligible') && (
                <section
                  className={`${
                    activeBucketView === 'eligible' && mobileEligibleTab !== 'pending' ? 'hidden lg:flex' : 'flex'
                  } bg-white rounded-3xl border border-amber-300 shadow-sm overflow-hidden flex-col`}
                >
                  <div className="p-4 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Clock className="w-4 h-4 text-amber-600" />
                      <h4 className="font-bold text-sm text-amber-950">
                        Pending Students &mdash; Semester {currentSemMeta.term} ({summary.pendingStudents})
                      </h4>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => handleExport('pending', 'pdf')}
                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 text-rose-700 text-xs font-bold border border-amber-300 transition-colors cursor-pointer flex items-center gap-1"
                      >
                        <FileText className="w-3.5 h-3.5 text-rose-600" />
                        <span>PDF</span>
                      </button>
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => handleExport('pending', 'excel')}
                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 text-emerald-800 text-xs font-bold border border-amber-300 transition-colors cursor-pointer flex items-center gap-1"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                        <span>XLSX</span>
                      </button>
                    </div>
                  </div>

                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <th className="py-2.5 px-3 font-bold">Photo</th>
                          <th className="py-2.5 px-3 font-bold">Student Name</th>
                          <th className="py-2.5 px-3 font-bold">Register Number</th>
                          <th className="py-2.5 px-3 font-bold">Batch</th>
                          <th className="py-2.5 px-3 font-bold">Current Term</th>
                          <th className="py-2.5 px-3 text-center font-bold">Submission Status</th>
                          <th className="py-2.5 px-3 text-right font-bold">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.pending.length === 0 ? (
                          <tr>
                            <td colSpan="7" className="py-8 text-center text-slate-500">
                              All eligible students matching the current filters have submitted Semester {currentSemMeta.term} CGPA!
                            </td>
                          </tr>
                        ) : (
                          data.pending.map((std) => (
                            <tr key={std.id} className="hover:bg-slate-50">
                              <td className="py-2.5 px-3">{renderPhotoAvatar(std)}</td>
                              <td className="py-2.5 px-3 font-semibold text-slate-900">{std.fullName}</td>
                              <td className="py-2.5 px-3 font-mono font-bold text-[#4A192B]">{std.registerNumber}</td>
                              <td className="py-2.5 px-3 text-slate-600">{std.batch}</td>
                              <td className="py-2.5 px-3 font-mono font-bold text-slate-700">{std.termLabel}</td>
                              <td className="py-2.5 px-3 text-center">
                                <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 font-bold text-[10px]">
                                  Pending Submission
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => onViewStudent?.(std.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#4A192B] hover:bg-[#35101E] text-white font-bold text-xs cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5 text-[#FF6B1A]" />
                                  <span>View</span>
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Cards */}
                  <div className="md:hidden p-3 space-y-2.5">
                    {data.pending.length === 0 ? (
                      <p className="text-center py-6 text-xs text-slate-500">
                        No pending students for Semester {currentSemMeta.term}!
                      </p>
                    ) : (
                      data.pending.map((std) => (
                        <div key={std.id} className="p-3 rounded-2xl bg-amber-50/50 border border-amber-200 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {renderPhotoAvatar(std)}
                            <div className="min-w-0">
                              <h5 className="font-bold text-xs text-slate-900 truncate">{std.fullName}</h5>
                              <span className="font-mono text-xs font-bold text-[#4A192B] block">{std.registerNumber}</span>
                              <span className="text-[10px] text-slate-500 block">
                                {std.batch} &bull; Term {std.termLabel}
                              </span>
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1.5 shrink-0">
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]">
                              Pending Submission
                            </span>
                            <button
                              type="button"
                              onClick={() => onViewStudent?.(std.id)}
                              className="px-2.5 py-1 rounded-lg bg-[#4A192B] text-white text-[10px] font-bold cursor-pointer"
                            >
                              View Profile
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              )}
            </div>
          )}

          {/* ============================================================ */}
          {/* C. NOT YET ELIGIBLE STUDENTS                                 */}
          {/* ============================================================ */}
          {activeBucketView === 'not_eligible' && (
            <section className="bg-white rounded-3xl border border-[#C1C8B7] shadow-sm overflow-hidden">
              <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h4 className="font-bold text-sm text-slate-900">
                    Not Yet Eligible Students &mdash; Semester {currentSemMeta.term} ({summary.notYetEligibleStudents})
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Active students whose current standing has not completed Semester {currentSemMeta.term} yet. Excluded from Pending counts.
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <th className="py-2.5 px-3 font-bold">Photo</th>
                      <th className="py-2.5 px-3 font-bold">Student Name</th>
                      <th className="py-2.5 px-3 font-bold">Register Number</th>
                      <th className="py-2.5 px-3 font-bold">Batch</th>
                      <th className="py-2.5 px-3 font-bold">Current Term</th>
                      <th className="py-2.5 px-3 text-center font-bold">Status</th>
                      <th className="py-2.5 px-3 text-right font-bold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.notYetEligible.length === 0 ? (
                      <tr>
                        <td colSpan="7" className="py-8 text-center text-slate-500">
                          No students are in the Not Yet Eligible category for Semester {currentSemMeta.term}.
                        </td>
                      </tr>
                    ) : (
                      data.notYetEligible.map((std) => (
                        <tr key={std.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3">{renderPhotoAvatar(std)}</td>
                          <td className="py-2.5 px-3 font-semibold text-slate-900">{std.fullName}</td>
                          <td className="py-2.5 px-3 font-mono font-bold text-[#4A192B]">{std.registerNumber}</td>
                          <td className="py-2.5 px-3 text-slate-600">{std.batch}</td>
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-700">{std.termLabel}</td>
                          <td className="py-2.5 px-3 text-center">
                            <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-bold text-[10px]">
                              Not Yet Eligible
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => onViewStudent?.(std.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#4A192B] hover:bg-[#35101E] text-white font-bold text-xs cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5 text-[#FF6B1A]" />
                              <span>View</span>
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* ============================================================ */}
          {/* D. ACADEMIC DETAILS PENDING (INCOMPLETE PROFILES)            */}
          {/* ============================================================ */}
          {activeBucketView === 'incomplete' && (
            <section className="bg-white rounded-3xl border border-[#C1C8B7] shadow-sm overflow-hidden">
              <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h4 className="font-bold text-sm text-slate-900">
                    Academic Details Pending ({summary.academicDetailsPending})
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Active accounts that have not yet completed initial profile onboarding and academic year/term setup.
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <th className="py-2.5 px-3 font-bold">Photo</th>
                      <th className="py-2.5 px-3 font-bold">Student Name</th>
                      <th className="py-2.5 px-3 font-bold">Register Number</th>
                      <th className="py-2.5 px-3 font-bold">Batch</th>
                      <th className="py-2.5 px-3 text-center font-bold">Status</th>
                      <th className="py-2.5 px-3 text-right font-bold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.academicDetailsPending.length === 0 ? (
                      <tr>
                        <td colSpan="6" className="py-8 text-center text-slate-500">
                          All active student accounts have completed their academic profiles.
                        </td>
                      </tr>
                    ) : (
                      data.academicDetailsPending.map((std) => (
                        <tr key={std.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3">{renderPhotoAvatar(std)}</td>
                          <td className="py-2.5 px-3 font-semibold text-slate-700 italic">{std.fullName}</td>
                          <td className="py-2.5 px-3 font-mono font-bold text-[#4A192B]">{std.registerNumber}</td>
                          <td className="py-2.5 px-3 text-slate-500">{std.batch}</td>
                          <td className="py-2.5 px-3 text-center">
                            <span className="px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-bold text-[10px]">
                              Academic Details Pending
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => onViewStudent?.(std.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#4A192B] hover:bg-[#35101E] text-white font-bold text-xs cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5 text-[#FF6B1A]" />
                              <span>View</span>
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Pagination Bar */}
          {maxPagesForView > 1 && (
            <div className="bg-white rounded-2xl p-3 border border-[#C1C8B7] flex items-center justify-between text-xs">
              <span className="text-slate-600 font-medium">
                Page <strong>{page}</strong> of <strong>{maxPagesForView}</strong> ({pageSize} items per page)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 font-bold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={page >= maxPagesForView}
                  onClick={() => setPage((p) => Math.min(maxPagesForView, p + 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 font-bold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
