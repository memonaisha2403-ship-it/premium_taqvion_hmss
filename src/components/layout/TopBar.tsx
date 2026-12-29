import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell,
  BookOpen,
  Building,
  Building2,
  ChevronDown,
  Cloud,
  CloudOff,
  Globe,
  KeyRound,
  Layers,
  LogOut,
  Menu,
  RefreshCw,
  ShieldCheck,
  Timer,
} from 'lucide-react';
import { api, getDb } from '../../api';
import {
  getCloudSyncStatus,
  pullServerSnapshot,
  subscribeCloudSync,
  type CloudSyncStatus,
} from '../../api/cloudSync';
import { getDemoPanelById } from '../../data/demoPanels';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { LANGUAGE_LABELS, t } from '../../i18n/translations';
import type { LanguageCode } from '../../types/auth';
import { GlobalPatientSearch } from './GlobalPatientSearch';
import { PWAInstallButton } from './PWAInstallButton';
import { Button, Input, Modal } from '../ui';

interface TopBarProps {
  onOpenMobileMenu: () => void;
  idleFormatted: string;
  idleWarning: boolean;
}

export function TopBar({ onOpenMobileMenu, idleFormatted, idleWarning }: TopBarProps) {
  const navigate = useNavigate();
  const { session, language, setLanguage, switchBranch, switchHospital, switchRole, switchDemoPanelAsync, logout, changePasswordAsync, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>(() => getCloudSyncStatus());

  useEffect(() => subscribeCloudSync(setSyncStatus), []);

  const branches = useMemo(() => {
    if (!session || session.isSuperAdmin) return [];
    return api.admin
      .getBranches(session)
      .filter((b) => session.allowedBranchIds.includes(b.id));
  }, [session]);

  const availableRoles = useMemo(() => {
    if (!session) return [];
    const db = getDb();
    return session.availableRoleIds
      .map((id) => db.roles.find((r) => r.id === id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
  }, [session]);

  const notifications = useMemo(() => {
    if (!session) return [];
    const items: { id: string; title: string; detail: string; to: string }[] = [];
    if (can('break_glass.view')) {
      const pending = api.breakGlass
        .list(session)
        .filter((b) => b.status === 'pending_review');
      if (pending.length > 0) {
        items.push({
          id: 'notif-bg',
          title: `${pending.length} Break-Glass Review Pending`,
          detail: `Latest: ${pending[0].actorName} viewed ${pending[0].patientUhid}`,
          to: '/governance/break-glass',
        });
      }
    }
    if (can('hospitals.view') && !session.isSuperAdmin) {
      const checklist = api.admin.getSetupChecklist(session);
      const incomplete = checklist.filter((c) => !c.completed);
      if (incomplete.length > 0) {
        items.push({
          id: 'notif-setup',
          title: `${incomplete.length} Setup Item(s) Remaining`,
          detail: incomplete[0].title,
          to: '/admin/checklist',
        });
      }
    }
    if (!session.isSuperAdmin) {
      if (can('blood_bank.view')) {
        const bb = api.bloodBank.getWorkspace(session);
        if (bb.expiredBlockingCount > 0) {
          items.push({
            id: 'notif-bb-exp',
            title: `${bb.expiredBlockingCount} Expired Blood Unit(s)`,
            detail: 'Blocked from crossmatch/issue — quarantine discard needed',
            to: '/support/blood-bank',
          });
        }
      }
      if (can('cssd.view')) {
        const recalled = api.cssd.getWorkspace(session).cycles.filter((c) => c.status === 'recalled');
        if (recalled.length > 0) {
          items.push({
            id: 'notif-cssd',
            title: `${recalled.length} Recalled CSSD Batch`,
            detail: recalled[0].batchCode,
            to: '/support/cssd',
          });
        }
      }
      if (can('housekeeping.view')) {
        const hk = api.housekeeping.getWorkspace(session);
        const pendingTurnarounds = hk.tasks.filter(
          (task) => task.taskKind === 'bed_turnaround' && task.status !== 'completed' && task.status !== 'verified'
        );
        if (pendingTurnarounds.length > 0) {
          items.push({
            id: 'notif-hk',
            title: `${pendingTurnarounds.length} Bed Turnaround Pending`,
            detail: `Beds awaiting clean: ${pendingTurnarounds.map((t) => t.bedCode).join(', ')}`,
            to: '/support/housekeeping',
          });
        }
      }
      if (can('biomedical.view')) {
        const overdue = api.biomedical.getWorkspace(session).assets.filter((a) => a.isCalibrationOverdue);
        if (overdue.length > 0) {
          items.push({
            id: 'notif-biomed',
            title: `${overdue.length} Calibration Overdue Asset(s)`,
            detail: overdue[0].name,
            to: '/support/biomedical',
          });
        }
      }
      if (can('infection_control.view')) {
        const outbreaks = api.infectionControl.getWorkspace(session).outbreakAlerts;
        if (outbreaks.length > 0) {
          items.push({
            id: 'notif-hai',
            title: `Outbreak Alert (${outbreaks[0].wardName})`,
            detail: outbreaks[0].message,
            to: '/support/infection-control',
          });
        }
      }
      if (can('grievance.view')) {
        const breached = api.grievance.getWorkspace(session).tickets.filter((g) => g.isSlaBreached);
        if (breached.length > 0) {
          items.push({
            id: 'notif-grv',
            title: `${breached.length} Grievance SLA Breached`,
            detail: `${breached[0].ticketNumber} · ${breached[0].subject}`,
            to: '/support/grievance',
          });
        }
      }
      if (can('hr_payroll.view')) {
        const blockedStaff = api.hrPayroll
          .getWorkspace(session)
          .employees.filter((e) => e.licenceCompliance.status === 'expired_blocked');
        if (blockedStaff.length > 0) {
          items.push({
            id: 'notif-hr',
            title: `${blockedStaff.length} Staff Licence Expired`,
            detail: `${blockedStaff[0].fullName} blocked from roster scheduling`,
            to: '/support/hr-payroll',
          });
        }
      }
    }
    if (session.isSuperAdmin) {
      const trials = api.tenants
        .list(session)
        .filter((ten) => ten.subscriptionStatus === 'trial');
      if (trials.length > 0) {
        items.push({
          id: 'notif-trial',
          title: `${trials.length} Tenant(s) on Trial`,
          detail: trials.map((x) => x.name).join(', '),
          to: '/platform/tenants',
        });
      }
    }
    return items;
  }, [session, can]);

  if (!session) return null;

  return (
    <header className="no-print sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4">
      <div className="flex items-center gap-3 flex-1 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open menu"
          className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-[#020B2D] hover:bg-slate-50 cursor-pointer shrink-0"
        >
          <Menu className="h-4 w-4" />
        </button>

        {!session.isSuperAdmin && (session.availableHospitals?.length ?? 0) > 1 && (
          <div className="hidden xl:flex items-center gap-1.5 shrink-0">
            <Building2 className="h-4 w-4 text-cyan-700" />
            <select
              aria-label="Switch hospital"
              value={`${session.tenantId}::${session.hospitalId}`}
              onChange={(e) => {
                const [tid, hid] = e.target.value.split('::');
                try {
                  switchHospital(tid, hid);
                  pushToast({ variant: 'info', title: 'Switched hospital context' });
                } catch (err) {
                  pushToast({
                    variant: 'error',
                    title: 'Hospital switch blocked',
                    message: err instanceof Error ? err.message : undefined,
                  });
                }
              }}
              className="hms-focus h-9 max-w-[190px] truncate rounded-lg border border-cyan-300 bg-cyan-50/50 px-2.5 text-xs font-semibold text-[#020B2D]"
            >
              {session.availableHospitals!.map((h) => (
                <option key={h.membershipId} value={`${h.tenantId}::${h.hospitalId}`}>
                  {h.hospitalName}
                </option>
              ))}
            </select>
          </div>
        )}

        {!session.isSuperAdmin && branches.length > 0 && (
          <div className="hidden md:flex items-center gap-1.5 shrink-0">
            <Building className="h-4 w-4 text-slate-500" />
            <select
              aria-label={t(language, 'branch')}
              value={session.branchId}
              onChange={(e) => {
                try {
                  switchBranch(e.target.value);
                  pushToast({ variant: 'info', title: 'Branch switched' });
                } catch (err) {
                  pushToast({
                    variant: 'error',
                    title: 'Branch switch blocked',
                    message: err instanceof Error ? err.message : undefined,
                  });
                }
              }}
              className="hms-focus h-9 max-w-[210px] truncate rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-[#020B2D]"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.address.city}
                </option>
              ))}
            </select>
          </div>
        )}

        <GlobalPatientSearch />
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {session.isDemoAccess && (
          <div className="flex items-center gap-1.5">
            <span
              title={
                session.demoExpiresAt
                  ? `Valid until ${new Date(session.demoExpiresAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`
                  : 'No expiry (active until revoked)'
              }
              className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-amber-900 whitespace-nowrap"
            >
              <ShieldCheck className="h-3 w-3 text-amber-700" />
              <span>DEMO ENVIRONMENT</span>
            </span>
            {(session.demoAllowedPanels?.length ?? 0) > 1 && (
              <div className="hidden md:flex items-center gap-1">
                <Layers className="h-3.5 w-3.5 text-slate-500" />
                <select
                  aria-label="Switch Demo Panel"
                  value={session.demoActivePanel || ''}
                  onChange={async (e) => {
                    const pid = e.target.value;
                    if (!pid) return;
                    try {
                      const { defaultRoute } = await switchDemoPanelAsync(pid);
                      navigate(defaultRoute);
                    } catch (err) {
                      pushToast({
                        variant: 'error',
                        title: 'Panel switch denied',
                        message: err instanceof Error ? err.message : undefined,
                      });
                    }
                  }}
                  className="hms-focus h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-[#020B2D]"
                >
                  {(session.demoAllowedPanels ?? []).map((pid) => (
                    <option key={pid} value={pid}>
                      {getDemoPanelById(pid)?.label || pid}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        {/* Cloud Sync Status & Refresh (hidden in isolated demo sandbox) */}
        {!session.isDemoAccess && (
        <button
          type="button"
          onClick={() => {
            void pullServerSnapshot(false).then((ok) => {
              if (ok) {
                pushToast({ variant: 'success', title: 'Synced with cloud server' });
              }
            });
          }}
          title={
            syncStatus.lastError ||
            `Rev #${syncStatus.revision} · Last sync: ${
              syncStatus.lastSyncedAt ? new Date(syncStatus.lastSyncedAt).toLocaleTimeString() : '—'
            } · Auto-backups: ${syncStatus.backupCount} (last: ${
              syncStatus.lastBackupAt ? new Date(syncStatus.lastBackupAt).toLocaleTimeString() : '—'
            })`
          }
          aria-label="Sync with server"
          className={`hms-focus hidden sm:inline-flex items-center gap-1.5 rounded-lg border px-2.5 h-9 text-[11px] font-semibold cursor-pointer ${
            syncStatus.state === 'synced'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : syncStatus.state === 'syncing'
                ? 'border-cyan-200 bg-cyan-50 text-cyan-800'
                : syncStatus.state === 'pending' || syncStatus.state === 'conflict'
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
          }`}
        >
          {syncStatus.state === 'offline' ? (
            <CloudOff className="h-3.5 w-3.5" />
          ) : (
            <Cloud className={`h-3.5 w-3.5 ${syncStatus.state === 'syncing' ? 'animate-pulse' : ''}`} />
          )}
          <span>
            {syncStatus.state === 'synced'
              ? `Synced #${syncStatus.revision}`
              : syncStatus.state === 'syncing'
                ? 'Syncing…'
                : syncStatus.state === 'pending'
                  ? `Pending (${syncStatus.pendingMutations})`
                  : syncStatus.state === 'offline'
                    ? syncStatus.pendingMutations > 0
                      ? `Offline (${syncStatus.pendingMutations})`
                      : 'Offline'
                    : syncStatus.state === 'conflict'
                      ? 'Merging…'
                      : 'Cloud'}
          </span>
        </button>
        )}

        {/* Language Switcher */}
        <div className="hidden sm:flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 h-9">
          <Globe className="h-3.5 w-3.5 text-slate-500" />
          <select
            aria-label="Select language"
            value={language}
            onChange={(e) => setLanguage(e.target.value as LanguageCode)}
            className="bg-transparent text-xs font-medium text-[#020B2D] focus:outline-none cursor-pointer"
          >
            {(Object.keys(LANGUAGE_LABELS) as LanguageCode[]).map((code) => (
              <option key={code} value={code}>
                {LANGUAGE_LABELS[code]}
              </option>
            ))}
          </select>
        </div>

        {/* Notifications Bell */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setNotifOpen((o) => !o);
              setUserOpen(false);
            }}
            aria-label={t(language, 'notifications')}
            aria-expanded={notifOpen}
            aria-haspopup="true"
            className="hms-focus relative inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-[#020B2D] hover:bg-slate-50 cursor-pointer"
          >
            <Bell className="h-4 w-4" />
            {notifications.length > 0 && (
              <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#020B2D] px-1 text-[10px] font-bold text-[#12D9FF]">
                {notifications.length}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="absolute right-0 mt-2 w-72 rounded-xl border border-slate-200 bg-white shadow-xl z-40">
              <div className="border-b border-slate-200 px-3.5 py-2.5 text-xs font-bold text-[#020B2D]">
                {t(language, 'notifications')}
              </div>
              {notifications.length === 0 ? (
                <div className="px-3.5 py-4 text-xs text-slate-500">
                  {t(language, 'noNotifications')}
                </div>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {notifications.map((n) => (
                    <li key={n.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setNotifOpen(false);
                          navigate(n.to);
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 cursor-pointer"
                      >
                        <div className="text-xs font-semibold text-[#020B2D]">{n.title}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">{n.detail}</div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* User Menu & Role Switcher */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setUserOpen((o) => !o);
              setNotifOpen(false);
            }}
            aria-label="User account and role menu"
            aria-expanded={userOpen}
            aria-haspopup="menu"
            className="hms-focus flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 h-9 text-left hover:bg-slate-50 cursor-pointer"
          >
            <div className="flex h-6 w-6 items-center justify-center rounded bg-[#020B2D] text-[11px] font-bold text-white">
              {session.userName
                .split(' ')
                .slice(0, 2)
                .map((p) => p[0])
                .join('')}
            </div>
            <div className="hidden md:block leading-tight">
              <div className="text-xs font-semibold text-[#020B2D] max-w-[130px] truncate">
                {session.userName}
              </div>
              <div className="text-[10px] text-slate-500 max-w-[130px] truncate">
                {session.activeRoleName}
              </div>
            </div>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          </button>

          {userOpen && (
            <div className="absolute right-0 mt-2 w-64 rounded-xl border border-slate-200 bg-white p-2 shadow-xl z-40 space-y-1.5">
              <div className="px-2.5 py-1.5 border-b border-slate-100">
                <div className="text-xs font-bold text-[#020B2D]">{session.userName}</div>
                <div className="text-[11px] text-slate-500">{session.userEmail}</div>
                <div
                  className={`mt-1.5 flex items-center gap-1.5 text-[11px] font-mono ${
                    idleWarning ? 'text-red-600 font-semibold' : 'text-slate-500'
                  }`}
                >
                  <Timer className="h-3 w-3" />
                  <span>
                    {t(language, 'idleSession')}: {idleFormatted}
                  </span>
                </div>
              </div>

              {availableRoles.length > 1 && (
                <div className="px-2 py-1 border-b border-slate-100">
                  <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-500 mb-1">
                    <RefreshCw className="h-3 w-3" />
                    <span>{t(language, 'switchRole')}</span>
                  </div>
                  <div className="space-y-1">
                    {availableRoles.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          switchRole(r.id);
                          setUserOpen(false);
                          pushToast({
                            variant: 'info',
                            title: `Active role: ${r.name}`,
                          });
                        }}
                        className={`w-full rounded-md px-2 py-1.5 text-left text-xs font-medium cursor-pointer ${
                          r.id === session.activeRoleId
                            ? 'bg-[#020B2D] text-white'
                            : 'text-[#020B2D] hover:bg-slate-100'
                        }`}
                      >
                        {r.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="px-2 py-1.5 border-t border-b border-slate-100 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 px-1">
                  <BookOpen className="h-3 w-3" />
                  <span>Operating Guides (PDF)</span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <a
                    href="/docs/manuals/TAQVION_HMS_Operating_Guide_English.pdf"
                    download
                    onClick={() => setUserOpen(false)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1 text-center text-[10px] font-semibold text-[#020B2D] hover:bg-slate-100"
                  >
                    English
                  </a>
                  <a
                    href="/docs/manuals/TAQVION_HMS_Operating_Guide_Hindi.pdf"
                    download
                    onClick={() => setUserOpen(false)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1 text-center text-[10px] font-semibold text-[#020B2D] hover:bg-slate-100"
                  >
                    हिन्दी
                  </a>
                  <a
                    href="/docs/manuals/TAQVION_HMS_Operating_Guide_Gujarati.pdf"
                    download
                    onClick={() => setUserOpen(false)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1 text-center text-[10px] font-semibold text-[#020B2D] hover:bg-slate-100"
                  >
                    ગુજરાતી
                  </a>
                </div>
              </div>

              <PWAInstallButton />

              {session.isDemoAccess && (session.demoAllowedPanels?.length ?? 0) > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    setUserOpen(false);
                    navigate('/demo/panels');
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-[#020B2D] hover:bg-slate-100 cursor-pointer"
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>All Authorized Demo Panels</span>
                </button>
              )}

              {!session.isDemoAccess && (
                <button
                  type="button"
                  onClick={() => {
                    setUserOpen(false);
                    setCurPw('');
                    setNewPw('');
                    setConfirmPw('');
                    setPwError('');
                    setPwModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-[#020B2D] hover:bg-slate-100 cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Change Password</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setUserOpen(false);
                  logout('Manual sign out');
                }}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>{t(language, 'signOut')}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      <Modal
        open={pwModalOpen}
        onClose={() => setPwModalOpen(false)}
        title="Change Account Password"
        subtitle={session.userEmail}
        footer={
          <>
            <Button variant="outline" onClick={() => setPwModalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              isLoading={pwSaving}
              onClick={async () => {
                setPwError('');
                if (newPw.length < 8) {
                  setPwError('New password must be at least 8 characters.');
                  return;
                }
                if (newPw !== confirmPw) {
                  setPwError('Passwords do not match.');
                  return;
                }
                setPwSaving(true);
                try {
                  await changePasswordAsync(curPw, newPw);
                  setPwModalOpen(false);
                  pushToast({ variant: 'success', title: 'Password updated successfully' });
                } catch (err) {
                  setPwError(err instanceof Error ? err.message : 'Unable to update password.');
                } finally {
                  setPwSaving(false);
                }
              }}
            >
              Update Password
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {pwError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
              {pwError}
            </div>
          )}
          <Input
            label="Current Password"
            type="password"
            autoComplete="current-password"
            value={curPw}
            onChange={(e) => setCurPw(e.target.value)}
          />
          <Input
            label="New Password (min 8 chars)"
            type="password"
            autoComplete="new-password"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
          />
          <Input
            label="Confirm New Password"
            type="password"
            autoComplete="new-password"
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
          />
        </div>
      </Modal>
    </header>
  );
}
