import React from 'react';
import BRANDING from '../config/branding';

/**
 * AppFooter Component
 * Consistent, responsive footer adhering to flex-column sticky-bottom layout
 * (margin-top: auto, safe-area inset bottom padding, zero fixed-position hacks).
 */
export default function AppFooter({
  variant = 'student',
  portalLabel = '',
  transparent = false,
  className = ''
}) {
  const borderClass =
    variant === 'hod'
      ? 'border-[#C1C8B7]'
      : 'border-[#D4CAB4]';

  const surfaceClass = transparent
    ? 'text-slate-600'
    : `bg-white border-t ${borderClass} text-slate-600`;

  return (
    <footer
      className={`app-footer-safe px-4 text-center text-xs ${surfaceClass} ${className}`}
    >
      <p>
        &copy; {new Date().getFullYear()} {BRANDING.collegeName} &bull; {BRANDING.departmentName}
        {portalLabel ? ` \u2022 ${portalLabel}` : ''}
      </p>
    </footer>
  );
}
