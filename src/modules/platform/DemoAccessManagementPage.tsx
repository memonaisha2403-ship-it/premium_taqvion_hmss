import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import {
  Button,
  Drawer,
  Input,
  Modal,
  Select,
  StatusChip,
  Textarea,
} from '../../components/ui';
import {
  demoAccessClient,
  type DemoAdminDetailResponse,
  type GeneratedDemoAccountResponse,
} from '../../api/demoAccessClient';
import {
  ALL_DEMO_PANEL_IDS,
  DEMO_PANEL_CATALOG,
  DEMO_PUBLIC_LOGIN_URL,
  formatDemoCredentialsShareText,
  generateStrongDemoPasswordBrowser,
  getDemoPanelById,
  validateDemoPasswordStrength,
} from '../../data/demoPanels';
import { useToastStore } from '../../store/useToastStore';
import type {
  DemoAccountStatus,
  DemoAccountSummary,
  DemoAuditLogEntry,
  DemoDashboardStats,
  DemoEffectiveStatus,
  DemoValidityPreset,
} from '../../types/demoAccess';

const VALIDITY_OPTIONS: { value: DemoValidityPreset; label: string }[] = [
  { value: '1d', label: '1 Day' },
  { value: '3d', label: '3 Days' },
  { value: '7d', label: '7 Days (Default)' },
  { value: '15d', label: '15 Days' },
  { value: '30d', label: '30 Days' },
  { value: 'custom', label: 'Custom Date & Time' },
  { value: 'never', label: 'No Expiry (Active until revoked)' },
];

const PANEL_CATEGORIES = [
  'Management',
  'Clinical',
  'Diagnostics',
  'Operations',
  'Support',
  'Patient',
] as const;

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function statusBadgeTone(status: DemoEffectiveStatus): 'green' | 'neutral' | 'red' | 'amber' {
  switch (status) {
    case 'active':
      return 'green';
    case 'expired':
      return 'amber';
    case 'revoked':
      return 'red';
    default:
      return 'neutral';
  }
}

function statusLabel(status: DemoEffectiveStatus): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'expired':
      return 'Expired';
    case 'revoked':
      return 'Revoked';
    default:
      return 'Inactive';
  }
}

