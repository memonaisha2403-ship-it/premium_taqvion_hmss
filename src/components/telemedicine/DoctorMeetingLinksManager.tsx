import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Link2,
  Pencil,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Video,
} from 'lucide-react';
import { doctorMeetingLinksClient } from '../../api/doctorMeetingLinksClient';
import { useToastStore } from '../../store/useToastStore';
import type { DoctorVideoMeetingConfigPublic } from '../../types/telemedicine';
import { validateGoogleMeetUrl } from '../../utils/googleMeetValidation';
import { Button, EmptyState, Input, Modal, Select, StatusChip } from '../ui';

interface DoctorMeetingLinksManagerProps {
  hospitalId: string;
  hospitalName?: string;
  branchId?: string;
  contextLabel?: string;
  onUpdated?: () => void;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusChipProps(configStatus: DoctorVideoMeetingConfigPublic['configStatus']): {
  tone: 'green' | 'amber' | 'neutral';
  label: string;
} {
  if (configStatus === 'configured') return { tone: 'green', label: 'Configured' };
  if (configStatus === 'disabled') return { tone: 'amber', label: 'Disabled' };
  return { tone: 'neutral', label: 'Not Configured' };
}

function hostStatusChipProps(status?: DoctorVideoMeetingConfigPublic['hostPermissionStatus']): {
  tone: 'green' | 'amber' | 'red' | 'blue' | 'neutral';
  label: string;
} {
  if (status === 'verified') return { tone: 'green', label: 'Host Permission Verified' };
  if (status === 'organizer_info_available') return { tone: 'blue', label: 'Organizer Info Available' };
  if (status === 'requires_attention') return { tone: 'red', label: 'Requires Attention' };
  if (status === 'not_verified') return { tone: 'amber', label: 'Host Not Verified' };
  return { tone: 'neutral', label: 'Not Configured' };
}

export function DoctorMeetingLinksManager({
  hospitalId,
  hospitalName,
  branchId,
  contextLabel,
  onUpdated,
}: DoctorMeetingLinksManagerProps) {
  const pushToast = useToastStore((s) => s.push);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [doctors, setDoctors] = useState<DoctorVideoMeetingConfigPublic[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [canManageLinks, setCanManageLinks] = useState(false);
  const [summary, setSummary] = useState({
    totalDoctors: 0,
    configuredCount: 0,
    disabledCount: 0,
    notConfiguredCount: 0,
  });

  // Filters
  const [search, setSearch] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState(branchId || '');
  const [statusFilter, setStatusFilter] = useState<'all' | 'configured' | 'not_configured' | 'disabled'>('all');

  // Add/Edit Modal state
  const [editingDoctor, setEditingDoctor] = useState<DoctorVideoMeetingConfigPublic | null>(null);
  const [editUrl, setEditUrl] = useState('');
  const [editDoctorEmail, setEditDoctorEmail] = useState('');
  const [editOrganizerEmail, setEditOrganizerEmail] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [editSaving, setEditSaving] = useState(false);
  const [editLoadingUrl, setEditLoadingUrl] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Remove confirmation modal state
  const [removingDoctor, setRemovingDoctor] = useState<DoctorVideoMeetingConfigPublic | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);

  // Test link preview modal (uses explicit user-clicked anchor with rel="noopener noreferrer")
  const [testingDoctor, setTestingDoctor] = useState<DoctorVideoMeetingConfigPublic | null>(null);
  const [testUrl, setTestUrl] = useState<string | null>(null);
  const [testLoading, setTestLoading] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);

