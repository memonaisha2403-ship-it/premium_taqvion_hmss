import { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { Button, ErrorState } from '../../components/ui';
import { PatientBanner } from '../../components/clinical/PatientBanner';
import { SoapNotesSection } from './SoapNotesSection';
import { EPrescriptionPanel } from './EPrescriptionPanel';
import { OrdersPanel } from './OrdersPanel';
import { ClinicalHistoryPanel } from './ClinicalHistoryPanel';
import { CertificatesPanel } from './CertificatesPanel';

type EmrTab = 'soap' | 'rx' | 'orders' | 'history' | 'certs' | 'trends';

export function EncounterWorkspacePage() {
  const { appointmentId } = useParams<{ appointmentId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<EmrTab>(() => (searchParams.get('tab') as EmrTab) || 'soap');

  const data = useMemo(() => {
    void tick;
    if (!session || !appointmentId) return { error: 'Missing appointment ID' };
    try {
      const encounter = api.emr.getOrCreateEncounterForAppointment(session, appointmentId);
      const chart = api.emr.getPatientChart(session, encounter.patientId);
      const templates = api.emr.getTemplates(session);
      const dash = api.emr.getDoctorDashboard(session);
      return { encounter, chart, templates, attendingDoctors: dash.attendingDoctors, error: null };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Unable to open encounter' };
    }
  }, [session, appointmentId, tick]);

  if (!session) return null;

  if (data.error || !data.encounter || !data.chart) {
    return (
      <div className="space-y-4">
        <Button variant="outline" size="sm" leftIcon={<ArrowLeft className="h-4 w-4" />} onClick={() => navigate('/emr/home')}>
          Doctor Home
        </Button>
        <ErrorState title="Unable to open Clinical Encounter" message={data.error ?? 'Unknown error'} />
      </div>
    );
  }

  const { encounter, chart, templates, attendingDoctors } = data;
  const refresh = () => setTick((t) => t + 1);

  const tabs: [EmrTab, string][] = [
    ['soap', 'SOAP & ICD-10'],
    ['rx', `E-Prescription (${chart.prescriptions.length})`],
    ['orders', `Orders (${chart.orders.length})`],
    ['history', `Allergies, Problems & Vaccines (${chart.allergies.length + chart.problems.length})`],
    ['certs', `Certificates & Referrals (${chart.documents.length})`],
    ['trends', 'Vitals Trends & Growth Chart'],
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" leftIcon={<ArrowLeft className="h-4 w-4" />} onClick={() => navigate('/emr/home')}>
            Doctor Home
          </Button>
          <span className="text-xs font-semibold text-slate-600">
            Visit Date: <strong className="font-mono text-[#020B2D]">{encounter.visitDate}</strong>
          </span>
        </div>

        <Button
          variant="outline"
          size="sm"
          leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
          onClick={() => navigate(`/patients/${chart.patient.id}`)}
        >
          Patient 360
        </Button>
      </div>

      {/* Pinned Patient Banner */}
      <PatientBanner patient={chart.patient} />

      {/* Encounter Sub-navigation */}
      <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1 w-fit">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === key ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'soap' && (
        <SoapNotesSection
          encounter={encounter}
          templates={templates}
          attendingDoctors={attendingDoctors}
          onRefresh={refresh}
        />
      )}

      {tab === 'rx' && (
        <EPrescriptionPanel
          encounter={encounter}
          patient={chart.patient}
          allergies={chart.allergies}
          prescriptions={chart.prescriptions}
          attendingDoctors={attendingDoctors}
          onRefresh={refresh}
        />
      )}

      {tab === 'orders' && (
        <OrdersPanel encounterId={encounter.id} orders={chart.orders} onRefresh={refresh} />
      )}

      {tab === 'history' && (
        <ClinicalHistoryPanel
          mode="history"
          patient={chart.patient}
          allergies={chart.allergies}
          problems={chart.problems}
          vaccinations={chart.vaccinations}
          healthReadings={chart.healthReadings}
          onRefresh={refresh}
        />
      )}

      {tab === 'certs' && (
        <CertificatesPanel
          encounter={encounter}
          patient={chart.patient}
          documents={chart.documents}
          attendingDoctors={attendingDoctors}
          onRefresh={refresh}
        />
      )}

      {tab === 'trends' && (
        <ClinicalHistoryPanel
          mode="trends"
          patient={chart.patient}
          allergies={chart.allergies}
          problems={chart.problems}
          vaccinations={chart.vaccinations}
          healthReadings={chart.healthReadings}
          onRefresh={refresh}
        />
      )}
    </div>
  );
}
