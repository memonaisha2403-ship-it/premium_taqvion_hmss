import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Sliders, RefreshCw } from 'lucide-react';
import { api } from '../../api';
import { subscribeCloudSync } from '../../api/cloudSync';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { HmsModuleKey, SubscriptionStatus, Tenant } from '../../types/tenant';
import { SUBSCRIPTION_TRANSITIONS } from '../../utils/stateMachine';
import { formatISTDate } from '../../utils/format';
import { CloudMigrationCard } from '../../components/admin/CloudMigrationCard';
import {
  Button,
  DataTable,
  Drawer,
  Modal,
  Select,
  StatusChip,
  Textarea,
  type DataColumn,
} from '../../components/ui';

const MODULE_LABELS: Record<HmsModuleKey, string> = {
  opd: 'OPD & Appointments',
  emr: 'Clinical EMR & e-Rx',
  lab: 'Laboratory & Diagnostics',
  pharmacy: 'Pharmacy & FEFO',
  store: 'Central Medical Store',
  billing: 'Billing & Revenue',
  insurance: 'TPA & Insurance Desk',
  ipd: 'IPD & Nursing MAR',
  er_icu_ot: 'ER, ICU, OT & Radiology',
  support: 'Support Departments',
  portal: 'Patient Portal (PWA)',
  ai_assistant: 'Assistive AI Drafts',
};

