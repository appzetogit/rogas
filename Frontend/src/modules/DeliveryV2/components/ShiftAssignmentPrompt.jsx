import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CalendarCheck, Loader2, X } from 'lucide-react';
import { dmbDeliveryAPI, dmbExtraDriverAPI } from '@food/api';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';

const formatDate = (d) => new Date(d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
const formatDeadline = (d) => new Date(d).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

// Slot assignments the driver has not answered yet (same rule as the Accept/Decline buttons on ShiftsV2).
export const pendingAssignments = (shifts) => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return (shifts || [])
    .filter((s) => s.status === 'scheduled' && new Date(s.date) >= today && (!s.assignment?.state || s.assignment.state === 'pending'))
    .sort((a, b) => new Date(a.date) - new Date(b.date) || String(a.slot?.startTime || '').localeCompare(String(b.slot?.startTime || '')));
};

/**
 * Popup on the driver dashboard: shows each zone/slot assignment waiting for an answer, with Accept / Decline
 * and a link to the full My Shifts page. "Later" hides it until the next visit (per session).
 */
const ShiftAssignmentPrompt = () => {
  const { t } = useTranslation('driver');
  const navigate = useNavigate();
  const location = useLocation();
  const [pending, setPending] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem('dmb_shift_prompt_dismissed') === '1'; } catch { return false; }
  });

  const onShiftsPage = location.pathname.includes('/shifts');

  useEffect(() => {
    if (onShiftsPage) return;
    let cancelled = false;
    dmbDeliveryAPI.getShifts()
      .then((res) => { if (!cancelled) setPending(pendingAssignments(res?.data?.data?.shifts)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [onShiftsPage]);

  if (onShiftsPage || dismissed || pending.length === 0) return null;

  const dismiss = () => {
    try { sessionStorage.setItem('dmb_shift_prompt_dismissed', '1'); } catch { /* ignore */ }
    setDismissed(true);
  };

  // Other screens (the home "My Shifts" card) reload their own count when an assignment is answered here.
  const removeShift = (id) => {
    setPending((prev) => prev.filter((s) => s._id !== id));
    window.dispatchEvent(new Event('dmb:shifts-changed'));
  };

  const handleAccept = async (shift) => {
    try {
      setBusyId(shift._id);
      await dmbDeliveryAPI.confirmShift(shift._id);
      removeShift(shift._id);
      toast.success(t('Assignment accepted'));
    } catch (err) {
      toast.error(err?.response?.data?.message || t('Could not accept this assignment'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDecline = async (shift) => {
    const reason = window.prompt(t('Why can you not take it? (optional)'));
    if (reason === null) return;
    try {
      setBusyId(shift._id);
      await dmbExtraDriverAPI.declineShift(shift._id, reason);
      removeShift(shift._id);
      toast.success(t('Assignment declined'));
    } catch (err) {
      toast.error(err?.response?.data?.message || t('Could not decline this assignment'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[998] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl p-5 w-full max-w-sm shadow-2xl border border-gray-100 animate-in fade-in zoom-in duration-200 max-h-[85vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full bg-[#9ef3d7] flex items-center justify-center text-[#00604c] shrink-0">
              <CalendarCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-black text-gray-900">{t('New slot assignment')}</h3>
              <p className="text-xs text-gray-500 font-medium">{t('Please accept or decline your assigned slots.')}</p>
            </div>
          </div>
          <button onClick={dismiss} className="p-1.5 rounded-full hover:bg-gray-100 text-gray-500" aria-label={t('Close')}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2 overflow-y-auto">
          {pending.map((shift) => (
            <div key={shift._id} className="rounded-2xl border border-gray-200 p-3">
              <div className="flex items-center gap-3">
                <div className="rounded-full bg-gray-50 p-2 shrink-0 text-lg leading-none">{shift.slot?.icon || '🕐'}</div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#2B2B2B] truncate">{shift.slot?.name || shift.slotKey}</p>
                  <p className="text-xs text-gray-500 font-medium">
                    {formatDate(shift.date)}{shift.slot?.startTime ? ` • ${shift.slot.startTime}-${shift.slot.endTime}` : ''}
                  </p>
                  {shift.zoneName && <p className="text-[11px] text-gray-500 font-semibold">{t('Zone: {{zone}}', { zone: shift.zoneName })}</p>}
                  {shift.assignment?.respondBy && (
                    <p className="text-[11px] text-amber-700 font-bold">{t('Answer before {{time}}', { time: formatDeadline(shift.assignment.respondBy) })}</p>
                  )}
                </div>
              </div>
              <div className="flex gap-2 mt-3">
                <button
                  onClick={() => handleDecline(shift)}
                  disabled={busyId === shift._id}
                  className="flex-1 border border-gray-300 text-gray-700 text-xs font-bold py-2 rounded-xl disabled:opacity-60"
                >
                  {t('Decline')}
                </button>
                <button
                  onClick={() => handleAccept(shift)}
                  disabled={busyId === shift._id}
                  className="flex-1 bg-[#1F7A63] text-white text-xs font-bold py-2 rounded-xl disabled:opacity-60 flex items-center justify-center"
                >
                  {busyId === shift._id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t('Accept')}
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="flex gap-2 mt-4">
          <button onClick={dismiss} className="flex-1 py-2.5 text-sm font-bold text-gray-600 rounded-2xl border border-gray-200">
            {t('Later')}
          </button>
          <button
            onClick={() => navigate('/food/delivery/shifts')}
            className="flex-1 py-2.5 text-sm font-bold text-[#00604c] rounded-2xl bg-[#9ef3d7]"
          >
            {t('View all shifts')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ShiftAssignmentPrompt;
