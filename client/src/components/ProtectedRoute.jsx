import React from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, RotateCcw, LogIn } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

function SessionLoadingScreen({ variant = 'student', label = 'Verifying session...' }) {
  const isHod = variant === 'hod';
  return (
    <div className={`app-shell ${isHod ? 'bg-[#D7DCCF]' : 'bg-[#E8E0CF]'} flex items-center justify-center p-4`}>
      <div className="flex flex-col items-center gap-3">
        <div
          className={`w-10 h-10 border-4 ${
            isHod ? 'border-[#4A192B]' : 'border-[#5E8881]'
          } border-t-transparent rounded-full animate-spin`}
        />
        <p className={`text-sm font-semibold ${isHod ? 'text-[#4A192B]' : 'text-[#1F2926]'}`}>
          {label}
        </p>
      </div>
    </div>
  );
}

function SessionRecoveryScreen({ variant = 'student', error, onRetry, onBackToLogin }) {
  const isHod = variant === 'hod';
  return (
    <div className={`app-shell ${isHod ? 'bg-[#D7DCCF]' : 'bg-[#E8E0CF]'} flex items-center justify-center p-4`}>
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl border border-[#D4CAB4] p-6 sm:p-8 text-center space-y-5">
        <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 mx-auto flex items-center justify-center">
          <AlertCircle className="w-6 h-6" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
            Session Verification Interrupted
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            {error || 'Unable to reach the server to verify your workspace. Please try again or sign in again.'}
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
          <button
            type="button"
            onClick={onRetry}
            className={`flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl ${
              isHod ? 'bg-[#4A192B] hover:bg-[#35101E]' : 'bg-[#5E8881] hover:bg-[#4A6F68]'
            } text-white text-xs font-bold shadow-md transition-all cursor-pointer`}
          >
            <RotateCcw className="w-4 h-4" />
            <span>Retry Connection</span>
          </button>
          <button
            type="button"
            onClick={onBackToLogin}
            className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-all cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            <span>Return to Login</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Route protection for Admin / HOD Portal
 * Waits for session verification to resolve before redirecting or rendering dashboard.
 */
export const RequireAdminAuth = ({ children }) => {
  const { loading, isAdminAuthenticated, sessionError, retryAuth, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  if (loading) {
    return <SessionLoadingScreen variant="hod" label="Loading HOD console..." />;
  }

  if (sessionError && isAdminAuthenticated) {
    return (
      <SessionRecoveryScreen
        variant="hod"
        error={sessionError.message}
        onRetry={retryAuth}
        onBackToLogin={() => {
          logout();
          navigate('/admin/login', { replace: true });
        }}
      />
    );
  }

  if (!isAdminAuthenticated) {
    return (
      <Navigate
        to="/admin/login"
        state={{ from: location, authError: sessionError?.message || null }}
        replace
      />
    );
  }

  return children;
};

/**
 * Route protection for Student Portal
 * Waits for backend session verification and avoids infinite loading spinners.
 */
export const RequireStudentAuth = ({ children }) => {
  const { loading, isStudentAuthenticated, activeStudent, sessionError, retryAuth, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  if (loading) {
    return <SessionLoadingScreen variant="student" label="Loading student workspace..." />;
  }

  if (!isStudentAuthenticated) {
    return (
      <Navigate
        to="/student/login"
        state={{ from: location, authError: sessionError?.message || null }}
        replace
      />
    );
  }

  if (!activeStudent) {
    return (
      <SessionRecoveryScreen
        variant="student"
        error={
          sessionError?.message ||
          'Your student profile could not be loaded. Please retry or sign in again.'
        }
        onRetry={retryAuth}
        onBackToLogin={() => {
          logout();
          navigate('/student/login', { replace: true });
        }}
      />
    );
  }

  return children;
};

export default { RequireAdminAuth, RequireStudentAuth };
