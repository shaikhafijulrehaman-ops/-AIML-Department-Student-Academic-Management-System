import React, { useState, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  Users,
  FileSpreadsheet,
  Upload,
  Download,
  AlertCircle,
  CheckCircle2,
  ShieldAlert,
  Copy,
  Check,
  RefreshCw,
  ArrowLeft,
  Play,
  Pause,
  RotateCcw,
  KeyRound,
  Info,
  Wrench,
  Clock
} from 'lucide-react';
import {
  fetchBulkProvisionConfig,
  previewBulkRange,
  previewBulkImportFile,
  createBulkStudentChunk,
  reconcileStudentAccount
} from '../services/api';
import { generateRegisterNumberRange } from '../utils/registerNumberSequence';
import { sanitizeSpreadsheetCell } from '../utils/reportExporter';
import { ACADEMIC_YEAR_TO_BATCH } from '../utils/academicYearMapping';

const STATUS_BADGE = {
  NEW_ACCOUNT: { label: 'New Account', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  ALREADY_EXISTS: { label: 'Already Exists', cls: 'bg-slate-100 text-slate-700 border-slate-300' },
  DUPLICATE: { label: 'Duplicate', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  INVALID: { label: 'Invalid', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  INCONSISTENT_AUTH_ONLY: { label: 'Inconsistent (Auth Only)', cls: 'bg-orange-50 text-orange-800 border-orange-200' },
  INCONSISTENT_PROFILE_ONLY: { label: 'Inconsistent (Profile Only)', cls: 'bg-orange-50 text-orange-800 border-orange-200' }
};

function downloadCsvBlob(filename, headers, rows) {
  const escapeCsv = (val) => {
    const safe = String(sanitizeSpreadsheetCell(val ?? ''));
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = [
    headers.map(escapeCsv).join(','),
    ...rows.map((r) => r.map(escapeCsv).join(','))
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function BulkCreateStudentsView({ onBackToDirectory, onBatchCompleted, showToast }) {
  const [method, setMethod] = useState('range'); // 'range' | 'import'
  const [config, setConfig] = useState({ maxBatchSize: 359, recommendedChunkSize: 15, maxImportFileBytes: 2 * 1024 * 1024 });

  // Method A: Range state
  const [startRegNo, setStartRegNo] = useState('');
  const [endRegNo, setEndRegNo] = useState('');

  // Method B: File import state
  const [selectedFile, setSelectedFile] = useState(null);
  const fileInputRef = useRef(null);

  // Optional Academic Cohort Settings
  const [applyCohort, setApplyCohort] = useState(false);
  const [cohortYear, setCohortYear] = useState(2);
  const [cohortTerm, setCohortTerm] = useState(1);

  // Preview state
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewData, setPreviewData] = useState(null);
  const [previewFilter, setPreviewFilter] = useState('ALL');
  const [reconcilingReg, setReconcilingReg] = useState(null);
  const [reconciledCredential, setReconciledCredential] = useState(null);
  const [copiedReconciledPass, setCopiedReconciledPass] = useState(false);

  // Execution & Progress state (strictly kept in memory ONLY - never localStorage/sessionStorage)
  const [phase, setPhase] = useState('setup'); // 'setup' | 'processing' | 'paused' | 'summary'
  const [queuePending, setQueuePending] = useState([]);
  const [totalTargetCount, setTotalTargetCount] = useState(0);
  const [processedCount, setProcessedCount] = useState(0);
  const [createdCredentials, setCreatedCredentials] = useState([]); // ONLY newly created accounts
  const [skippedResults, setSkippedResults] = useState([]);
  const [failedResults, setFailedResults] = useState([]);
  const [executionError, setExecutionError] = useState('');
  const [credentialsDownloadedOnce, setCredentialsDownloadedOnce] = useState(false);
  const [copiedRegList, setCopiedRegList] = useState(false);

  const pauseRequestedRef = useRef(false);

  useEffect(() => {
    let mounted = true;
    fetchBulkProvisionConfig().then((res) => {
      if (mounted && res?.success) {
        setConfig({
          maxBatchSize: res.maxBatchSize || 359,
          recommendedChunkSize: res.recommendedChunkSize || 15,
          maxImportFileBytes: res.maxImportFileBytes || 2 * 1024 * 1024
        });
      }
    }).catch(() => {});

    // Clear sensitive temporary credentials in memory whenever view unmounts
    return () => {
      mounted = false;
      pauseRequestedRef.current = true;
      setCreatedCredentials([]);
    };
  }, []);

  // Live instant local range estimation before calling server
  const localRangeValidation = useMemo(() => {
    if (!startRegNo.trim() || !endRegNo.trim()) return null;
    return generateRegisterNumberRange(startRegNo, endRegNo, config.maxBatchSize);
  }, [startRegNo, endRegNo, config.maxBatchSize]);

  const handleDownloadCsvTemplate = () => {
    downloadCsvBlob(
      'AIML_Bulk_Student_Template.csv',
      ['register_number'],
      [['24H71A6101'], ['24H71A6102'], ['24H71A6199'], ['24H71A61A0']]
    );
  };

  const handleDownloadXlsxTemplate = () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['register_number'],
      ['24H71A6101'],
      ['24H71A6102'],
      ['24H71A6199'],
      ['24H71A61A0']
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Students');
    XLSX.writeFile(wb, 'AIML_Bulk_Student_Template.xlsx');
  };

  const handlePreviewRange = async (e) => {
    e?.preventDefault();
    setPreviewError('');
    setPreviewData(null);

    const local = generateRegisterNumberRange(startRegNo, endRegNo, config.maxBatchSize);
    if (!local.success) {
      setPreviewError(local.error);
      return;
    }

    setIsPreviewLoading(true);
    try {
      const res = await previewBulkRange({
        startRegisterNumber: local.startRegisterNumber,
        endRegisterNumber: local.endRegisterNumber
      });
      if (!res?.success) {
        setPreviewError(res?.error || 'Failed to generate bulk account preview.');
      } else {
        setPreviewData(res);
        setPreviewFilter('ALL');
      }
    } catch (err) {
      setPreviewError(err?.message || 'Unable to verify range against backend database.');
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    setPreviewError('');
    setPreviewData(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }

    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.csv') && !lower.endsWith('.xlsx')) {
      setSelectedFile(null);
      e.target.value = '';
      setPreviewError('Invalid file type. Only .csv and .xlsx files are supported.');
      return;
    }
    if (file.size > config.maxImportFileBytes) {
      setSelectedFile(null);
      e.target.value = '';
      setPreviewError('Uploaded file exceeds maximum allowed size of 2 MB.');
      return;
    }

    setSelectedFile(file);
    setIsPreviewLoading(true);
    try {
      const res = await previewBulkImportFile(file);
      if (!res?.success) {
        setPreviewError(res?.error || 'Failed to parse and preview uploaded file.');
      } else {
        setPreviewData(res);
        setPreviewFilter('ALL');
      }
    } catch (err) {
      setPreviewError(err?.message || 'Error uploading file for preview.');
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleReconcileSingle = async (regNo) => {
    setReconcilingReg(regNo);
    try {
      const cohortPayload = applyCohort ? { currentYear: cohortYear, currentTerm: cohortTerm } : null;
      const res = await reconcileStudentAccount({ registerNumber: regNo, cohort: cohortPayload });
      if (res?.success) {
        if (res.temporaryPassword) {
          setReconciledCredential({
            registerNumber: regNo,
            temporaryPassword: res.temporaryPassword,
            message: res.message
          });
          setCopiedReconciledPass(false);
        }
        showToast?.(res.message || `Reconciled ${regNo} successfully.`, 'success');
        // Refresh preview state cleanly
        if (method === 'range' && startRegNo && endRegNo) {
          await handlePreviewRange();
        } else if (method === 'import' && selectedFile) {
          const refreshed = await previewBulkImportFile(selectedFile);
          if (refreshed?.success) setPreviewData(refreshed);
        }
        onBatchCompleted?.();
      } else {
        showToast?.(res?.error || `Unable to reconcile ${regNo}.`, 'error');
      }
    } catch (err) {
      showToast?.(err?.message || 'Reconciliation request failed.', 'error');
    } finally {
      setReconcilingReg(null);
    }
  };

  const executeQueue = async (regsToProcess, isResumeOrRetry = false) => {
    if (!Array.isArray(regsToProcess) || regsToProcess.length === 0) return;

    pauseRequestedRef.current = false;
    setExecutionError('');
    setPhase('processing');

    if (!isResumeOrRetry) {
      setCreatedCredentials([]);
      setSkippedResults([]);
      setFailedResults([]);
      setProcessedCount(0);
      setTotalTargetCount(regsToProcess.length);
      setCredentialsDownloadedOnce(false);
    } else {
      // On retry, remove items being retried from failedResults cleanly
      const retrySet = new Set(regsToProcess);
      setFailedResults((prev) => prev.filter((f) => !retrySet.has(f.registerNumber)));
    }

    const chunkSize = Math.max(5, Math.min(config.recommendedChunkSize || 15, 25));
    const cohortPayload = applyCohort ? { currentYear: cohortYear, currentTerm: cohortTerm } : null;
    let remaining = [...regsToProcess];
    setQueuePending(remaining);

    while (remaining.length > 0) {
      if (pauseRequestedRef.current) {
        setQueuePending(remaining);
        setPhase('paused');
        return;
      }

      const chunk = remaining.slice(0, chunkSize);
      const res = await createBulkStudentChunk({
        registerNumbers: chunk,
        cohort: cohortPayload,
        concurrency: 3
      });

      if (!res?.success) {
        // Network/server failure on chunk: mark chunk recoverable and pause so HOD can resume safely
        setExecutionError(res?.error || 'Network or server error occurred. You can safely resume without creating duplicates.');
        setQueuePending(remaining);
        setPhase('paused');
        return;
      }

      const chunkCreds = Array.isArray(res.createdCredentials) ? res.createdCredentials : [];
      const chunkResults = Array.isArray(res.results) ? res.results : [];

      if (chunkCreds.length > 0) {
        setCreatedCredentials((prev) => [...prev, ...chunkCreds]);
      }

      const chunkSkipped = chunkResults.filter((r) => r.status !== 'CREATED' && r.status !== 'FAILED');
      const chunkFailed = chunkResults.filter((r) => r.status === 'FAILED');

      if (chunkSkipped.length > 0) {
        setSkippedResults((prev) => [...prev, ...chunkSkipped]);
      }
      if (chunkFailed.length > 0) {
        setFailedResults((prev) => [...prev, ...chunkFailed]);
      }

      setProcessedCount((prev) => prev + chunk.length);
      remaining = remaining.slice(chunkSize);
      setQueuePending(remaining);
    }

    setPhase('summary');
    onBatchCompleted?.();
  };

  const handleConfirmProvision = () => {
    if (!previewData?.items) return;
    const readyRegs = previewData.items
      .filter((i) => i.status === 'NEW_ACCOUNT')
      .map((i) => i.registerNumber);
    if (readyRegs.length === 0) return;
    executeQueue(readyRegs, false);
  };

  const handleRetryFailed = () => {
    const failedRegs = failedResults.map((f) => f.registerNumber);
    if (failedRegs.length === 0) return;
    executeQueue(failedRegs, true);
  };

  const handleResumeQueue = () => {
    if (queuePending.length === 0) return;
    executeQueue(queuePending, true);
  };

  const handleDownloadCreatedCredentials = () => {
    if (createdCredentials.length === 0 || credentialsDownloadedOnce) return;
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsvBlob(
      `AIML_Bulk_New_Student_Credentials_${stamp}.csv`,
      ['Register Number', 'Temporary Password', 'Account Creation Status'],
      createdCredentials.map((c) => [c.registerNumber, c.temporaryPassword, c.status || 'Created'])
    );
    setCredentialsDownloadedOnce(true);
    showToast?.('One-time temporary credentials CSV downloaded. Clear this screen once distributed.', 'success');
  };

  const handleDownloadFailedCsv = () => {
    if (failedResults.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsvBlob(
      `AIML_Bulk_Failed_Accounts_${stamp}.csv`,
      ['Register Number', 'Status', 'Reason'],
      failedResults.map((f) => [f.registerNumber, f.status, f.reason || 'Provisioning error'])
    );
  };

  const handleCopyRegisterNumbers = async () => {
    const regs = createdCredentials.map((c) => c.registerNumber).join('\n');
    if (!regs) return;
    await navigator.clipboard.writeText(regs);
    setCopiedRegList(true);
    setTimeout(() => setCopiedRegList(false), 3000);
  };

  const filteredPreviewItems = useMemo(() => {
    if (!previewData?.items) return [];
    if (previewFilter === 'ALL') return previewData.items;
    if (previewFilter === 'INCONSISTENT') {
      return previewData.items.filter(
        (i) => i.status === 'INCONSISTENT_AUTH_ONLY' || i.status === 'INCONSISTENT_PROFILE_ONLY'
      );
    }
    return previewData.items.filter((i) => i.status === previewFilter);
  }, [previewData, previewFilter]);

  const resetBulkWorkflow = () => {
    pauseRequestedRef.current = true;
    setPhase('setup');
    setPreviewData(null);
    setPreviewError('');
    setExecutionError('');
    setCreatedCredentials([]);
    setSkippedResults([]);
    setFailedResults([]);
    setQueuePending([]);
    setProcessedCount(0);
    setTotalTargetCount(0);
    setCredentialsDownloadedOnce(false);
    setReconciledCredential(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const progressPercent = totalTargetCount > 0 ? Math.min(100, Math.round((processedCount / totalTargetCount) * 100)) : 0;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white rounded-3xl p-5 border border-[#C1C8B7] shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#4A192B] text-white flex items-center justify-center shrink-0 shadow-xs">
            <Users className="w-5 h-5 text-[#FF6B1A]" />
          </div>
          <div>
            <h2 className="text-lg font-extrabold text-slate-900">Bulk Student Account Creation</h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Provision up to {config.maxBatchSize} student accounts per batch via Register Number Range or Excel/CSV import with automatic duplicate protection.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            resetBulkWorkflow();
            onBackToDirectory?.();
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors cursor-pointer shrink-0"
        >
          <ArrowLeft className="w-4 h-4 text-[#4A192B]" />
          <span>Return to Student Directory</span>
        </button>
      </div>

      {/* PHASE: PROCESSING / PAUSED / SUMMARY */}
      {(phase === 'processing' || phase === 'paused' || phase === 'summary') && (
        <section className="bg-white rounded-3xl p-5 sm:p-6 border border-[#C1C8B7] shadow-sm space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              {phase === 'processing' ? (
                <Clock className="w-5 h-5 text-[#FF6B1A] animate-spin" />
              ) : phase === 'paused' ? (
                <AlertCircle className="w-5 h-5 text-amber-600" />
              ) : (
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              )}
              <div>
                <h3 className="font-extrabold text-base text-slate-900">
                  {phase === 'processing'
                    ? 'Bulk Provisioning in Progress...'
                    : phase === 'paused'
                    ? 'Batch Provisioning Paused / Interrupted'
                    : 'Bulk Provisioning Completed'}
                </h3>
                <p className="text-xs text-slate-500">
                  Processed {processedCount} of {totalTargetCount} confirmed account(s).
                </p>
              </div>
            </div>

            {phase === 'processing' && (
              <button
                type="button"
                onClick={() => { pauseRequestedRef.current = true; }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold cursor-pointer"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>Pause After Current Chunk</span>
              </button>
            )}
          </div>

          {/* Progress Bar */}
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-bold text-slate-700">
              <span>Batch Progress</span>
              <span>{progressPercent}%</span>
            </div>
            <div className="w-full h-3 rounded-full bg-slate-100 overflow-hidden border border-slate-200">
              <div
                className="h-full bg-[#4A192B] transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>

          {executionError && (
            <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{executionError}</span>
            </div>
          )}

          {/* Summary Stat Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
              <div className="text-[10px] font-bold uppercase text-slate-500">Total Requested</div>
              <div className="text-xl font-black text-slate-900 mt-1">{previewData?.summary?.totalRequested ?? totalTargetCount}</div>
            </div>
            <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200">
              <div className="text-[10px] font-bold uppercase text-emerald-700">Successfully Created</div>
              <div className="text-xl font-black text-emerald-900 mt-1">{createdCredentials.length}</div>
            </div>
            <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200">
              <div className="text-[10px] font-bold uppercase text-amber-800">Already Exists / Skipped</div>
              <div className="text-xl font-black text-amber-900 mt-1">
                {(previewData?.summary?.alreadyExistsCount || 0) + skippedResults.length}
              </div>
            </div>
            <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200">
              <div className="text-[10px] font-bold uppercase text-rose-700">Failed</div>
              <div className="text-xl font-black text-rose-900 mt-1">{failedResults.length}</div>
            </div>
          </div>

          {/* One-time Security Warning & Credential Download */}
          {createdCredentials.length > 0 && (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 space-y-3">
              <div className="flex items-start gap-2.5 text-amber-950">
                <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div className="text-xs space-y-1">
                  <p className="font-extrabold">
                    These temporary credentials are displayed only once. Download and distribute them securely.
                  </p>
                  <p className="text-amber-900">
                    Temporary passwords are never stored in the database, audit logs, or browser storage. Only newly created accounts are included. If lost, use Reset Password in the Student Directory.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleDownloadCreatedCredentials}
                  disabled={credentialsDownloadedOnce || phase === 'processing'}
                  className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold shadow-sm transition-all ${
                    credentialsDownloadedOnce || phase === 'processing'
                      ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                      : 'bg-[#4A192B] hover:bg-[#35101E] text-white cursor-pointer'
                  }`}
                >
                  <Download className="w-4 h-4 text-[#FF6B1A]" />
                  <span>
                    {credentialsDownloadedOnce
                      ? 'Credentials CSV Downloaded (One-Time Export Complete)'
                      : `Download Successful Accounts (${createdCredentials.length} Credentials CSV)`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleCopyRegisterNumbers}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer"
                >
                  {copiedRegList ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedRegList ? 'Copied Register Numbers' : 'Copy Register Numbers'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Resume / Retry / Return Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              {phase === 'paused' && queuePending.length > 0 && (
                <button
                  type="button"
                  onClick={handleResumeQueue}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#4A192B] hover:bg-[#35101E] text-white text-xs font-bold cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 text-[#FF6B1A]" />
                  <span>Resume Remaining ({queuePending.length})</span>
                </button>
              )}
              {failedResults.length > 0 && phase !== 'processing' && (
                <>
                  <button
                    type="button"
                    onClick={handleRetryFailed}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Retry Failed Records ({failedResults.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadFailedCsv}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 text-xs font-bold cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Failed Records</span>
                  </button>
                </>
              )}
            </div>

            {phase !== 'processing' && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={resetBulkWorkflow}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
                >
                  Start Another Batch
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetBulkWorkflow();
                    onBackToDirectory?.();
                  }}
                  className="px-4 py-2 rounded-xl bg-[#4A192B] hover:bg-[#35101E] text-white text-xs font-bold cursor-pointer"
                >
                  Return to Student Directory
                </button>
              </div>
            )}
          </div>

          {/* Failed rows detail */}
          {failedResults.length > 0 && (
            <div className="rounded-2xl border border-rose-200 overflow-hidden">
              <div className="px-4 py-2.5 bg-rose-50 text-xs font-bold text-rose-900">
                Failed Account Creations ({failedResults.length})
              </div>
              <div className="max-h-52 overflow-y-auto divide-y divide-rose-100">
                {failedResults.map((f, idx) => (
                  <div key={`${f.registerNumber}-${idx}`} className="px-4 py-2 text-xs flex justify-between gap-4">
                    <span className="font-mono font-bold text-slate-900">{f.registerNumber}</span>
                    <span className="text-rose-700">{f.reason}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* PHASE: SETUP & PREVIEW */}
      {phase === 'setup' && (
        <>
          {/* Method Tabs + Optional Cohort Config */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Left 2 cols: Method Selector & Inputs */}
            <div className="lg:col-span-2 bg-white rounded-3xl p-5 border border-[#C1C8B7] shadow-sm space-y-4">
              <div className="flex flex-wrap gap-2 border-b border-slate-100 pb-3">
                <button
                  type="button"
                  onClick={() => {
                    setMethod('range');
                    setPreviewData(null);
                    setPreviewError('');
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
                    method === 'range'
                      ? 'bg-[#4A192B] text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5 text-[#FF6B1A]" />
                  <span>Method A: Register Number Range</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMethod('import');
                    setPreviewData(null);
                    setPreviewError('');
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${
                    method === 'import'
                      ? 'bg-[#4A192B] text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#FF6B1A]" />
                  <span>Method B: Excel / CSV Upload</span>
                </button>
              </div>

              {method === 'range' ? (
                <form onSubmit={handlePreviewRange} className="space-y-4">
                  <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-start gap-2">
                    <Info className="w-4 h-4 text-[#4A192B] shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-bold text-slate-900">College Sequence Format: 01–99 followed by A0–Z9</p>
                      <p className="text-[11px] text-slate-600">
                        Suffixes must be exactly 2 characters under the same fixed prefix (e.g. <code className="font-mono font-bold">24H71A6198</code> &rarr; <code className="font-mono font-bold">24H71A6199</code> &rarr; <code className="font-mono font-bold">24H71A61A0</code> &hellip; <code className="font-mono font-bold">24H71A61Z9</code>). Never uses A10/B10.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="bulk-start-reg" className="block text-xs font-bold text-slate-700 mb-1">
                        Start Register Number <span className="text-rose-600">*</span>
                      </label>
                      <input
                        id="bulk-start-reg"
                        type="text"
                        value={startRegNo}
                        onChange={(e) => {
                          setStartRegNo(e.target.value);
                          setPreviewError('');
                          setPreviewData(null);
                        }}
                        placeholder="e.g. 24H71A6101"
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 font-mono text-xs uppercase font-bold text-[#4A192B] outline-none focus:ring-2 focus:ring-[#4A192B]/20 focus:border-[#4A192B]"
                      />
                    </div>

                    <div>
                      <label htmlFor="bulk-end-reg" className="block text-xs font-bold text-slate-700 mb-1">
                        End Register Number <span className="text-rose-600">*</span>
                      </label>
                      <input
                        id="bulk-end-reg"
                        type="text"
                        value={endRegNo}
                        onChange={(e) => {
                          setEndRegNo(e.target.value);
                          setPreviewError('');
                          setPreviewData(null);
                        }}
                        placeholder="e.g. 24H71A61C9"
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 font-mono text-xs uppercase font-bold text-[#4A192B] outline-none focus:ring-2 focus:ring-[#4A192B]/20 focus:border-[#4A192B]"
                      />
                    </div>
                  </div>

                  {localRangeValidation?.success && (
                    <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900 flex flex-wrap gap-x-4 gap-y-1">
                      <span>Prefix: <strong className="font-mono">{localRangeValidation.prefix}</strong></span>
                      <span>Generated Sequence Count: <strong>{localRangeValidation.totalCount}</strong> IDs</span>
                      <span>Range: <strong className="font-mono">{localRangeValidation.startRegisterNumber}</strong> &ndash; <strong className="font-mono">{localRangeValidation.endRegisterNumber}</strong></span>
                    </div>
                  )}

                  {localRangeValidation && !localRangeValidation.success && (
                    <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>{localRangeValidation.error}</span>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={isPreviewLoading || !startRegNo.trim() || !endRegNo.trim()}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#4A192B] hover:bg-[#35101E] disabled:opacity-50 text-white text-xs font-bold shadow-sm cursor-pointer"
                    >
                      {isPreviewLoading ? <RefreshCw className="w-4 h-4 animate-spin text-[#FF6B1A]" /> : <CheckCircle2 className="w-4 h-4 text-[#FF6B1A]" />}
                      <span>{isPreviewLoading ? 'Checking Existing Accounts...' : 'Generate Preview & Check Existing'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-slate-50 border border-slate-200">
                    <span className="text-xs text-slate-700 font-medium">
                      Download template files (.csv or .xlsx) containing a <code className="font-mono font-bold">register_number</code> column:
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleDownloadCsvTemplate}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-800 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-[#4A192B]" />
                        <span>CSV Template</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadXlsxTemplate}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-800 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-700" />
                        <span>XLSX Template</span>
                      </button>
                    </div>
                  </div>

                  <label className="block border-2 border-dashed border-slate-300 hover:border-[#4A192B] rounded-2xl p-6 text-center cursor-pointer transition-colors bg-slate-50/50">
                    <Upload className="w-7 h-7 text-[#4A192B] mx-auto mb-2" />
                    <span className="block text-xs font-bold text-slate-800">
                      {selectedFile ? `Selected: ${selectedFile.name}` : 'Click to select .CSV or .XLSX student list (Max 2 MB)'}
                    </span>
                    <span className="block text-[11px] text-slate-500 mt-1">
                      Up to {config.maxBatchSize} unique Register Numbers per batch. All rows validated on server before creation.
                    </span>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                  </label>
                </div>
              )}

              {previewError && (
                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{previewError}</span>
                </div>
              )}

              {reconciledCredential && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 space-y-2">
                  <p className="text-xs font-extrabold text-amber-950">
                    Reconciled Temporary Credential for {reconciledCredential.registerNumber} (Shown Once)
                  </p>
                  <p className="text-[11px] text-amber-900">
                    These temporary credentials are displayed only once. Copy and distribute securely.
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-white border border-amber-200">
                    <span className="font-mono text-sm font-black text-[#4A192B] select-all">
                      {reconciledCredential.temporaryPassword}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(reconciledCredential.temporaryPassword);
                          setCopiedReconciledPass(true);
                          setTimeout(() => setCopiedReconciledPass(false), 3000);
                        }}
                        className="px-3 py-1 rounded-lg bg-[#4A192B] text-white text-xs font-bold cursor-pointer"
                      >
                        {copiedReconciledPass ? 'Copied!' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setReconciledCredential(null)}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Right col: Optional Academic Cohort Settings */}
            <div className="bg-white rounded-3xl p-5 border border-[#C1C8B7] shadow-sm space-y-4">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">Academic Cohort Settings</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Optional batch standing applied to newly created accounts. Never auto-inferred from Register Numbers.
                </p>
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyCohort}
                  onChange={(e) => setApplyCohort(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#4A192B] focus:ring-[#4A192B]"
                />
                <span className="text-xs text-slate-800 leading-snug">
                  <strong>Assign Academic Year &amp; Term</strong> to newly provisioned accounts
                </span>
              </label>

              {applyCohort ? (
                <div className="space-y-3">
                  <div>
                    <label htmlFor="bulk-cohort-year" className="block text-xs font-bold text-slate-700 mb-1">
                      Current Academic Year &amp; Batch
                    </label>
                    <select
                      id="bulk-cohort-year"
                      value={cohortYear}
                      onChange={(e) => setCohortYear(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900"
                    >
                      <option value={2}>2nd Year ({ACADEMIC_YEAR_TO_BATCH[2]})</option>
                      <option value={3}>3rd Year ({ACADEMIC_YEAR_TO_BATCH[3]})</option>
                      <option value={4}>4th Year ({ACADEMIC_YEAR_TO_BATCH[4]})</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="bulk-cohort-term" className="block text-xs font-bold text-slate-700 mb-1">
                      Current Term
                    </label>
                    <select
                      id="bulk-cohort-term"
                      value={cohortTerm}
                      onChange={(e) => setCohortTerm(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900"
                    >
                      <option value={1}>Term 1 ({cohortYear}-1)</option>
                      <option value={2}>Term 2 ({cohortYear}-2)</option>
                    </select>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-2xl bg-amber-50/70 border border-amber-200/80 text-[11px] text-amber-900">
                  Accounts will be created with <strong>Profile Pending</strong> status; students confirm their own academic details on first login.
                </div>
              )}
            </div>
          </div>

          {/* Authoritative Preview Results */}
          {previewData && (
            <section className="bg-white rounded-3xl p-5 border border-[#C1C8B7] shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">Pre-Creation Validation &amp; Preview</h3>
                  <p className="text-xs text-slate-500">
                    {previewData.prefix
                      ? `Fixed Prefix: ${previewData.prefix} • Start: ${previewData.startRegisterNumber} • End: ${previewData.endRegisterNumber}`
                      : `File Import Preview (${previewData.fileType?.toUpperCase() || 'LIST'})`}
                    {' • '}No accounts have been created yet.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleConfirmProvision}
                  disabled={!previewData.summary?.newAccountsCount}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#4A192B] hover:bg-[#35101E] disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold shadow-md cursor-pointer"
                >
                  <Play className="w-4 h-4 text-[#FF6B1A]" />
                  <span>Confirm &amp; Create {previewData.summary?.newAccountsCount || 0} New Account(s)</span>
                </button>
              </div>

              {/* Preview Stat Pills */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                {[
                  { key: 'ALL', label: 'Total Requested', val: previewData.summary.totalRequested, cls: 'bg-slate-50 border-slate-200 text-slate-900' },
                  { key: 'NEW_ACCOUNT', label: 'New Accounts', val: previewData.summary.newAccountsCount, cls: 'bg-emerald-50 border-emerald-200 text-emerald-900' },
                  { key: 'ALREADY_EXISTS', label: 'Already Exists', val: previewData.summary.alreadyExistsCount, cls: 'bg-slate-100 border-slate-300 text-slate-800' },
                  { key: 'DUPLICATE', label: 'Duplicates', val: previewData.summary.duplicateCount, cls: 'bg-amber-50 border-amber-200 text-amber-900' },
                  { key: 'INVALID', label: 'Invalid Rows', val: previewData.summary.invalidCount, cls: 'bg-rose-50 border-rose-200 text-rose-900' },
                  { key: 'INCONSISTENT', label: 'Inconsistent', val: previewData.summary.inconsistentCount, cls: 'bg-orange-50 border-orange-200 text-orange-900' }
                ].map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setPreviewFilter(c.key)}
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${c.cls} ${
                      previewFilter === c.key ? 'ring-2 ring-[#4A192B]' : ''
                    }`}
                  >
                    <div className="text-[10px] font-bold uppercase opacity-80">{c.label}</div>
                    <div className="text-lg font-black mt-0.5">{c.val}</div>
                  </button>
                ))}
              </div>

              {/* Preview Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <div className="max-h-80 overflow-y-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 sticky top-0 z-10 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3 font-bold text-slate-700"># / Row</th>
                        <th className="py-2.5 px-3 font-bold text-slate-700">Register Number</th>
                        <th className="py-2.5 px-3 font-bold text-slate-700">Status</th>
                        <th className="py-2.5 px-3 font-bold text-slate-700">Details / Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredPreviewItems.map((item, idx) => {
                        const badge = STATUS_BADGE[item.status] || { label: item.status, cls: 'bg-slate-100 text-slate-700 border-slate-200' };
                        return (
                          <tr key={`${item.registerNumber}-${item.rowNumber}-${idx}`} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 text-slate-500 font-mono">{item.rowNumber}</td>
                            <td className="py-2 px-3 font-mono font-bold text-[#4A192B]">{item.registerNumber}</td>
                            <td className="py-2 px-3">
                              <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.cls}`}>
                                {badge.label}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-slate-600">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span>{item.reason}</span>
                                {item.canReconcile && (
                                  <button
                                    type="button"
                                    disabled={reconcilingReg === item.registerNumber}
                                    onClick={() => handleReconcileSingle(item.registerNumber)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-orange-100 hover:bg-orange-200 text-orange-900 font-bold text-[11px] cursor-pointer"
                                  >
                                    <Wrench className="w-3 h-3" />
                                    <span>{reconcilingReg === item.registerNumber ? 'Reconciling...' : 'Reconcile Safely'}</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