  const [togglingId, setTogglingId] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    if (!hospitalId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await doctorMeetingLinksClient.list({
        hospitalId,
        branchId: branchFilter || undefined,
        department: departmentFilter || undefined,
        search: search.trim() || undefined,
        status: statusFilter,
      });
      setDoctors(res.doctors || []);
      setDepartments(res.departments || []);
      setBranches(res.branches || []);
      setCanManageLinks(Boolean(res.canManageLinks));
      setSummary(
        res.summary || {
          totalDoctors: res.doctors.length,
          configuredCount: res.doctors.filter((d) => d.configStatus === 'configured').length,
          disabledCount: res.doctors.filter((d) => d.configStatus === 'disabled').length,
          notConfiguredCount: res.doctors.filter((d) => d.configStatus === 'not_configured').length,
        }
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load doctor Google Meet links.');
    } finally {
      setLoading(false);
    }
  }, [hospitalId, branchFilter, departmentFilter, search, statusFilter]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadList();
    }, search ? 200 : 0);
    return () => window.clearTimeout(t);
  }, [loadList, search]);

  const liveValidation = useMemo(() => {
    if (!editUrl.trim()) return null;
    return validateGoogleMeetUrl(editUrl);
  }, [editUrl]);

  const openEditModal = async (doc: DoctorVideoMeetingConfigPublic) => {
    setEditingDoctor(doc);
    setEditUrl('');
    setEditDoctorEmail(doc.doctorGoogleEmail || '');
    setEditOrganizerEmail(doc.meetingOrganizerEmail || '');
    setEditActive(doc.configStatus === 'disabled' ? false : true);
    setEditError(null);
    if (Boolean(doc.maskedUrl) && doc.canReveal) {
      setEditLoadingUrl(true);
      try {
        const revealed = await doctorMeetingLinksClient.revealUrl({
          hospitalId,
          branchId: doc.branchId || undefined,
          doctorId: doc.doctorId,
        });
        setEditUrl(revealed.meetingUrl || '');
        setEditActive(revealed.isActive);
      } catch (err) {
        setEditError(err instanceof Error ? err.message : 'Could not load existing URL. Enter a new Google Meet URL to replace it.');
      } finally {
        setEditLoadingUrl(false);
      }
    }
  };

  const liveHostWarning = useMemo(() => {
    const docE = editDoctorEmail.trim().toLowerCase();
    const orgE = editOrganizerEmail.trim().toLowerCase();
    if (!docE || !orgE || docE === orgE) return null;
    if (/@(gmail\.com|googlemail\.com)$/i.test(orgE)) {
      return `Google Meet blocker: Personal Gmail (${orgE}) cannot add co-hosts. Only ${orgE} will receive "Ask to Join" requests — not ${docE}. Use a Meet link created inside ${docE} instead, or use a supported Google Workspace account with co-host permissions.`;
    }
    return `Note: Organizer (${orgE}) differs from doctor (${docE}). Co-host admission only works on supported Google Workspace editions after adding ${docE} as co-host in Google Meet.`;
  }, [editDoctorEmail, editOrganizerEmail]);

  const handleSaveEdit = async () => {
    if (!editingDoctor) return;
    setEditError(null);
    const check = validateGoogleMeetUrl(editUrl);
    if (!check.valid || !check.normalizedUrl) {
      setEditError(check.reason || 'Enter a valid Google Meet link (e.g., https://meet.google.com/abc-defg-hij).');
      return;
    }
    setEditSaving(true);
    try {
      await doctorMeetingLinksClient.upsert({
        hospitalId,
        branchId: editingDoctor.branchId || undefined,
        doctorId: editingDoctor.doctorId,
        meetingUrl: check.normalizedUrl,
        isActive: editActive,
        doctorGoogleEmail: editDoctorEmail.trim(),
        meetingOrganizerEmail: editOrganizerEmail.trim(),
      });
      pushToast({
        variant: 'success',
        title: 'Doctor Google Meet link saved',
        message: `${editingDoctor.doctorName} is now ${editActive ? 'configured' : 'saved as disabled'}.`,
      });
      setEditingDoctor(null);
      setEditUrl('');
      setEditDoctorEmail('');
      setEditOrganizerEmail('');
      await loadList();
      onUpdated?.();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to save Google Meet link.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleToggleActive = async (doc: DoctorVideoMeetingConfigPublic) => {
    if (!doc.id) return;
    setTogglingId(doc.id);
    try {
      await doctorMeetingLinksClient.toggle({
        hospitalId,
        configId: doc.id,
        isActive: !doc.isActive,
      });
      pushToast({
        variant: 'success',
        title: doc.isActive ? 'Meeting link disabled' : 'Meeting link enabled',
        message: `${doc.doctorName}'s Google Meet link is now ${doc.isActive ? 'disabled' : 'active'}.`,
      });
      await loadList();
      onUpdated?.();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Update failed',
        message: err instanceof Error ? err.message : 'Could not update meeting link status.',
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmRemove = async () => {
    if (!removingDoctor?.id) return;
    setRemovingBusy(true);
    try {
      await doctorMeetingLinksClient.remove({
        hospitalId,
        configId: removingDoctor.id,
      });
      pushToast({
        variant: 'info',
        title: 'Meeting link removed',
        message: `Removed Google Meet configuration for ${removingDoctor.doctorName}.`,
      });
      setRemovingDoctor(null);
      await loadList();
      onUpdated?.();
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Removal failed',
        message: err instanceof Error ? err.message : 'Could not remove meeting link.',
      });
    } finally {
      setRemovingBusy(false);
    }
  };

  const handleOpenTest = async (doc: DoctorVideoMeetingConfigPublic) => {
    setTestingDoctor(doc);
    setTestUrl(null);
    setTestError(null);
    setTestLoading(true);
    try {
      const revealed = await doctorMeetingLinksClient.revealUrl({
        hospitalId,
        branchId: doc.branchId || undefined,
        doctorId: doc.doctorId,
      });
      const check = validateGoogleMeetUrl(revealed.meetingUrl);
      if (!check.valid || !check.normalizedUrl) {
        setTestError(check.reason || 'Stored Google Meet URL failed validation.');
      } else {
        setTestUrl(check.normalizedUrl);
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Unable to reveal Google Meet link for testing.');
    } finally {
      setTestLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Summary */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Video className="h-4 w-4 text-[#020B2D]" />
              <h2 className="text-sm font-bold text-[#020B2D]">
                {contextLabel || 'Doctor-Wise Google Meet Links'}
              </h2>
              <StatusChip tone="blue" label="Zero-API Manual Mode" />
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Assign a dedicated Google Meet link to each active doctor{hospitalName ? ` in ${hospitalName}` : ''} so 15, 30, or 50+ doctors can hold online consultations simultaneously. No Google Meet API, OAuth Client ID, or Calendar API is required.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={loadList}
            isLoading={loading}
          >
            Refresh
          </Button>
        </div>

        {/* KPI Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-600">Active Doctors</div>
            <div className="text-lg font-bold text-[#020B2D] tabular-nums">{summary.totalDoctors}</div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2.5">
            <div className="text-[11px] font-medium text-emerald-800">Configured</div>
            <div className="text-lg font-bold text-emerald-900 tabular-nums">{summary.configuredCount}</div>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5">
            <div className="text-[11px] font-medium text-amber-800">Disabled</div>
            <div className="text-lg font-bold text-amber-900 tabular-nums">{summary.disabledCount}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-600">Not Configured</div>
            <div className="text-lg font-bold text-slate-800 tabular-nums">{summary.notConfiguredCount}</div>
          </div>
        </div>

        {/* Security & Host Controls Notice */}
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-[11px] text-amber-950 flex items-start gap-2">
          <ShieldCheck className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <strong>Google Meet Native Host Admission:</strong> The exact same Google Meet link is sent to the Doctor Panel, WhatsApp, Reception, and Patient Portal — no HMS waiting room is used. For a doctor to receive Google Meet&apos;s native <strong>&quot;Ask to Join&quot;</strong> request and click <strong>Admit</strong>, that doctor must either (1) create and own the Meet link in their own Google account, or (2) be added as a co-host under a supported Google Workspace edition. Personal <code className="font-mono">@gmail.com</code> accounts do not support co-hosts.
          </div>
        </div>

        {!canManageLinks && !loading && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-950">
            <strong>Read-only view:</strong> Only Hospital Owners, Hospital Admins, or staff granted the <code className="font-mono">telemedicine.approve</code> permission can add, edit, disable, or remove doctor meeting links.
          </div>
        )}

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search doctor name or ID..."
              aria-label="Search doctor by name or ID"
              className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-[#020B2D] focus:border-[#020B2D] focus:outline-none"
            />
          </div>
          <Select
            aria-label="Filter by department"
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            options={[
              { value: '', label: 'All Departments' },
              ...departments.map((dept) => ({ value: dept, label: dept })),
            ]}
          />
          <Select
            aria-label="Filter by configuration status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            options={[
              { value: 'all', label: 'All Statuses' },
              { value: 'configured', label: 'Configured' },
              { value: 'not_configured', label: 'Not Configured' },
              { value: 'disabled', label: 'Disabled' },
            ]}
          />
          {branches.length > 1 ? (
            <Select
              aria-label="Filter by branch"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              options={[
                { value: '', label: 'All Allowed Branches' },
                ...branches.map((b) => ({ value: b.id, label: b.name })),
              ]}
            />
          ) : (
            <div className="hidden lg:flex items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs text-slate-600">
              {branches[0] ? `Branch: ${branches[0].name}` : 'All hospital branches'}
            </div>
          )}
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Desktop Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading active doctors and meeting configurations...</div>
        ) : doctors.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No matching doctors found"
              description="Try adjusting your search or department/status filter, or ensure active doctors are registered for this hospital and branch."
            />
          </div>
        ) : (
          <>
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Doctor Name</th>
                    <th className="px-3 py-3 font-semibold">Doctor ID</th>
                    <th className="px-3 py-3 font-semibold">Department</th>
                    <th className="px-3 py-3 font-semibold">Branch</th>
                    <th className="px-3 py-3 font-semibold">Google Meet Link</th>
                    <th className="px-3 py-3 font-semibold">Host / Organizer</th>
                    <th className="px-3 py-3 font-semibold">Status</th>
                    <th className="px-3 py-3 font-semibold">Last Updated</th>
                    <th className="px-3 py-3 font-semibold">Updated By</th>
                    <th className="px-4 py-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {doctors.map((doc) => {
                    const chip = statusChipProps(doc.configStatus);
                    const hasUrl = Boolean(doc.maskedUrl);
                    return (
                      <tr key={`${doc.doctorId}-${doc.branchId}`} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-semibold text-[#020B2D] whitespace-nowrap">
                          {doc.doctorName}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {doc.doctorId}
                        </td>
                        <td className="px-3 py-3 text-slate-700 whitespace-nowrap">
                          {doc.departmentName || 'General'}
                        </td>
                        <td className="px-3 py-3 text-slate-600 whitespace-nowrap">
                          {doc.branchName || 'All Branches'}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                          {doc.maskedUrl ? (
                            <span className="inline-flex items-center gap-1.5">
                              <Link2 className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                              {doc.maskedUrl}
                            </span>
                          ) : (
                            <span className="text-slate-400 italic font-sans">Not set</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-slate-700">
                          {(() => {
                            const hostChip = hostStatusChipProps(doc.hostPermissionStatus);
                            return (
                              <div className="space-y-1">
                                <StatusChip tone={hostChip.tone} label={hostChip.label} />
                                {doc.meetingOrganizerEmail && (
                                  <div className="text-[10px] font-mono text-slate-500">
                                    Org: {doc.meetingOrganizerEmail}
                                  </div>
                                )}
                                {doc.doctorGoogleEmail && (
                                  <div className="text-[10px] font-mono text-slate-500">
                                    Doc: {doc.doctorGoogleEmail}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          <StatusChip tone={chip.tone} label={chip.label} />
                        </td>
                        <td className="px-3 py-3 text-slate-600 whitespace-nowrap tabular-nums">
                          {formatDateTime(doc.updatedAt)}
                        </td>
                        <td className="px-3 py-3 text-slate-600 whitespace-nowrap">
                          {doc.updatedByName || doc.updatedBy || '—'}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {hasUrl && doc.canReveal && (
                              <Button
                                variant="outline"
                                size="sm"
                                leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
                                onClick={() => handleOpenTest(doc)}
                              >
                                Test Doctor Join
                              </Button>
                            )}
                            {doc.canEdit && (
                              <>
                                <Button
                                  variant={hasUrl ? 'outline' : 'primary'}
                                  size="sm"
                                  leftIcon={<Pencil className="h-3.5 w-3.5" />}
                                  onClick={() => openEditModal(doc)}
                                >
                                  {hasUrl ? 'Edit' : 'Add Link'}
                                </Button>
                                {doc.id && (
                                  <>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      isLoading={togglingId === doc.id}
                                      leftIcon={<Power className="h-3.5 w-3.5" />}
                                      onClick={() => handleToggleActive(doc)}
                                      title={doc.isActive ? 'Disable link' : 'Enable link'}
                                    >
                                      {doc.isActive ? 'Disable' : 'Enable'}
                                    </Button>
                                    {doc.canRemove && (
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setRemovingDoctor(doc)}
                                        aria-label={`Remove Google Meet link for ${doc.doctorName}`}
                                        className="text-red-700 hover:bg-red-50 border-red-200"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </Button>
                                    )}
                                  </>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="lg:hidden divide-y divide-slate-200">
              {doctors.map((doc) => {
                const chip = statusChipProps(doc.configStatus);
                const hasUrl = Boolean(doc.maskedUrl);
                return (
                  <div key={`m-${doc.doctorId}-${doc.branchId}`} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-[#020B2D]">{doc.doctorName}</div>
                        <div className="text-[11px] text-slate-600">
                          {doc.departmentName || 'General'} • {doc.branchName || 'All Branches'}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500 mt-0.5">ID: {doc.doctorId}</div>
                      </div>
                      <StatusChip tone={chip.tone} label={chip.label} />
                    </div>
                    <div className="grid grid-cols-1 gap-1 rounded-lg bg-slate-50 px-3 py-2 text-[11px]">
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">Provider</span>
                        <span className="font-medium text-slate-800">Google Meet</span>
                      </div>
                      <div className="flex justify-between items-center gap-2">
                        <span className="text-slate-500">Host Status</span>
                        <StatusChip
                          tone={hostStatusChipProps(doc.hostPermissionStatus).tone}
                          label={hostStatusChipProps(doc.hostPermissionStatus).label}
                        />
                      </div>
                      {doc.meetingOrganizerEmail && (
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-500">Organizer</span>
                          <span className="font-mono text-slate-800 truncate">{doc.meetingOrganizerEmail}</span>
                        </div>
                      )}
                      {doc.doctorGoogleEmail && (
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-500">Doctor Email</span>
                          <span className="font-mono text-slate-800 truncate">{doc.doctorGoogleEmail}</span>
                        </div>
                      )}
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">Link (masked)</span>
                        <span className="font-mono text-slate-800 truncate">{doc.maskedUrl || 'Not set'}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">Updated</span>
                        <span className="text-slate-700">
                          {formatDateTime(doc.updatedAt)} {doc.updatedByName ? `(${doc.updatedByName})` : ''}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {hasUrl && doc.canReveal && (
                        <Button
                          variant="outline"
                          size="sm"
                          leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
                          onClick={() => handleOpenTest(doc)}
                        >
                          Test Doctor Join
                        </Button>
                      )}
                      {doc.canEdit && (
                        <>
                          <Button
                            variant={hasUrl ? 'outline' : 'primary'}
                            size="sm"
                            leftIcon={<Pencil className="h-3.5 w-3.5" />}
                            onClick={() => openEditModal(doc)}
                          >
                            {hasUrl ? 'Edit' : 'Add Link'}
                          </Button>
                          {doc.id && (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                isLoading={togglingId === doc.id}
                                leftIcon={<Power className="h-3.5 w-3.5" />}
                                onClick={() => handleToggleActive(doc)}
                              >
                                {doc.isActive ? 'Disable' : 'Enable'}
                              </Button>
                              {doc.canRemove && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                                  onClick={() => setRemovingDoctor(doc)}
                                  className="text-red-700 hover:bg-red-50 border-red-200"
                                >
                                  Remove
                                </Button>
                              )}
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Add / Edit Modal */}
      <Modal
        open={Boolean(editingDoctor)}
        onClose={() => !editSaving && setEditingDoctor(null)}
        title={editingDoctor?.maskedUrl ? 'Edit Doctor Google Meet Link' : 'Add Doctor Google Meet Link'}
        subtitle={
          editingDoctor
            ? `${editingDoctor.doctorName} • ${editingDoctor.departmentName || 'General'} • ${editingDoctor.branchName || 'All Branches'}`
            : undefined
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setEditingDoctor(null)} disabled={editSaving}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              isLoading={editSaving}
              disabled={editLoadingUrl || !editUrl.trim() || (liveValidation !== null && !liveValidation.valid)}
              onClick={handleSaveEdit}
            >
              Save Google Meet Link
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700">
            For the doctor to receive Google Meet&apos;s native <strong>&quot;Ask to Join&quot;</strong> request and click <strong>Admit</strong>, create the link inside the <strong>doctor&apos;s own Google account</strong> (<em>meet.google.com → New meeting → Create a meeting for later</em>). Never enter or store Google passwords here.
          </div>

          <Input
            label="Google Meet URL"
            value={editUrl}
            onChange={(e) => {
              setEditUrl(e.target.value);
              setEditError(null);
            }}
            placeholder="https://meet.google.com/abc-defg-hij"
            disabled={editLoadingUrl || editSaving}
            error={liveValidation && !liveValidation.valid ? liveValidation.reason : undefined}
          />
          {editLoadingUrl && <p className="text-[11px] text-slate-500">Loading current encrypted link securely...</p>}
          {liveValidation?.valid && (
            <p className="text-[11px] text-emerald-700 inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Valid Google Meet room format. It will be encrypted at rest on the server.
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Doctor Google Email (optional)"
              type="email"
              value={editDoctorEmail}
              onChange={(e) => {
                setEditDoctorEmail(e.target.value);
                setEditError(null);
              }}
              placeholder="doctor@example.com"
              disabled={editSaving}
            />
            <Input
              label="Meeting Organizer Email (optional)"
              type="email"
              value={editOrganizerEmail}
              onChange={(e) => {
                setEditOrganizerEmail(e.target.value);
                setEditError(null);
              }}
              placeholder="organizer@gmail.com"
              disabled={editSaving}
            />
          </div>

          {liveHostWarning && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
              <span>{liveHostWarning}</span>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs font-medium text-[#020B2D] cursor-pointer">
            <input
              type="checkbox"
              checked={editActive}
              onChange={(e) => setEditActive(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            Active for new &amp; scheduled telemedicine consultations
          </label>

          {editError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
              {editError}
            </div>
          )}
        </div>
      </Modal>

      {/* Remove Confirmation Modal */}
      <Modal
        open={Boolean(removingDoctor)}
        onClose={() => !removingBusy && setRemovingDoctor(null)}
        title="Remove Google Meet Link?"
        subtitle={removingDoctor?.doctorName}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setRemovingDoctor(null)} disabled={removingBusy}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              isLoading={removingBusy}
              onClick={handleConfirmRemove}
            >
              Confirm Removal
            </Button>
          </div>
        }
      >
        <p className="text-xs text-slate-700">
          Are you sure you want to remove the configured Google Meet link for{' '}
          <strong>{removingDoctor?.doctorName}</strong>? Existing unstarted appointments will show{' '}
          <strong>Room Pending</strong> until a new link is configured. No other doctor&apos;s link or hospital-wide link will be substituted automatically.
        </p>
      </Modal>

      {/* Test Link Modal */}
      <Modal
        open={Boolean(testingDoctor)}
        onClose={() => {
          setTestingDoctor(null);
          setTestUrl(null);
          setTestError(null);
        }}
        title="Test Doctor Join / Configuration Check"
        subtitle={testingDoctor?.doctorName}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setTestingDoctor(null);
                setTestUrl(null);
                setTestError(null);
              }}
            >
              Close
            </Button>
            {testUrl && (
              <a
                href={testUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0b1b54]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Google Meet in New Tab
              </a>
            )}
          </div>
        }
      >
        <div className="space-y-3 text-xs text-slate-700">
          {testLoading && <p>Decrypting and validating stored Google Meet link...</p>}
          {testError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-900">
              {testError}
            </div>
          )}
          {testUrl && (
            <>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-emerald-950 flex items-start gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
                <div>
                  <strong>Validated HTTPS Google Meet URL:</strong>
                  <div className="font-mono text-[11px] break-all mt-1">{testUrl}</div>
                </div>
              </div>
              {testingDoctor?.hostPermissionMessage && (
                <div
                  className={`rounded-lg border px-3 py-2.5 text-[11px] ${
                    testingDoctor.hostPermissionStatus === 'requires_attention'
                      ? 'border-red-200 bg-red-50 text-red-950'
                      : testingDoctor.hostPermissionStatus === 'organizer_info_available'
                        ? 'border-blue-200 bg-blue-50 text-blue-950'
                        : 'border-amber-200 bg-amber-50 text-amber-950'
                  }`}
                >
                  <strong>Host Admission Check: </strong>
                  {testingDoctor.hostPermissionMessage}
                </div>
              )}
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
