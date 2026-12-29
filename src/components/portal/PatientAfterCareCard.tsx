import {
  CalendarCheck,
  FileCheck2,
  HeartPulse,
  MessageSquarePlus,
  Pill,
  Video,
} from 'lucide-react';
import type { Appointment } from '../../types/opd';
import type { Prescription } from '../../types/emr';
import type { DischargeSummaryDoc } from '../../types/ipd';
import { formatISTDate } from '../../utils/format';
import { Button, StatusChip } from '../ui';

interface PatientAfterCareCardProps {
  appointments: Appointment[];
  signedPrescriptions: Prescription[];
  signedDischargeSummaries: DischargeSummaryDoc[];
  releasedLabCount: number;
  releasedRadCount: number;
  onBookNextVisit: () => void;
  onOpenVideo: () => void;
  onOpenRecords: () => void;
  onOpenFeedback: () => void;
  cardClassName?: string;
}

/**
 * TAQVION After-Care hub rendered inside the existing Patient Portal Home tab.
 * Uses strictly released reports and doctor-signed prescriptions/discharge summaries.
 */
export function PatientAfterCareCard({
  appointments,
  signedPrescriptions,
  signedDischargeSummaries,
  releasedLabCount,
  releasedRadCount,
  onBookNextVisit,
  onOpenVideo,
  onOpenRecords,
  onOpenFeedback,
  cardClassName = 'rounded-xl border border-slate-200 bg-white p-4 space-y-3',
}: PatientAfterCareCardProps) {
  const today = new Date().toISOString().slice(0, 10);
  const upcomingAppointments = appointments
    .filter(
      (a) =>
        a.appointmentDate >= today &&
        (a.status === 'booked' ||
          a.status === 'arrived' ||
          a.status === 'triaged' ||
          a.status === 'in_consultation')
    )
    .sort((a, b) => a.appointmentDate.localeCompare(b.appointmentDate));

  const latestDischarge = signedDischargeSummaries[0] ?? null;
  const latestRx = signedPrescriptions[0] ?? null;
  const totalReports = releasedLabCount + releasedRadCount;

  // Build medicine schedule from latest signed discharge take-home Rx OR latest signed OPD Rx
  const meds =
    latestDischarge && latestDischarge.takeHomeRx.length > 0
      ? latestDischarge.takeHomeRx.map((r) => ({
          name: r.drugName,
          schedule: `${r.dose} · ${r.frequency} · ${r.durationDays}d`,
          note: r.instructions,
        }))
      : (latestRx?.items ?? []).map((item) => ({
          name: item.brandName || item.genericName,
          schedule: `${item.dose} · ${item.frequency} · ${item.durationDays}d`,
          note: item.timingInstruction || item.notes || '',
        }));

  const followUpDate = latestDischarge?.followUpDate || upcomingAppointments[0]?.appointmentDate;

  return (
    <div className={cardClassName}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <HeartPulse className="h-4 w-4 text-[#020B2D]" />
          <h3 className="font-bold text-[#020B2D]">TAQVION After-Care</h3>
        </div>
        <StatusChip
          tone={followUpDate ? 'blue' : 'green'}
          label={followUpDate ? `Next Visit: ${formatISTDate(followUpDate)}` : 'Care Plan Active'}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        {/* Follow-up reminders */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 font-bold text-[#020B2D]">
            <CalendarCheck className="h-3.5 w-3.5 text-[#0F1D4A]" />
            Follow-Up Reminders
          </div>
          {upcomingAppointments.length > 0 ? (
            <div className="text-slate-700">
              <div className="font-semibold">{upcomingAppointments[0].doctorName}</div>
              <div className="text-[11px] text-slate-600">
                {formatISTDate(upcomingAppointments[0].appointmentDate)} at {upcomingAppointments[0].slotTime}
              </div>
            </div>
          ) : latestDischarge?.followUpDate ? (
            <div className="text-slate-700">
              Recommended discharge review on{' '}
              <strong>{formatISTDate(latestDischarge.followUpDate)}</strong>.
            </div>
          ) : (
            <p className="text-slate-500">No upcoming follow-up visit scheduled yet.</p>
          )}
        </div>

        {/* Medicine schedule */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 font-bold text-[#020B2D]">
            <Pill className="h-3.5 w-3.5 text-[#0F1D4A]" />
            Active Medicine Schedule
          </div>
          {meds.length > 0 ? (
            <ul className="space-y-1">
              {meds.slice(0, 3).map((m, i) => (
                <li key={`${m.name}-${i}`} className="text-[11px] text-slate-700">
                  <strong className="text-[#020B2D]">{m.name}</strong> — {m.schedule}
                </li>
              ))}
              {meds.length > 3 && (
                <li className="text-[11px] text-slate-500">
                  +{meds.length - 3} more in Records &amp; Rx
                </li>
              )}
            </ul>
          ) : (
            <p className="text-slate-500">No active signed prescription on file.</p>
          )}
        </div>

        {/* Report availability */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 font-bold text-[#020B2D]">
            <FileCheck2 className="h-3.5 w-3.5 text-[#0F1D4A]" />
            Released Reports Ready
          </div>
          <div className="text-slate-700 tabular-nums">
            <strong className="text-[#020B2D]">{totalReports}</strong> report{totalReports === 1 ? '' : 's'} ({releasedLabCount} lab · {releasedRadCount} imaging)
          </div>
          <div className="text-[11px] text-slate-600 tabular-nums">
            {signedPrescriptions.length} signed Rx · {signedDischargeSummaries.length} discharge summary
          </div>
        </div>
      </div>

      {/* Post-discharge instructions */}
      {latestDischarge?.advice && (
        <div className="rounded-lg border border-cyan-200 bg-cyan-50/60 px-3.5 py-2.5 text-xs text-[#020B2D]">
          <div className="font-bold">Post-Discharge Care Instructions</div>
          <p className="mt-0.5 text-slate-700">{latestDischarge.advice}</p>
        </div>
      )}

      {/* Quick Actions */}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button size="sm" variant="primary" leftIcon={<CalendarCheck className="h-3.5 w-3.5" />} onClick={onBookNextVisit}>
          Book Next Visit
        </Button>
        <Button size="sm" variant="outline" leftIcon={<Video className="h-3.5 w-3.5" />} onClick={onOpenVideo}>
          Video Access
        </Button>
        <Button size="sm" variant="outline" leftIcon={<FileCheck2 className="h-3.5 w-3.5" />} onClick={onOpenRecords}>
          View Reports &amp; Rx
        </Button>
        <Button size="sm" variant="outline" leftIcon={<MessageSquarePlus className="h-3.5 w-3.5" />} onClick={onOpenFeedback}>
          Share Feedback
        </Button>
      </div>
    </div>
  );
}
