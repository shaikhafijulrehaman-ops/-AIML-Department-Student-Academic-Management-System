import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { GraduationCap, Eye, EyeOff, Lock, User, ArrowRight, AlertCircle } from 'lucide-react';
import BRANDING from '../../config/branding';
import CollegeLogo from '../../components/CollegeLogo';
import CollegeBrandHeader from '../../components/CollegeBrandHeader';
import AppFooter from '../../components/AppFooter';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { THEMES } from '../../config/theme';

export default function StudentLoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { loginAsStudent, isStudentAuthenticated, loading } = useAuth();
  const { setTheme } = useTheme();

  useEffect(() => {
    setTheme(THEMES.STUDENT);
  }, [setTheme]);

  // Redirect already-authenticated students straight to their dashboard
  useEffect(() => {
    if (!loading && isStudentAuthenticated) {
      navigate('/student/dashboard', { replace: true });
    }
  }, [loading, isStudentAuthenticated, navigate]);

  const [registerNumber, setRegisterNumber] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(() => location.state?.authError || '');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!registerNumber.trim() || !password.trim()) {
      setError('Please enter Register Number and Password.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await loginAsStudent(registerNumber.trim(), password.trim());
      if (res.success) {
        navigate('/student/dashboard', { replace: true });
      } else {
        setError(res.error || 'Unable to complete login. Please try again.');
      }
    } catch (err) {
      setError('Unable to reach the authentication server. Please check your connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="app-shell bg-[#E8E0CF] text-[#1F2926]">
      {/* Top Header */}
      <header className="bg-white/85 backdrop-blur-md border-b border-[#D4CAB4] py-2.5 sm:py-3.5 px-3 sm:px-8 shadow-sm sticky top-0 z-30">
        <div className="max-w-6xl mx-auto">
          <CollegeBrandHeader
            badgeText="Student Login"
            badgeIcon={GraduationCap}
            variant="student"
          />
        </div>
      </header>

      {/* Main Login Card */}
      <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6 gap-4">
        <div className="w-full max-w-md bg-white rounded-3xl shadow-xl border border-[#D4CAB4] p-6 sm:p-8 space-y-5">
          {/* Institutional Branding Lockup */}
          <div className="text-center space-y-2.5">
            <div className="flex justify-center">
              <CollegeLogo size="lg" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-bold text-slate-900 leading-tight">
                {BRANDING.collegeName}
              </h1>
              <p className="text-xs font-bold text-[#5E8881]">
                {BRANDING.departmentName} ({BRANDING.departmentAbbr})
              </p>
              <div className="inline-block mt-2 px-3 py-0.5 rounded-full bg-[#7FA8A1]/20 text-[#3D6660] text-[11px] font-bold tracking-wide uppercase">
                Student Academic Portal
              </div>
            </div>
          </div>

          {/* Error Message */}
          {error && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Login Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5" htmlFor="student-regno">
                Register Number
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                  <User className="w-4 h-4" />
                </div>
                <input
                  id="student-regno"
                  type="text"
                  value={registerNumber}
                  onChange={(e) => setRegisterNumber(e.target.value.toUpperCase())}
                  placeholder="e.g. 22H71A6125"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-[#7FA8A1] focus:ring-2 focus:ring-[#7FA8A1]/30 text-xs sm:text-sm font-mono uppercase text-slate-800 outline-none transition-all"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5" htmlFor="student-password">
                Assigned Password
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  id="student-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter assigned password"
                  className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-slate-300 focus:border-[#7FA8A1] focus:ring-2 focus:ring-[#7FA8A1]/30 text-xs sm:text-sm text-slate-800 outline-none transition-all"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-600 focus:outline-none"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full min-h-[44px] flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#5E8881] hover:bg-[#4A6F68] active:scale-[0.99] text-white font-bold text-xs sm:text-sm shadow-md shadow-[#5E8881]/25 transition-all cursor-pointer disabled:opacity-60"
            >
              <GraduationCap className="w-4 h-4 text-white" />
              <span>{isSubmitting ? 'Authenticating...' : 'Login to Student Portal'}</span>
              <ArrowRight className="w-4 h-4 text-[#E8213A]" />
            </button>
          </form>
        </div>

        {/* Subtle UXITECH Branding Credit */}
        <div className="flex items-center justify-center">
          <a
            href="https://uxitech.in"
            target="_blank"
            rel="noopener noreferrer"
            className="group inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/70 hover:bg-white border border-[#D4CAB4]/80 text-[11px] font-semibold tracking-wide text-slate-600 hover:text-[#3D6660] shadow-2xs transition-all"
            aria-label="UXITECH"
          >
            <img
              src="/assets/branding/uxi-logo.jpeg"
              alt="UXITECH"
              className="w-5 h-5 rounded-full object-cover bg-black shrink-0"
            />
            <span>UXITECH</span>
          </a>
        </div>
      </main>

      {/* Footer */}
      <AppFooter variant="student" transparent />
    </div>
  );
}
