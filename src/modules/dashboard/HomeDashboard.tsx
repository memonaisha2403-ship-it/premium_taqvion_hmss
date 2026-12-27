import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BedDouble,
  Bot,
  Building2,
  CalendarDays,
  CheckCircle2,
  Database,
  IndianRupee,
  Microscope,
  Pill,
  Receipt,
  Scan,
  Scissors,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Smartphone,
  Stethoscope,
  TrendingUp,
  UserPlus,
  Users,
  Video,
  Warehouse,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { t } from '../../i18n/translations';
import { Button, StatusChip } from '../../components/ui';
import { PatientPortalPage } from '../portal/PatientPortalPage';

export function HomeDashboard() {
  const navigate = useNavigate();
  const { session, language, can } = useAuthStore();

  const superData = useMemo(() => {
    if (!session?.isSuperAdmin) return null;
    const metrics = api.tenants.getPlatformMetrics(session);
    const tenants = api.tenants.list(session);
    const db = getDb();
    const chartData = tenants.map((ten) => ({
      name: ten.name.split(' ').slice(0, 2).join(' '),
      branches: db.branches.filter((b) => b.tenantId === ten.id && b.deletedAt === null).length,
      beds: db.beds.filter((b) => b.tenantId === ten.id && b.deletedAt === null).length,
      users: db.users.filter((u) => u.tenantId === ten.id && u.deletedAt === null).length,
    }));
    return { metrics, tenants, chartData };
  }, [session]);

  const tenantData = useMemo(() => {
    if (!session || session.isSuperAdmin) return null;
    const today = new Date().toISOString().slice(0, 10);
    const checklist = can('hospitals.view') ? api.admin.getSetupChecklist(session) : [];
    const beds = can('beds.view') ? api.admin.getBeds(session) : [];
    const services = can('services.view') ? api.services.list(session) : [];
    const breakGlass = can('break_glass.view') ? api.breakGlass.list(session) : [];
    const appointments = can('appointments.view') ? api.opd.listAppointments(session, today) : [];
    const queue = can('appointments.view') ? api.opd.getQueueBoard(session, today) : [];
    const pendingBg = breakGlass.filter((b) => b.status === 'pending_review');
    const availableBeds = beds.filter((b) => b.status === 'available').length;
    return {
      checklist,
      beds,
      availableBeds,
      services,
      pendingBg,
      appointments,
      queue,
      arrivedCount: appointments.filter((a) => a.status === 'arrived').length,
      triagedCount: appointments.filter((a) => a.status === 'triaged').length,
      bookedCount: appointments.filter((a) => a.status === 'booked').length,
    };
  }, [session, can]);

  if (!session) return null;

  if (session.activeRoleCode === 'patient_portal') {
    return <PatientPortalPage />;
  }

  if (session.isSuperAdmin && superData) {
    const { metrics, tenants, chartData } = superData;
    const attentionTenants = tenants.filter((x) => x.subscriptionStatus !== 'active');

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-[#020B2D]">
              {t(language, 'whatNeedsMeNow')}
            </h1>
            <p className="text-xs text-slate-600">
              Platform Super Admin · Multi-tenant governance (zero default patient-data access)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              leftIcon={<ShieldCheck className="h-4 w-4" />}
              onClick={() => navigate('/platform/isolation-test')}
            >
              Run Isolation Self-Test
            </Button>
            <Button
              variant="primary"
              onClick={() => navigate('/platform/create-tenant')}
            >
              Onboard New Tenant
            </Button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Total Tenants</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
              {metrics.totalTenants}
            </div>
            <div className="mt-1 text-xs text-slate-600 tabular-nums">
              {metrics.activeCount} active · {metrics.trialCount} trial · {metrics.suspendedCount} suspended
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Hospitals &amp; Branches</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
              {metrics.totalHospitals} / {metrics.totalBranches}
            </div>
            <div className="mt-1 text-xs text-slate-600">Multi-branch organisations</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Licensed Staff Users</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
              {metrics.totalUsers}
            </div>
            <div className="mt-1 text-xs text-slate-600">Across all active tenants</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Configured Beds</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-[#020B2D]">
              {metrics.totalBeds}
            </div>
            <div className="mt-1 text-xs text-slate-600">Wards, ICU, &amp; Private</div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-bold text-[#020B2D] mb-4">
              Tenant Infrastructure Footprint
            </h2>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 12, fill: '#475569' }} />
                  <Tooltip />
                  <Bar dataKey="beds" name="Beds" fill="#020B2D" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="users" name="Staff Users" fill="#12D9FF" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between">
            <div>
              <h2 className="text-sm font-bold text-[#020B2D] mb-3">
                Tenants Requiring Action
              </h2>
              {attentionTenants.length === 0 ? (
                <p className="text-xs text-slate-600">All tenants are active and healthy.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {attentionTenants.map((ten) => (
                    <li key={ten.id} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-bold text-[#020B2D]">{ten.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {ten.edition} edition · {ten.primaryContactName}
                        </div>
                      </div>
                      <StatusChip
                        tone={ten.subscriptionStatus === 'trial' ? 'amber' : 'red'}
                        label={ten.subscriptionStatus}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="mt-4 self-start"
              onClick={() => navigate('/platform/tenants')}
            >
              Manage All Tenants
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Tenant Roles (Admin / Owner / Clinical / Support)
  const completedCount = tenantData?.checklist.filter((c) => c.completed).length ?? 0;
  const totalChecklist = tenantData?.checklist.length ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">
            {t(language, 'whatNeedsMeNow')}
          </h1>
          <p className="text-xs text-slate-600">
            Signed in as <strong>{session.userName}</strong> · Role:{' '}
            <strong>{session.activeRoleName}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {can('clinical_notes.view') && (
            <Button
              variant="primary"
              leftIcon={<Stethoscope className="h-4 w-4" />}
              onClick={() => navigate('/emr/home')}
            >
              Doctor Workbench
            </Button>
          )}
          {can('patients.create') && (
            <Button
              variant="outline"
              leftIcon={<UserPlus className="h-4 w-4" />}
              onClick={() => navigate('/patients')}
            >
              Patient Directory &amp; Reg
            </Button>
          )}
          {can('appointments.view') && (
            <Button
              variant="primary"
              leftIcon={<CalendarDays className="h-4 w-4" />}
              onClick={() => navigate('/opd/appointments')}
            >
              OPD Queue &amp; Booking
            </Button>
          )}
          {can('lab.view') && (
            <Button
              variant="outline"
              leftIcon={<Microscope className="h-4 w-4" />}
              onClick={() => navigate('/lis')}
            >
              Laboratory (LIS)
            </Button>
          )}
          {can('pharmacy.view') && (
            <Button
              variant="outline"
              leftIcon={<Pill className="h-4 w-4" />}
              onClick={() => navigate('/pharmacy')}
            >
              Pharmacy
            </Button>
          )}
          {can('store.view') && (
            <Button
              variant="outline"
              leftIcon={<Warehouse className="h-4 w-4" />}
              onClick={() => navigate('/store')}
            >
              Central Store
            </Button>
          )}
          {can('billing.view') && (
            <Button
              variant="primary"
              leftIcon={<Receipt className="h-4 w-4" />}
              onClick={() => navigate('/billing')}
            >
              Billing &amp; Accounts
            </Button>
          )}
          {can('insurance.view') && (
            <Button
              variant="primary"
              leftIcon={<ShieldCheck className="h-4 w-4" />}
              onClick={() => navigate('/insurance')}
            >
              TPA &amp; Insurance Desk
            </Button>
          )}
          {can('ipd.view') && (
            <Button
              variant="primary"
              leftIcon={<BedDouble className="h-4 w-4" />}
              onClick={() => navigate('/ipd')}
            >
              IPD &amp; Nursing
            </Button>
          )}
          {can('er.view') && (
            <Button
              variant="outline"
              leftIcon={<Siren className="h-4 w-4" />}
              onClick={() => navigate('/er')}
            >
              Emergency (ER)
            </Button>
          )}
          {can('icu.view') && (
            <Button
              variant="outline"
              leftIcon={<Activity className="h-4 w-4" />}
              onClick={() => navigate('/icu')}
            >
              ICU &amp; NEWS2
            </Button>
          )}
          {can('ot.view') && (
            <Button
              variant="outline"
              leftIcon={<Scissors className="h-4 w-4" />}
              onClick={() => navigate('/ot')}
            >
              Operation Theatre
            </Button>
          )}
          {can('radiology.view') && (
            <Button
              variant="outline"
              leftIcon={<Scan className="h-4 w-4" />}
              onClick={() => navigate('/radiology')}
            >
              Radiology
            </Button>
          )}
          {can('owner_analytics.view') && (
            <Button
              variant="primary"
              leftIcon={<TrendingUp className="h-4 w-4" />}
              onClick={() => navigate('/analytics/owner')}
            >
              Owner Analytics (15 KPIs)
            </Button>
          )}
          {can('data_quality.view') && (
            <Button
              variant="outline"
              leftIcon={<Database className="h-4 w-4" />}
              onClick={() => navigate('/analytics/data-quality')}
            >
              Data Quality
            </Button>
          )}
          {can('ai_assistant.view') && (
            <Button
              variant="outline"
              leftIcon={<Bot className="h-4 w-4" />}
              onClick={() => navigate('/ai-assistant')}
            >
              AI Assistant
            </Button>
          )}
          {can('telemedicine.view') && (
            <Button
              variant="outline"
              leftIcon={<Video className="h-4 w-4" />}
              onClick={() => navigate('/telemedicine')}
            >
              Telemedicine (Video)
            </Button>
          )}
          {can('patient_portal.view') && (
            <Button
              variant="outline"
              leftIcon={<Smartphone className="h-4 w-4" />}
              onClick={() => navigate('/portal')}
            >
              Patient Portal
            </Button>
          )}
          {can('compliance_hardening.view') && (
            <Button
              variant="outline"
              leftIcon={<ShieldCheck className="h-4 w-4" />}
              onClick={() => navigate('/governance/compliance')}
            >
              ABDM / DPDP &amp; Sync
            </Button>
          )}
          {can('audit.view') && (
            <Button variant="outline" onClick={() => navigate('/governance/audit')}>
              Audit Viewer
            </Button>
          )}
          {can('hospitals.view') && (
            <Button variant="outline" onClick={() => navigate('/admin/checklist')}>
              Setup Checklist
            </Button>
          )}
        </div>
      </div>

      {/* Role-specific actionable summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {can('hospitals.view') && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Setup Completeness</span>
              <Building2 className="h-4 w-4 text-[#020B2D]" />
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-[#020B2D]">
              {completedCount} / {totalChecklist}
            </div>
            <div className="mt-2 h-2 w-full rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full bg-[#020B2D]"
                style={{
                  width: `${totalChecklist > 0 ? Math.round((completedCount / totalChecklist) * 100) : 0}%`,
                }}
              />
            </div>
          </div>
        )}

        {can('beds.view') && tenantData && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Bed Capacity Snapshot</span>
              <BedDouble className="h-4 w-4 text-[#020B2D]" />
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-[#020B2D]">
              {tenantData.availableBeds} / {tenantData.beds.length}
            </div>
            <div className="mt-1 text-xs text-slate-600">Beds currently available</div>
          </div>
        )}

        {can('services.view') && tenantData && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Active Tariff Services</span>
              <IndianRupee className="h-4 w-4 text-[#020B2D]" />
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-[#020B2D]">
              {tenantData.services.length}
            </div>
            <div className="mt-1 text-xs text-slate-600">Versioned Cash/TPA/PM-JAY rates</div>
          </div>
        )}

        {can('break_glass.view') && tenantData && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Break-Glass Queue</span>
              <ShieldAlert className="h-4 w-4 text-amber-600" />
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-[#020B2D]">
              {tenantData.pendingBg.length}
            </div>
            <div className="mt-1 text-xs text-slate-600">
              {tenantData.pendingBg.length > 0 ? 'Pending Medical Supt. review' : 'Queue clear'}
            </div>
          </div>
        )}
        {can('appointments.view') && tenantData && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Today&apos;s OPD Queue</span>
              <Stethoscope className="h-4 w-4 text-[#020B2D]" />
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-[#020B2D]">
              {tenantData.arrivedCount + tenantData.triagedCount}
            </div>
            <div className="mt-1 text-xs text-slate-600 tabular-nums">
              {tenantData.arrivedCount} arrived · {tenantData.triagedCount} triaged · {tenantData.bookedCount} booked
            </div>
          </div>
        )}
      </div>

      {/* Main Actionable Worklist */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-bold text-[#020B2D] mb-3">
            Priority Actions for {session.activeRoleName}
          </h2>

          {can('hospitals.view') && tenantData ? (
            <ul className="divide-y divide-slate-100">
              {tenantData.checklist.slice(0, 5).map((item) => (
                <li key={item.key} className="py-3 flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    {item.completed ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                    )}
                    <div>
                      <div className="text-xs font-semibold text-[#020B2D]">{item.title}</div>
                      <div className="text-[11px] text-slate-500">{item.metricLabel}</div>
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => navigate(item.route)}
                    leftIcon={<ArrowRight className="h-3.5 w-3.5" />}
                  >
                    Open
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="space-y-3 text-xs text-slate-600">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {can('appointments.view') && tenantData && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                    <div className="font-bold text-[#020B2D] mb-1">Active Waiting Queue</div>
                    <div className="text-lg font-bold tabular-nums text-[#020B2D]">
                      {tenantData.queue.filter((q) => q.status !== 'completed').length} patients in OPD
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">
                      Priority sorted: Emergency &rarr; Senior Citizen (60+) &rarr; Follow-up &rarr; Routine
                    </p>
                    <Button
                      variant="primary"
                      size="sm"
                      className="mt-3"
                      onClick={() => navigate('/opd/appointments')}
                    >
                      Open OPD Console
                    </Button>
                  </div>
                )}
                {can('patients.view') && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                    <div className="font-bold text-[#020B2D] mb-1">Registration &amp; Consent</div>
                    <p className="text-[11px] text-slate-500">
                      Quick &amp; full registration with phonetic duplicate detection, ABDM-ready fields, and consent checks.
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      onClick={() => navigate('/patients')}
                    >
                      Open Patient Directory
                    </Button>
                  </div>
                )}
              </div>
              {can('break_glass.create') && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                  Press <kbd className="font-mono bg-white border border-amber-300 rounded px-1">/</kbd> to quickly search patients. Cross-branch record access requires documented clinical justification.
                </div>
              )}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#020B2D]">Workspace Overview</h2>
            <Users className="h-4 w-4 text-slate-400" />
          </div>
          <dl className="grid grid-cols-1 gap-2.5 text-xs">
            <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
              <dt className="text-slate-500">Active Role</dt>
              <dd className="font-semibold text-[#020B2D]">{session.activeRoleName}</dd>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
              <dt className="text-slate-500">Hospital / Branch</dt>
              <dd className="font-semibold text-[#020B2D] text-right">
                {session.availableHospitals?.find((h) => h.hospitalId === session.hospitalId)?.hospitalName ?? session.hospitalId}
              </dd>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
              <dt className="text-slate-500">Authorized Modules</dt>
              <dd className="font-semibold text-[#020B2D]">{session.permissions.length} enabled</dd>
            </div>
          </dl>
          <p className="text-[11px] leading-relaxed text-slate-500">
            Navigation and actions automatically adapt to your assigned role and hospital branch. Contact your hospital administrator if you need access to another module.
          </p>
        </div>
      </div>
    </div>
  );
}
