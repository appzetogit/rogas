import { useEffect, useState } from 'react';
import { LogOut, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** "Sign out?" confirmation before the vendor leaves the partner session (sidebar and Profile buttons). */
export default function SignOutConfirmDialog({ onCancel, onConfirm }) {
  const { t } = useTranslation('vendor');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={busy ? undefined : onCancel}>
      <div role="dialog" aria-modal="true" aria-labelledby="signout-title" className="bg-white w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-3">
          <h2 id="signout-title" className="text-[16px] font-extrabold text-slate-900 flex items-center gap-2">
            <LogOut className="w-5 h-5 text-error" /> {t('Sign out?')}
          </h2>
          {!busy && (
            <button type="button" onClick={onCancel} aria-label={t('Close')} className="p-1 rounded-lg hover:bg-slate-100"><X className="w-4 h-4" /></button>
          )}
        </div>
        <p className="text-[13px] text-slate-700 mb-4">
          {t('Are you sure you want to sign out of your partner account? You will need your phone number and an OTP to sign in again.')}
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} disabled={busy} autoFocus className="flex-1 py-3 rounded-xl border border-slate-300 font-bold text-[13px] disabled:opacity-50">{t('Cancel')}</button>
          <button type="button" onClick={confirm} disabled={busy} className="flex-1 py-3 rounded-xl bg-error text-white font-bold text-[13px] flex items-center justify-center gap-2 disabled:opacity-70">
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} {t('Sign Out')}
          </button>
        </div>
      </div>
    </div>
  );
}