export function TenantsPage() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session)!;
  const pushToast = useToastStore((s) => s.push);
  const [refreshTick, setRefreshTick] = useState(0);
  const [selectedTenant, setSelectedTenant] = useState<Tenant | null>(null);
  const [statusModalTenant, setStatusModalTenant] = useState<Tenant | null>(null);
  const [nextStatus, setNextStatus] = useState<SubscriptionStatus>('active');
  const [statusReason, setStatusReason] = useState('');
  const [statusError, setStatusError] = useState('');

  useEffect(() => {
    let lastTick = -1;
    return subscribeCloudSync((st) => {
      if (lastTick !== -1 && st.remoteSyncTick !== lastTick) {
        setRefreshTick((t) => t + 1);
      }
      lastTick = st.remoteSyncTick;
    });
  }, []);

  const tenants = useMemo(() => {
    void refreshTick;
    return api.tenants.list(session);
  }, [session, refreshTick]);

  const activeSelected = useMemo(
    () => (selectedTenant ? tenants.find((t) => t.id === selectedTenant.id) ?? null : null),
    [selectedTenant, tenants]
  );

  const handleToggleModule = (tenantId: string, key: HmsModuleKey, current: boolean) => {
    try {
      api.tenants.toggleModule(session, tenantId, key, !current);
      setRefreshTick((t) => t + 1);
      pushToast({
        variant: 'success',
        title: `Module "${MODULE_LABELS[key]}" ${!current ? 'enabled' : 'disabled'}`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Update failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const openStatusModal = (ten: Tenant) => {
    const allowed = SUBSCRIPTION_TRANSITIONS[ten.subscriptionStatus];
    setStatusModalTenant(ten);
    setNextStatus(allowed[0] ?? ten.subscriptionStatus);
    setStatusReason('');
    setStatusError('');
  };

  const handleStatusSubmit = () => {
    if (!statusModalTenant) return;
    try {
      api.tenants.transitionStatus(session, statusModalTenant.id, nextStatus, statusReason);
      setStatusModalTenant(null);
      setRefreshTick((t) => t + 1);
      pushToast({ variant: 'success', title: `Subscription updated to ${nextStatus}` });
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Transition failed');
    }
  };

  const columns: DataColumn<Tenant>[] = [
    {
      key: 'name',
      header: 'Organisation',
      sortValue: (r) => r.name,
      csvValue: (r) => r.name,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#020B2D]">{r.name}</div>
          <div className="text-[11px] text-slate-500">{r.legalName}</div>
        </div>
      ),
    },
    {
      key: 'edition',
      header: 'Edition',
      sortValue: (r) => r.edition,
      csvValue: (r) => r.edition,
      render: (r) => <span className="uppercase text-xs font-semibold">{r.edition}</span>,
    },
    {
      key: 'status',
      header: 'Subscription',
      sortValue: (r) => r.subscriptionStatus,
      csvValue: (r) => r.subscriptionStatus,
      render: (r) => (
        <StatusChip
          tone={
            r.subscriptionStatus === 'active'
              ? 'green'
              : r.subscriptionStatus === 'trial'
              ? 'amber'
              : 'red'
          }
          label={r.subscriptionStatus}
        />
      ),
    },
    {
      key: 'contact',
      header: 'Primary Owner',
      csvValue: (r) => `${r.primaryContactName} (${r.primaryContactEmail})`,
      render: (r) => (
        <div>
          <div className="text-xs font-medium">{r.primaryContactName}</div>
          <div className="text-[11px] text-slate-500 font-mono">{r.primaryContactEmail}</div>
        </div>
      ),
    },
    {
      key: 'modules',
      header: 'Modules',
      align: 'right',
      csvValue: (r) => Object.values(r.modules).filter(Boolean).length,
      render: (r) => (
        <span className="font-mono text-xs">
          {Object.values(r.modules).filter(Boolean).length} / 12
        </span>
      ),
    },
    {
      key: 'created',
      header: 'Onboarded',
      sortValue: (r) => r.createdAt,
      csvValue: (r) => r.createdAt,
      render: (r) => <span className="text-xs text-slate-600">{formatISTDate(r.createdAt)}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => (
        <div className="inline-flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Sliders className="h-3.5 w-3.5" />}
            onClick={() => setSelectedTenant(r)}
          >
            Modules
          </Button>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => openStatusModal(r)}
          >
            Status
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Hospital Tenants &amp; Modules</h1>
          <p className="text-xs text-slate-600">
            Manage multi-hospital tenants, subscription states, and per-tenant module entitlements.
          </p>
        </div>
        <Button
          variant="primary"
          leftIcon={<Plus className="h-4 w-4" />}
          onClick={() => navigate('/platform/create-tenant')}
        >
          Onboard Tenant
        </Button>
      </div>

      <DataTable
        rows={tenants}
        columns={columns}
        keyField={(r) => r.id}
        searchText={(r) => `${r.name} ${r.legalName} ${r.primaryContactName} ${r.primaryContactEmail}`}
        searchPlaceholder="Search tenant, owner, email..."
        exportFilename="taqvion-tenants.csv"
        onExportLogged={(count) => api.audit.recordExport(session, 'platform_tenants', count)}
      />

      <CloudMigrationCard />

      {/* Module Toggles Drawer */}
      <Drawer
        open={Boolean(activeSelected)}
        onClose={() => setSelectedTenant(null)}
        title={activeSelected ? `Modules — ${activeSelected.name}` : 'Tenant Modules'}
        subtitle="Toggle HMS modules for this tenant (audit logged immediately)"
      >
        {activeSelected && (
          <div className="divide-y divide-slate-100">
            {(Object.keys(MODULE_LABELS) as HmsModuleKey[]).map((key) => {
              const enabled = activeSelected.modules[key];
              return (
                <div key={key} className="flex items-center justify-between py-3 gap-4">
                  <div>
                    <div className="text-sm font-semibold text-[#020B2D]">{MODULE_LABELS[key]}</div>
                    <div className="text-xs font-mono text-slate-500">{key}</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    onClick={() => handleToggleModule(activeSelected.id, key, enabled)}
                    className={`hms-focus relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                      enabled ? 'bg-[#020B2D]' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                        enabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </Drawer>

      {/* Subscription Transition Modal */}
      <Modal
        open={Boolean(statusModalTenant)}
        onClose={() => setStatusModalTenant(null)}
        title="Change Subscription Status"
        subtitle={statusModalTenant?.name}
        footer={
          <>
            <Button variant="outline" onClick={() => setStatusModalTenant(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleStatusSubmit}>
              Confirm Transition
            </Button>
          </>
        }
      >
        {statusModalTenant && (
          <div className="space-y-4">
            <div className="text-xs text-slate-600">
              Current status:{' '}
              <strong className="uppercase text-[#020B2D]">
                {statusModalTenant.subscriptionStatus}
              </strong>
            </div>
            <Select
              label="Target Status"
              value={nextStatus}
              onChange={(e) => setNextStatus(e.target.value as SubscriptionStatus)}
              options={SUBSCRIPTION_TRANSITIONS[statusModalTenant.subscriptionStatus].map((s) => ({
                value: s,
                label: s.toUpperCase(),
              }))}
            />
            <Textarea
              label="Audit Reason"
              required
              rows={3}
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              placeholder="e.g. Verified annual contract & NEFT receipt"
              error={statusError}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