function PanelPicker({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const toggle = (id: string) => {
    if (selected.includes(id)) {
      onChange(selected.filter((x) => x !== id));
    } else {
      onChange([...selected, id]);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700">
          Authorized Demo Panels ({selected.length} / {DEMO_PANEL_CATALOG.length})
        </span>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange([...ALL_DEMO_PANEL_IDS])}
          >
            Select All
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => onChange([])}>
            Clear All
          </Button>
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50/60 p-3 space-y-3">
        {PANEL_CATEGORIES.map((category) => {
          const items = DEMO_PANEL_CATALOG.filter((p) => p.category === category);
          if (items.length === 0) return null;
          return (
            <div key={category}>
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                {category}
              </p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {items.map((panel) => {
                  const checked = selected.includes(panel.id);
                  return (
                    <label
                      key={panel.id}
                      className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                        checked
                          ? 'border-[#020B2D] bg-white text-[#020B2D]'
                          : 'border-slate-200 bg-white/60 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(panel.id)}
                        className="mt-0.5 h-3.5 w-3.5 rounded accent-[#020B2D]"
                      />
                      <span className="min-w-0">
                        <span className="block font-semibold truncate">{panel.label}</span>
                        <span className="block text-[10px] text-slate-500 line-clamp-1">
                          {panel.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function DemoAccessManagementPage() {
  const pushToast = useToastStore((s) => s.push);

  const [activeTab, setActiveTab] = useState<'accounts' | 'audit'>('accounts');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<DemoAccountSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<DemoAuditLogEntry[]>([]);
  const [stats, setStats] = useState<DemoDashboardStats>({
    totalAccounts: 0,
    activeAccounts: 0,
    expiredAccounts: 0,
    inactiveOrRevokedAccounts: 0,
    activeSessions: 0,
    expiringSoonAccounts: 0,
  });

  // Search & Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | DemoEffectiveStatus>('all');
  const [expiryFilter, setExpiryFilter] = useState<'all' | 'soon_48h' | 'never' | 'expired'>('all');

  // Create modal
  const [showCreate, setShowCreate] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [formClientName, setFormClientName] = useState('');
  const [formOrgName, setFormOrgName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formContact, setFormContact] = useState('');
  const [formAutoPassword, setFormAutoPassword] = useState(true);
  const [formPassword, setFormPassword] = useState('');
  const [formShowPassword, setFormShowPassword] = useState(false);
  const [formValidity, setFormValidity] = useState<DemoValidityPreset>('7d');
  const [formCustomExpiry, setFormCustomExpiry] = useState('');
  const [formPanels, setFormPanels] = useState<string[]>([
    'hospital_owner',
    'hospital_admin',
    'doctor',
    'reception',
  ]);
  const [formStatus, setFormStatus] = useState<DemoAccountStatus>('active');
  const [formNotes, setFormNotes] = useState('');

  // One-time Generated Credentials Modal
  const [generatedCreds, setGeneratedCreds] = useState<GeneratedDemoAccountResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Edit Account / Panels Modal
  const [editTarget, setEditTarget] = useState<DemoAccountSummary | null>(null);
  const [editMode, setEditMode] = useState<'details' | 'panels'>('details');
  const [editClientName, setEditClientName] = useState('');
  const [editOrgName, setEditOrgName] = useState('');
  const [editContact, setEditContact] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editPanels, setEditPanels] = useState<string[]>([]);
  const [editBusy, setEditBusy] = useState(false);

  // Extend Validity Modal
  const [extendTarget, setExtendTarget] = useState<DemoAccountSummary | null>(null);
  const [extendPreset, setExtendPreset] = useState<DemoValidityPreset>('7d');
  const [extendCustom, setExtendCustom] = useState('');
  const [extendBusy, setExtendBusy] = useState(false);

  // Reset Password Modal
  const [resetTarget, setResetTarget] = useState<DemoAccountSummary | null>(null);
  const [resetAuto, setResetAuto] = useState(true);
  const [resetPassword, setResetPassword] = useState('');
  const [resetShowPwd, setResetShowPwd] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);

  // Details & Audit Drawer
  const [detailTarget, setDetailTarget] = useState<DemoAdminDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Delete confirm modal
  const [deleteTarget, setDeleteTarget] = useState<DemoAccountSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [listRes, auditRes] = await Promise.all([
        demoAccessClient.listAccounts(),
        demoAccessClient.listAuditLogs(),
      ]);
      setAccounts(Array.isArray(listRes?.accounts) ? listRes.accounts : []);
      setStats(
        listRes?.stats ?? {
          totalAccounts: 0,
          activeAccounts: 0,
          expiredAccounts: 0,
          inactiveOrRevokedAccounts: 0,
          activeSessions: 0,
          expiringSoonAccounts: 0,
        }
      );
      setAuditLogs(Array.isArray(auditRes?.auditLogs) ? auditRes.auditLogs : []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach server.';
      setLoadError(msg);
      pushToast({
        variant: 'error',
        title: 'Failed to load demo accounts',
        message: msg,
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const safeAccounts = Array.isArray(accounts) ? accounts : [];
  const safeAuditLogs = Array.isArray(auditLogs) ? auditLogs : [];

  const filteredAccounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const soonThreshold = Date.now() + 48 * 60 * 60_000;
    return safeAccounts.filter((acc) => {
      if (q) {
        const hay = `${acc.clientName || ''} ${acc.organizationName || ''} ${acc.email || ''} ${acc.contactNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (statusFilter !== 'all' && acc.effectiveStatus !== statusFilter) return false;
      if (expiryFilter === 'never' && acc.expiresAt !== null) return false;
      if (expiryFilter === 'expired' && acc.effectiveStatus !== 'expired') return false;
      if (expiryFilter === 'soon_48h') {
        if (!acc.expiresAt || acc.effectiveStatus !== 'active') return false;
        const ms = Date.parse(acc.expiresAt);
        if (Number.isNaN(ms) || ms <= Date.now() || ms > soonThreshold) return false;
      }
      return true;
    });
  }, [safeAccounts, searchQuery, statusFilter, expiryFilter]);

  const copyText = async (text: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      pushToast({ variant: 'success', title: 'Copied', message: `${label} copied to clipboard.` });
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      pushToast({ variant: 'error', title: 'Copy failed', message: 'Please copy manually.' });
    }
  };

  const resetCreateForm = () => {
    setFormClientName('');
    setFormOrgName('');
    setFormEmail('');
    setFormContact('');
    setFormAutoPassword(true);
    setFormPassword('');
    setFormShowPassword(false);
    setFormValidity('7d');
    setFormCustomExpiry('');
    setFormPanels(['hospital_owner', 'hospital_admin', 'doctor', 'reception']);
    setFormStatus('active');
    setFormNotes('');
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formClientName.trim() || !formEmail.trim()) {
      pushToast({
        variant: 'error',
        title: 'Missing details',
        message: 'Client Name and Email are required.',
      });
      return;
    }
    if (formPanels.length === 0) {
      pushToast({
        variant: 'error',
        title: 'Select at least one panel',
        message: 'Authorize one or more demo panels for this client.',
      });
      return;
    }
    if (!formAutoPassword) {
      const check = validateDemoPasswordStrength(formPassword);
      if (!check.valid) {
        pushToast({ variant: 'error', title: 'Weak password', message: check.error || 'Choose a stronger password.' });
        return;
      }
    }

    setCreateBusy(true);
    try {
      const res = await demoAccessClient.createAccount({
        clientName: formClientName.trim(),
        organizationName: formOrgName.trim() || undefined,
        email: formEmail.trim().toLowerCase(),
        contactNumber: formContact.trim() || undefined,
        autoGeneratePassword: formAutoPassword,
        password: formAutoPassword ? undefined : formPassword,
        validityPreset: formValidity,
        customExpiresAt: formValidity === 'custom' && formCustomExpiry ? new Date(formCustomExpiry).toISOString() : null,
        allowedPanels: formPanels,
        status: formStatus,
        notes: formNotes.trim() || undefined,
      });
      setShowCreate(false);
      resetCreateForm();
      setGeneratedCreds(res);
      pushToast({
        variant: 'success',
        title: 'Demo credentials generated',
        message: `Access created for ${res.account.clientName}. Save the password now — it will not be shown again.`,
      });
      await loadData();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Failed to create demo account',
        message: err instanceof Error ? err.message : 'Unable to save demo account.',
      });
    } finally {
      setCreateBusy(false);
    }
  };

  const openEdit = (acc: DemoAccountSummary, mode: 'details' | 'panels') => {
    setEditTarget(acc);
    setEditMode(mode);
    setEditClientName(acc.clientName);
    setEditOrgName(acc.organizationName);
    setEditContact(acc.contactNumber);
    setEditNotes(acc.notes);
    setEditPanels([...acc.allowedPanels]);
  };

  const handleSaveEdit = async () => {
    if (!editTarget) return;
    if (editMode === 'panels' && editPanels.length === 0) {
      pushToast({ variant: 'error', title: 'Panels required', message: 'Select at least one authorized panel.' });
      return;
    }
    setEditBusy(true);
    try {
      await demoAccessClient.updateAccount(
        editTarget.id,
        editMode === 'panels'
          ? { allowedPanels: editPanels }
          : {
              clientName: editClientName.trim(),
              organizationName: editOrgName.trim(),
              contactNumber: editContact.trim(),
              notes: editNotes.trim(),
            }
      );
      pushToast({
        variant: 'success',
        title: editMode === 'panels' ? 'Authorized panels updated' : 'Demo account updated',
        message: `Changes saved for ${editTarget.email}.`,
      });
      setEditTarget(null);
      await loadData();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Update failed',
        message: err instanceof Error ? err.message : 'Could not update demo account.',
      });
    } finally {
      setEditBusy(false);
    }
  };

  const handleExtend = async () => {
    if (!extendTarget) return;
    setExtendBusy(true);
    try {
      await demoAccessClient.extendValidity(extendTarget.id, {
        validityPreset: extendPreset,
        customExpiresAt: extendPreset === 'custom' && extendCustom ? new Date(extendCustom).toISOString() : null,
      });
      pushToast({
        variant: 'success',
        title: 'Validity updated',
        message: `Demo expiry updated for ${extendTarget.email}.`,
      });
      setExtendTarget(null);
      await loadData();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Failed to extend validity',
        message: err instanceof Error ? err.message : 'Could not update expiration.',
      });
    } finally {
      setExtendBusy(false);
    }
  };

  const handleResetPassword = async () => {
    if (!resetTarget) return;
    if (!resetAuto) {
      const check = validateDemoPasswordStrength(resetPassword);
      if (!check.valid) {
        pushToast({ variant: 'error', title: 'Weak password', message: check.error || 'Choose a stronger password.' });
        return;
      }
    }
    setResetBusy(true);
    try {
      const res = await demoAccessClient.resetPassword(resetTarget.id, {
        autoGeneratePassword: resetAuto,
        password: resetAuto ? undefined : resetPassword,
      });
      setResetTarget(null);
      setResetPassword('');
      setGeneratedCreds(res);
      pushToast({
        variant: 'success',
        title: 'Password reset',
        message: 'Previous demo sessions were immediately invalidated.',
      });
      await loadData();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Reset failed',
        message: err instanceof Error ? err.message : 'Could not reset password.',
      });
    } finally {
      setResetBusy(false);
    }
  };

  const handleStatusAction = async (
    acc: DemoAccountSummary,
    action: 'disable' | 'enable' | 'revoke'
  ) => {
    try {
      if (action === 'disable') await demoAccessClient.disableAccount(acc.id);
      if (action === 'enable') await demoAccessClient.enableAccount(acc.id);
      if (action === 'revoke') await demoAccessClient.revokeAccount(acc.id);
      pushToast({
        variant: 'success',
        title:
          action === 'enable'
            ? 'Demo account enabled'
            : action === 'disable'
              ? 'Demo account disabled'
              : 'Demo access revoked',
        message:
          action === 'enable'
            ? `${acc.email} can sign in again (if not expired).`
            : `All active sessions for ${acc.email} were terminated immediately.`,
      });
      await loadData();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Action failed',
        message: err instanceof Error ? err.message : 'Could not update account status.',
      });
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await demoAccessClient.deleteAccount(deleteTarget.id);
      pushToast({
        variant: 'success',
        title: 'Demo account deleted',
        message: `${deleteTarget.email} and its active sessions were removed.`,
      });
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Delete failed',
        message: err instanceof Error ? err.message : 'Could not delete account.',
      });
    } finally {
      setDeleteBusy(false);
    }
  };

  const openDetails = async (acc: DemoAccountSummary) => {
    setDetailLoading(true);
    setDetailTarget(null);
    try {
      const detail = await demoAccessClient.getAccountDetail(acc.id);
      setDetailTarget(detail);
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Could not load details',
        message: err instanceof Error ? err.message : 'Unable to fetch audit log.',
      });
    } finally {
      setDetailLoading(false);
    }
  };

  const shareText = generatedCreds?.account
    ? formatDemoCredentialsShareText({
        clientName: generatedCreds.account.clientName || '',
        organizationName: generatedCreds.account.organizationName || '',
        loginUrl: generatedCreds.loginUrl || DEMO_PUBLIC_LOGIN_URL,
        email: generatedCreds.account.email || '',
        password: generatedCreds.password || '',
        expiresAt: generatedCreds.account.expiresAt ?? null,
      })
    : '';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#020B2D]">
            Demo Access Management
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Generate, control, and revoke isolated client demo credentials without creating real hospital tenants.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            leftIcon={<Copy className="h-3.5 w-3.5" />}
            onClick={() => void copyText(DEMO_PUBLIC_LOGIN_URL, 'top-url', 'Demo Login URL')}
          >
            Copy Login URL
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadData()}
          >
            Refresh
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => {
              resetCreateForm();
              setShowCreate(true);
            }}
          >
            Generate Demo Credentials
          </Button>
        </div>
      </div>

      {/* Inline API Error Banner */}
      {loadError && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
            <div>
              <p className="font-bold">Unable to load demo access data</p>
              <p className="mt-0.5 text-rose-800">{loadError}</p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadData()}
          >
            Retry
          </Button>
        </div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Demo Accounts</span>
            <Users className="h-4 w-4 text-[#020B2D]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#020B2D]">{stats?.totalAccounts ?? 0}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Active Accounts</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-700">{stats?.activeAccounts ?? 0}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Expired Accounts</span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-amber-700">{stats?.expiredAccounts ?? 0}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Active Demo Sessions</span>
            <Activity className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-sky-700">{stats?.activeSessions ?? 0}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Expiring Soon (48h)</span>
            <CalendarClock className="h-4 w-4 text-rose-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-rose-700">{stats?.expiringSoonAccounts ?? 0}</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 w-fit">
        <button
          type="button"
          onClick={() => setActiveTab('accounts')}
          className={`rounded-md px-3.5 py-1.5 text-xs font-bold cursor-pointer transition-colors ${
            activeTab === 'accounts' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
          }`}
        >
          Demo Accounts ({safeAccounts.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('audit')}
          className={`rounded-md px-3.5 py-1.5 text-xs font-bold cursor-pointer transition-colors ${
            activeTab === 'audit' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
          }`}
        >
          Demo Activity &amp; Audit Log ({safeAuditLogs.length})
        </button>
      </div>

      {activeTab === 'accounts' && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          {/* Search & Filters */}
          <div className="flex flex-col gap-3 border-b border-slate-200 p-4 md:flex-row md:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by client name, organization, email, or phone..."
                className="hms-focus h-9 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | DemoEffectiveStatus)}
                className="hms-focus h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="expired">Expired</option>
                <option value="revoked">Revoked</option>
              </select>
              <select
                value={expiryFilter}
                onChange={(e) =>
                  setExpiryFilter(e.target.value as 'all' | 'soon_48h' | 'never' | 'expired')
                }
                className="hms-focus h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700"
              >
                <option value="all">All Expiry</option>
                <option value="soon_48h">Expiring within 48h</option>
                <option value="expired">Already Expired</option>
                <option value="never">No Expiry</option>
              </select>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-bold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Client / Organization</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Authorized Panels</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3">Expiry</th>
                  <th className="px-4 py-3">Last Login</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                      Loading demo accounts...
                    </td>
                  </tr>
                ) : safeAccounts.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                      No demo credentials generated yet. Click{' '}
                      <strong className="text-[#020B2D]">Generate Demo Credentials</strong> to create one.
                    </td>
                  </tr>
                ) : filteredAccounts.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                      No demo accounts match your current filter.
                    </td>
                  </tr>
                ) : (
                  filteredAccounts.map((acc) => (
                    <tr key={acc.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <p className="font-bold text-[#020B2D]">{acc.clientName}</p>
                        <p className="text-[11px] text-slate-500">
                          {acc.organizationName || 'Individual Prospect'}
                          {acc.activeSessionCount > 0 && (
                            <span className="ml-1.5 inline-flex items-center rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                              {acc.activeSessionCount} live
                            </span>
                          )}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-slate-800">{acc.email}</span>
                          <button
                            type="button"
                            title="Copy email"
                            onClick={() => void copyText(acc.email, `em-${acc.id}`, 'Email')}
                            className="p-1 text-slate-400 hover:text-[#020B2D] cursor-pointer"
                          >
                            {copiedKey === `em-${acc.id}` ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1 max-w-[210px]">
                          {(Array.isArray(acc.allowedPanels) ? acc.allowedPanels : []).slice(0, 3).map((pid) => (
                            <span
                              key={pid}
                              className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700"
                            >
                              {getDemoPanelById(pid)?.shortLabel || pid}
                            </span>
                          ))}
                          {Array.isArray(acc.allowedPanels) && acc.allowedPanels.length > 3 && (
                            <span className="rounded bg-[#020B2D]/5 px-1.5 py-0.5 text-[10px] font-bold text-[#020B2D]">
                              +{acc.allowedPanels.length - 3} more
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                        {formatDateTime(acc.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                        {acc.expiresAt ? formatDateTime(acc.expiresAt) : 'No Expiry'}
                      </td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                        {formatDateTime(acc.lastLoginAt)}
                      </td>
                      <td className="px-4 py-3">
                        <StatusChip
                          label={statusLabel(acc.effectiveStatus)}
                          tone={statusBadgeTone(acc.effectiveStatus)}
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1 flex-wrap">
                          <button
                            type="button"
                            title="View details & logs"
                            onClick={() => void openDetails(acc)}
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#020B2D] cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Edit account"
                            onClick={() => openEdit(acc, 'details')}
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#020B2D] cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Edit authorized panels"
                            onClick={() => openEdit(acc, 'panels')}
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#020B2D] cursor-pointer"
                          >
                            <Layers className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Extend validity"
                            onClick={() => {
                              setExtendTarget(acc);
                              setExtendPreset('7d');
                              setExtendCustom('');
                            }}
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#020B2D] cursor-pointer"
                          >
                            <CalendarClock className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Reset password"
                            onClick={() => {
                              setResetTarget(acc);
                              setResetAuto(true);
                              setResetPassword('');
                            }}
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#020B2D] cursor-pointer"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                          </button>
                          {acc.status === 'active' ? (
                            <button
                              type="button"
                              title="Disable account"
                              onClick={() => void handleStatusAction(acc, 'disable')}
                              className="rounded px-2 py-1 text-[10px] font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 cursor-pointer"
                            >
                              Disable
                            </button>
                          ) : (
                            <button
                              type="button"
                              title="Enable account"
                              onClick={() => void handleStatusAction(acc, 'enable')}
                              className="rounded px-2 py-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 cursor-pointer"
                            >
                              Enable
                            </button>
                          )}
                          {acc.status !== 'revoked' && (
                            <button
                              type="button"
                              title="Revoke access"
                              onClick={() => void handleStatusAction(acc, 'revoke')}
                              className="rounded p-1.5 text-rose-600 hover:bg-rose-50 cursor-pointer"
                            >
                              <Ban className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            title="Delete account"
                            onClick={() => setDeleteTarget(acc)}
                            className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'audit' && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-left font-bold text-slate-600">
              <tr>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">Client Email</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Panel</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {safeAuditLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    No demo activity recorded yet.
                  </td>
                </tr>
              ) : (
                safeAuditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">
                      {formatDateTime(log.timestamp)}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-[#020B2D]">{log.clientEmail}</td>
                    <td className="px-4 py-2.5">
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                        {(log.action || '').replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {log.panel ? getDemoPanelById(log.panel)?.shortLabel || log.panel : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{log.actorName}</td>
                    <td className="px-4 py-2.5 text-slate-600">{log.details}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Generate Demo Credentials Modal */}
      <Modal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        title="Generate Demo Credentials"
        subtitle="Issue time-limited, isolated demo credentials for a prospective customer. No real hospital tenant is created."
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Client Name *"
              value={formClientName}
              onChange={(e) => setFormClientName(e.target.value)}
              placeholder="e.g. Dr. Rajesh Patel"
              required
            />
            <Input
              label="Hospital / Organization Name"
              value={formOrgName}
              onChange={(e) => setFormOrgName(e.target.value)}
              placeholder="e.g. Sunrise Care Hospital"
            />
            <Input
              label="Demo Login Email *"
              type="email"
              value={formEmail}
              onChange={(e) => setFormEmail(e.target.value)}
              placeholder="demo.client@organization.com"
              required
            />
            <Input
              label="Contact Number (optional)"
              value={formContact}
              onChange={(e) => setFormContact(e.target.value)}
              placeholder="+91 98XXXXXXXX"
            />
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#020B2D]">Password Generation</span>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formAutoPassword}
                  onChange={(e) => setFormAutoPassword(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#020B2D]"
                />
                <span>Auto-generate strong password</span>
              </label>
            </div>
            {!formAutoPassword && (
              <div className="flex items-end gap-2">
                <div className="flex-1 relative">
                  <Input
                    label="Custom Password (8+ chars, upper, lower, number, symbol)"
                    type={formShowPassword ? 'text' : 'password'}
                    value={formPassword}
                    onChange={(e) => setFormPassword(e.target.value)}
                    placeholder="Enter strong password"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setFormShowPassword((v) => !v)}
                    className="absolute right-2.5 bottom-2.5 text-slate-400 hover:text-[#020B2D] cursor-pointer"
                  >
                    {formShowPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setFormPassword(generateStrongDemoPasswordBrowser(14));
                    setFormShowPassword(true);
                  }}
                >
                  Suggest
                </Button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label="Demo Validity Period"
              value={formValidity}
              onChange={(e) => setFormValidity(e.target.value as DemoValidityPreset)}
              options={VALIDITY_OPTIONS}
            />
            <Select
              label="Initial Account Status"
              value={formStatus}
              onChange={(e) => setFormStatus(e.target.value as DemoAccountStatus)}
              options={[
                { value: 'active', label: 'Active' },
                { value: 'inactive', label: 'Inactive (activate later)' },
              ]}
            />
          </div>

          {formValidity === 'custom' && (
            <Input
              label="Custom Expiration Date & Time"
              type="datetime-local"
              value={formCustomExpiry}
              onChange={(e) => setFormCustomExpiry(e.target.value)}
              required
            />
          )}

          <PanelPicker selected={formPanels} onChange={setFormPanels} />

          <Textarea
            label="Internal Notes (optional)"
            value={formNotes}
            onChange={(e) => setFormNotes(e.target.value)}
            placeholder="Sales lead source, demo focus modules, follow-up date..."
            rows={2}
          />

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
            <Button type="button" variant="outline" onClick={() => setShowCreate(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" isLoading={createBusy}>
              Generate Demo Credentials
            </Button>
          </div>
        </form>
      </Modal>

      {/* One-Time Generated Credentials Summary Modal */}
      <Modal
        open={Boolean(generatedCreds)}
        onClose={() => setGeneratedCreds(null)}
        title="Demo Credentials Ready to Share"
        subtitle="Save or copy this password now. For security, plaintext passwords are never stored or displayed again."
        maxWidthClass="max-w-xl"
      >
        {generatedCreds && (
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-emerald-900">
                <ShieldCheck className="h-4 w-4" />
                <span>{generatedCreds.account.clientName}</span>
                {generatedCreds.account.organizationName && (
                  <span className="font-normal text-emerald-800">
                    ({generatedCreds.account.organizationName})
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 gap-2 pt-1">
                <div className="flex items-center justify-between rounded-lg bg-white px-3 py-2 border border-emerald-200">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase text-slate-400">Demo Login URL</p>
                    <p className="font-semibold text-[#020B2D] truncate">{generatedCreds.loginUrl}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void copyText(generatedCreds.loginUrl, 'mod-url', 'Login URL')}
                  >
                    {copiedKey === 'mod-url' ? 'Copied' : 'Copy URL'}
                  </Button>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-white px-3 py-2 border border-emerald-200">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase text-slate-400">Email</p>
                    <p className="font-semibold text-[#020B2D] truncate">{generatedCreds.account.email}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void copyText(generatedCreds.account.email, 'mod-em', 'Email')}
                  >
                    {copiedKey === 'mod-em' ? 'Copied' : 'Copy Email'}
                  </Button>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-white px-3 py-2 border border-emerald-200">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase text-slate-400">
                      One-Time Password
                    </p>
                    <p className="font-mono font-bold text-[#020B2D]">{generatedCreds.password}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void copyText(generatedCreds.password, 'mod-pw', 'Password')}
                  >
                    {copiedKey === 'mod-pw' ? 'Copied' : 'Copy Password'}
                  </Button>
                </div>
              </div>
              <p className="text-[11px] text-emerald-900 pt-1">
                <strong>Valid Until:</strong>{' '}
                {generatedCreds.account.expiresAt
                  ? formatDateTime(generatedCreds.account.expiresAt) + ' IST'
                  : 'No Expiry (Active until revoked)'}
              </p>
            </div>

            <div>
              <p className="text-[11px] font-semibold text-slate-600 mb-1">
                Ready-to-Share Message Preview
              </p>
              <pre className="whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-700 font-sans">
                {shareText}
              </pre>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setGeneratedCreds(null)}
              >
                Done
              </Button>
              <Button
                type="button"
                variant="primary"
                leftIcon={<Copy className="h-3.5 w-3.5" />}
                onClick={() => void copyText(shareText, 'mod-all', 'Complete credentials')}
              >
                {copiedKey === 'mod-all' ? 'Copied!' : 'Copy Complete Credentials'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Edit Account / Authorized Panels Modal */}
      <Modal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={editMode === 'panels' ? 'Edit Authorized Demo Panels' : 'Edit Demo Account'}
        subtitle={editTarget?.email}
        maxWidthClass={editMode === 'panels' ? 'max-w-3xl' : 'max-w-lg'}
      >
        {editTarget && (
          <div className="space-y-4">
            {editMode === 'details' ? (
              <div className="space-y-3">
                <Input
                  label="Client Name"
                  value={editClientName}
                  onChange={(e) => setEditClientName(e.target.value)}
                />
                <Input
                  label="Hospital / Organization"
                  value={editOrgName}
                  onChange={(e) => setEditOrgName(e.target.value)}
                />
                <Input
                  label="Contact Number"
                  value={editContact}
                  onChange={(e) => setEditContact(e.target.value)}
                />
                <Textarea
                  label="Notes"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  rows={3}
                />
              </div>
            ) : (
              <PanelPicker selected={editPanels} onChange={setEditPanels} />
            )}
            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <Button type="button" variant="outline" onClick={() => setEditTarget(null)}>
                Cancel
              </Button>
              <Button type="button" variant="primary" isLoading={editBusy} onClick={() => void handleSaveEdit()}>
                Save Changes
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Extend Validity Modal */}
      <Modal
        open={Boolean(extendTarget)}
        onClose={() => setExtendTarget(null)}
        title="Extend Demo Validity"
        subtitle={extendTarget ? `Update expiration for ${extendTarget.email}` : undefined}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <Select
            label="New Validity From Today"
            value={extendPreset}
            onChange={(e) => setExtendPreset(e.target.value as DemoValidityPreset)}
            options={VALIDITY_OPTIONS}
          />
          {extendPreset === 'custom' && (
            <Input
              label="Custom Expiration Date & Time"
              type="datetime-local"
              value={extendCustom}
              onChange={(e) => setExtendCustom(e.target.value)}
              required
            />
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setExtendTarget(null)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" isLoading={extendBusy} onClick={() => void handleExtend()}>
              Update Expiry
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        open={Boolean(resetTarget)}
        onClose={() => setResetTarget(null)}
        title="Reset Demo Password"
        subtitle="Resetting the password immediately logs out all active sessions for this account."
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={resetAuto}
              onChange={(e) => setResetAuto(e.target.checked)}
              className="h-3.5 w-3.5 accent-[#020B2D]"
            />
            <span>Auto-generate strong replacement password</span>
          </label>
          {!resetAuto && (
            <div className="relative">
              <Input
                label="New Strong Password"
                type={resetShowPwd ? 'text' : 'password'}
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                placeholder="8+ chars, upper, lower, number, symbol"
              />
              <button
                type="button"
                onClick={() => setResetShowPwd((v) => !v)}
                className="absolute right-2.5 bottom-2.5 text-slate-400 hover:text-[#020B2D] cursor-pointer"
              >
                {resetShowPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setResetTarget(null)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" isLoading={resetBusy} onClick={() => void handleResetPassword()}>
              Reset Password
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Confirm Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Demo Account"
        subtitle="This permanently removes the demo account and terminates all active sessions."
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4 text-xs text-slate-600">
          <p>
            Are you sure you want to delete{' '}
            <strong className="text-[#020B2D]">{deleteTarget?.clientName}</strong> (
            {deleteTarget?.email})?
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" isLoading={deleteBusy} onClick={() => void handleDelete()}>
              Delete Permanently
            </Button>
          </div>
        </div>
      </Modal>

      {/* Account Detail & Audit Drawer */}
      <Drawer
        open={Boolean(detailTarget) || detailLoading}
        onClose={() => {
          setDetailTarget(null);
          setDetailLoading(false);
        }}
        title={detailTarget ? detailTarget.account.clientName : 'Demo Account Details'}
      >
        {detailLoading ? (
          <p className="text-xs text-slate-500">Loading details...</p>
        ) : detailTarget ? (
          <div className="space-y-5 text-xs">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#020B2D]">{detailTarget.account.email}</span>
                <StatusChip
                  label={statusLabel(detailTarget.account.effectiveStatus)}
                  tone={statusBadgeTone(detailTarget.account.effectiveStatus)}
                />
              </div>
              <p className="text-slate-600">
                <strong>Organization:</strong> {detailTarget.account.organizationName || '—'}
              </p>
              <p className="text-slate-600">
                <strong>Contact:</strong> {detailTarget.account.contactNumber || '—'}
              </p>
              <p className="text-slate-600">
                <strong>Expires:</strong>{' '}
                {detailTarget.account.expiresAt
                  ? formatDateTime(detailTarget.account.expiresAt)
                  : 'No Expiry'}
              </p>
              <p className="text-slate-600">
                <strong>Notes:</strong> {detailTarget.account.notes || '—'}
              </p>
            </div>

            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                Authorized Panels ({(detailTarget.account.allowedPanels || []).length})
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {(Array.isArray(detailTarget.account.allowedPanels)
                  ? detailTarget.account.allowedPanels
                  : []
                ).map((pid) => (
                  <span
                    key={pid}
                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-[#020B2D]"
                  >
                    {getDemoPanelById(pid)?.label || pid}
                  </span>
                ))}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                Active Sessions ({(detailTarget.activeSessions || []).length})
              </h3>
              {!Array.isArray(detailTarget.activeSessions) || detailTarget.activeSessions.length === 0 ? (
                <p className="text-slate-500">No active sessions right now.</p>
              ) : (
                <div className="space-y-2">
                  {detailTarget.activeSessions.map((s) => (
                    <div key={s.id} className="rounded-lg border border-slate-200 p-2.5">
                      <p className="font-semibold text-[#020B2D]">
                        Panel: {getDemoPanelById(s.activePanelId)?.label || s.activePanelId}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Last active: {formatDateTime(s.lastSeenAt)} · Expires: {formatDateTime(s.expiresAt)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                Recent Audit Logs
              </h3>
              <div className="space-y-1.5 max-h-72 overflow-y-auto">
                {!Array.isArray(detailTarget.auditLogs) || detailTarget.auditLogs.length === 0 ? (
                  <p className="text-slate-500">No activity logs yet.</p>
                ) : (
                  detailTarget.auditLogs.map((log) => (
                    <div key={log.id} className="rounded border border-slate-100 bg-slate-50 px-2.5 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold uppercase text-[10px] text-[#020B2D]">
                          {(log.action || '').replace(/_/g, ' ')}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {formatDateTime(log.timestamp)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 mt-0.5">{log.details}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
