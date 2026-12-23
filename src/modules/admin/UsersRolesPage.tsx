import { useMemo, useState } from 'react';
import { KeyRound, Link2, Plus, Settings2, Shield } from 'lucide-react';
import { api, PERMISSION_ACTIONS, PERMISSION_RESOURCES } from '../../api';
import { flushSyncNow, pullServerSnapshot, syncLocalChangesToServerNow } from '../../api/cloudSync';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import { ApiError } from '../../types/common';
import type { PermissionCode } from '../../types/auth';
import {
  Button,
  DataTable,
  Input,
  Modal,
  Select,
  StatusChip,
  type DataColumn,
} from '../../components/ui';

type TabMode = 'users' | 'roles';
type ModalMode = 'create' | 'link';

export function UsersRolesPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tab, setTab] = useState<TabMode>('users');
  const [tick, setTick] = useState(0);

  // Add / Link user modal
  const [userModal, setUserModal] = useState(false);
  const [modalMode, setModalMode] = useState<ModalMode>('create');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [designation, setDesignation] = useState('');
  const [initialPassword, setInitialPassword] = useState('');
  const [branchId, setBranchId] = useState('');
  const [departmentName, setDepartmentName] = useState('');
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [lookupResult, setLookupResult] = useState<ReturnType<typeof api.admin.findUserByEmail>>(null);
  const [lookupChecked, setLookupChecked] = useState(false);

  // Manage Membership modal
  const [manageUserId, setManageUserId] = useState<string | null>(null);
  const [editRoleIds, setEditRoleIds] = useState<string[]>([]);
  const [editPrimaryBranchId, setEditPrimaryBranchId] = useState('');
  const [editAllowedBranchIds, setEditAllowedBranchIds] = useState<string[]>([]);
  const [revokeReason, setRevokeReason] = useState('');
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [requireResetChange, setRequireResetChange] = useState(true);

  // Role matrix selection
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');

  const { users, roles, branches, hospitals, departments } = useMemo(() => {
    void tick;
    if (!session) return { users: [], roles: [], branches: [], hospitals: [], departments: [] };
    return {
      users: api.admin.getUsersWithMemberships(session),
      roles: can('roles.view') ? api.admin.getRoles(session) : [],
      branches: can('branches.view') ? api.admin.getBranches(session) : [],
      hospitals: can('hospitals.view') ? api.admin.getHospitals(session) : [],
      departments: can('departments.view') ? api.admin.getDepartments(session) : [],
    };
  }, [session, tick, can]);

  if (!session) return null;

  const activeRole =
    roles.find((r) => r.id === selectedRoleId) ?? roles[0] ?? null;

  const activeBranchId = branchId || session.branchId;
  const branchDepts = departments.filter((d) => d.branchId === activeBranchId && d.isActive);
  const targetHospitalId =
    branches.find((b) => b.id === activeBranchId)?.hospitalId ??
    hospitals[0]?.id ??
    session.hospitalId;

  const managedRow = manageUserId ? users.find((u) => u.user.id === manageUserId) ?? null : null;

  const resetAddModal = () => {
    setFullName('');
    setEmail('');
    setMobile('');
    setDesignation('');
    setInitialPassword('');
    setDepartmentName('');
    setSelectedRoleIds([]);
    setLookupResult(null);
    setLookupChecked(false);
    setModalMode('create');
  };

  const handleLookupEmail = () => {
    if (!email.trim()) return;
    try {
      const found = api.admin.findUserByEmail(session, email);
      setLookupResult(found);
      setLookupChecked(true);
      if (found) {
        pushToast({
          variant: 'info',
          title: 'Global account found',
          message: `${found.fullName} (${found.email})`,
        });
      }
    } catch (err) {
      pushToast({ variant: 'error', title: 'Lookup failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleCreateUser = async () => {
    try {
      const cleanPassword = initialPassword.trim();
      if (!cleanPassword || cleanPassword.length < 8) {
        pushToast({
          variant: 'error',
          title: 'Initial password required',
          message: 'Enter a temporary password of at least 8 characters.',
        });
        return;
      }
      const created = api.admin.createUser(session, {
        fullName,
        email,
        mobile,
        designation,
        departmentName: departmentName || branchDepts[0]?.name || undefined,
        hospitalId: targetHospitalId,
        branchId: activeBranchId,
        allowedBranchIds: branches.length > 0 ? branches.map((b) => b.id) : [activeBranchId],
        roleIds: selectedRoleIds,
        initialPassword: cleanPassword,
      });
      const flushed = await flushSyncNow();
      if (!flushed) {
        await syncLocalChangesToServerNow();
      }
      if (session.sessionToken && navigator.onLine) {
        const res = await fetch('/api/v1/auth/admin-reset-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.sessionToken}`,
          },
          body: JSON.stringify({
            userId: created.id,
            email: created.email.trim().toLowerCase(),
            newPassword: cleanPassword,
            requireChangeOnNextLogin: true,
          }),
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { message?: string };
          throw new Error(errBody.message || 'Account created locally, but saving password on server failed.');
        }
        await pullServerSnapshot(false);
      }
      setUserModal(false);
      resetAddModal();
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: 'Staff account created & synced to server',
        message: 'Staff member will be prompted to set a permanent password on first login.',
      });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'USER_EXISTS_OTHER_HOSPITAL') {
        const found = api.admin.findUserByEmail(session, email);
        setLookupResult(found);
        setLookupChecked(true);
        setModalMode('link');
        pushToast({
          variant: 'warning',
          title: 'Account exists in another hospital',
          message: 'Switched to Link Existing User so no duplicate identity is created.',
        });
        return;
      }
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleLinkUser = () => {
    try {
      const res = api.admin.linkExistingUser(session, {
        email,
        hospitalId: targetHospitalId,
        branchId: activeBranchId,
        allowedBranchIds: branches.length > 0 ? [activeBranchId] : [activeBranchId],
        roleIds: selectedRoleIds,
        departmentName: departmentName || branchDepts[0]?.name || undefined,
      });
      setUserModal(false);
      resetAddModal();
      setTick((x) => x + 1);
      void flushSyncNow().then((ok) => {
        if (!ok) void syncLocalChangesToServerNow();
      });
      pushToast({
        variant: 'success',
        title: `Linked ${res.user.fullName} to this hospital`,
      });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Link failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const openManageModal = (row: (typeof users)[number]) => {
    setManageUserId(row.user.id);
    setEditRoleIds(row.membership ? [...row.membership.roleIds] : []);
    setEditPrimaryBranchId(row.membership?.branchId ?? session.branchId);
    setEditAllowedBranchIds(
      row.membership?.allowedBranchIds ? [...row.membership.allowedBranchIds] : [session.branchId]
    );
    setRevokeReason('');
    setResetPasswordValue('');
    setRequireResetChange(true);
  };

  const handleSaveRolesAndBranches = () => {
    if (!managedRow) return;
    try {
      api.admin.assignMembershipRoles(session, managedRow.user.id, editRoleIds);
      api.admin.updateMembershipBranches(
        session,
        managedRow.user.id,
        editPrimaryBranchId,
        editAllowedBranchIds
      );
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: `Updated roles & branches for ${managedRow.user.fullName}` });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Update failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleRevoke = () => {
    if (!managedRow) return;
    try {
      api.admin.revokeMembership(session, managedRow.user.id, revokeReason);
      setManageUserId(null);
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: `Revoked hospital access for ${managedRow.user.fullName}` });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Revoke failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleResetPassword = async () => {
    if (!managedRow) return;
    if (resetPasswordValue.length < 8) {
      pushToast({
        variant: 'error',
        title: 'Password too short',
        message: 'New password must be at least 8 characters.',
      });
      return;
    }
    try {
      if (session.sessionToken && navigator.onLine) {
        const res = await fetch('/api/v1/auth/admin-reset-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.sessionToken}`,
          },
          body: JSON.stringify({
            userId: managedRow.user.id,
            newPassword: resetPasswordValue,
            requireChangeOnNextLogin: requireResetChange,
          }),
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { message?: string };
          throw new Error(errBody.message || 'Server password reset failed.');
        }
        await pullServerSnapshot(false);
      } else {
        api.admin.resetUserPassword(session, managedRow.user.id, resetPasswordValue, requireResetChange);
      }
      setResetPasswordValue('');
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: `Password reset for ${managedRow.user.fullName}` });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Password reset failed', message: err instanceof Error ? err.message : '' });
    }
  };

  const togglePermission = (code: PermissionCode) => {
    if (!activeRole || !can('roles.update')) return;
    const has = activeRole.permissions.includes(code);
    const next = has
      ? activeRole.permissions.filter((p) => p !== code)
      : [...activeRole.permissions, code];
    try {
      api.admin.updateRolePermissions(session, activeRole.id, next);
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: `${activeRole.name}: ${has ? 'Removed' : 'Granted'} ${code}`,
      });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  type UserRow = (typeof users)[number];
  const userColumns: DataColumn<UserRow>[] = [
    {
      key: 'name',
      header: 'Staff Member',
      sortValue: (r) => r.user.fullName,
      csvValue: (r) => r.user.fullName,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#020B2D] flex items-center gap-1.5">
            <span>{r.user.fullName}</span>
            {r.user.tenantId !== session.tenantId && (
              <span className="text-[10px] font-mono bg-cyan-50 text-cyan-800 border border-cyan-200 rounded px-1.5 py-0.5">
                Linked
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500">{r.user.designation}</div>
        </div>
      ),
    },
    {
      key: 'contact',
      header: 'Email & Mobile',
      csvValue: (r) => `${r.user.email} / ${r.user.mobile}`,
      render: (r) => (
        <div className="font-mono text-xs">
          <div>{r.user.email}</div>
          <div className="text-slate-500">{r.user.mobile}</div>
        </div>
      ),
    },
    {
      key: 'roles',
      header: 'Hospital Roles',
      csvValue: (r) => r.roleNames.join(', '),
      render: (r) => (
        <div className="text-xs font-medium text-[#020B2D]">
          {r.roleNames.join(' · ')}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Membership',
      render: (r) => {
        const st = r.membership?.status ?? (r.membership?.isActive ? 'active' : 'inactive');
        if (st === 'revoked') return <StatusChip tone="red" label="Revoked" />;
        if (!r.user.isActive) return <StatusChip tone="red" label="User Disabled" />;
        return (
          <StatusChip
            tone={st === 'active' ? 'green' : 'amber'}
            label={st === 'active' ? 'Active' : 'Inactive'}
          />
        );
      },
    },
    {
      key: 'toggle',
      header: 'Access',
      align: 'right',
      render: (r) =>
        can('users.update') && r.membership ? (
          <div className="flex items-center justify-end gap-1.5">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Settings2 className="h-3.5 w-3.5" />}
              onClick={() => openManageModal(r)}
            >
              Manage
            </Button>
            {r.membership.status !== 'revoked' && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const nextActive = !(r.membership!.status !== 'inactive' && r.membership!.isActive);
                  api.admin.setMembershipStatus(session, r.user.id, nextActive);
                  setTick((x) => x + 1);
                }}
              >
                {r.membership.isActive && r.membership.status !== 'inactive' ? 'Deactivate' : 'Activate'}
              </Button>
            )}
          </div>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Users &amp; RBAC Permission Matrix</h1>
          <p className="text-xs text-slate-600">
            Global user identities linked via hospital-specific memberships, roles, and branch access.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => setTab('users')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === 'users' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Staff Users ({users.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('roles')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
              tab === 'roles' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Role Permission Matrix ({roles.length})
          </button>
        </div>
      </div>

      {tab === 'users' && (
        <div className="space-y-4">
          <div className="flex justify-end gap-2">
            {can('users.create') && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Link2 className="h-4 w-4" />}
                  onClick={() => {
                    resetAddModal();
                    setModalMode('link');
                    setUserModal(true);
                  }}
                >
                  Link Existing User
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Plus className="h-4 w-4" />}
                  onClick={() => {
                    resetAddModal();
                    setModalMode('create');
                    setUserModal(true);
                  }}
                >
                  Add Staff User
                </Button>
              </>
            )}
          </div>
          <DataTable
            rows={users}
            columns={userColumns}
            keyField={(r) => r.user.id}
            searchText={(r) => `${r.user.fullName} ${r.user.email} ${r.roleNames.join(' ')}`}
            exportFilename="staff-users.csv"
          />
        </div>
      )}

      {tab === 'roles' && activeRole && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-3 rounded-xl border border-slate-200 bg-white p-3 space-y-1">
            <div className="px-2 py-1 text-xs font-bold text-slate-500">Select Role</div>
            {roles.map((role) => (
              <button
                key={role.id}
                type="button"
                onClick={() => setSelectedRoleId(role.id)}
                className={`w-full rounded-lg px-3 py-2 text-left text-xs font-semibold cursor-pointer transition-colors ${
                  role.id === activeRole.id
                    ? 'bg-[#020B2D] text-white'
                    : 'text-[#020B2D] hover:bg-slate-100'
                }`}
              >
                <div>{role.name}</div>
                <div className={`text-[10px] font-mono ${role.id === activeRole.id ? 'text-[#12D9FF]' : 'text-slate-400'}`}>
                  {role.permissions.length} permissions
                </div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-9 rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#020B2D] flex items-center gap-2">
                  <Shield className="h-4 w-4" />
                  {activeRole.name}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">{activeRole.description}</p>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {can('roles.update') ? 'Click checkboxes to update live' : 'Read-only view'}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                    <th className="px-4 py-2.5">Resource</th>
                    {PERMISSION_ACTIONS.map((act) => (
                      <th key={act} className="px-2.5 py-2.5 text-center">
                        {act}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {PERMISSION_RESOURCES.filter((r) => !r.resource.startsWith('platform_')).map((res) => (
                    <tr key={res.resource} className="hover:bg-slate-50">
                      <td className="px-4 py-2 font-medium text-[#020B2D]">{res.label}</td>
                      {PERMISSION_ACTIONS.map((act) => {
                        const code = `${res.resource}.${act}` as PermissionCode;
                        const checked = activeRole.permissions.includes(code);
                        return (
                          <td key={act} className="px-2.5 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!can('roles.update')}
                              onChange={() => togglePermission(code)}
                              aria-label={`${activeRole.name} ${code}`}
                              className="h-4 w-4 accent-[#020B2D] cursor-pointer"
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Create New User OR Link Existing Global User Modal */}
      <Modal
        open={userModal}
        onClose={() => setUserModal(false)}
        title={modalMode === 'create' ? 'Add Staff Account' : 'Link Existing User to Hospital'}
        footer={
          <>
            <Button variant="outline" onClick={() => setUserModal(false)}>Cancel</Button>
            {modalMode === 'create' ? (
              <Button variant="primary" onClick={handleCreateUser}>Create Account</Button>
            ) : (
              <Button variant="primary" onClick={handleLinkUser}>Link Membership</Button>
            )}
          </>
        }
      >
        <div className="space-y-3">
          <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setModalMode('create')}
              className={`flex-1 rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                modalMode === 'create' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Create New Global User
            </button>
            <button
              type="button"
              onClick={() => setModalMode('link')}
              className={`flex-1 rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                modalMode === 'link' ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Link Existing User
            </button>
          </div>

          {modalMode === 'link' && (
            <div className="space-y-2">
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="Existing User Email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setLookupChecked(false);
                      setLookupResult(null);
                    }}
                    placeholder="doctor@otherhospital.in"
                  />
                </div>
                <Button variant="outline" size="sm" onClick={handleLookupEmail}>
                  Check
                </Button>
              </div>
              {lookupChecked && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    lookupResult
                      ? 'border-cyan-200 bg-cyan-50 text-cyan-900'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  {lookupResult ? (
                    <>
                      <div className="font-semibold">{lookupResult.fullName} — {lookupResult.designation}</div>
                      <div className="mt-0.5 text-[11px]">
                        Other hospitals: {lookupResult.otherHospitalCount} · Current hospital membership:{' '}
                        {lookupResult.hasMembershipInCurrentTenant
                          ? lookupResult.currentTenantMembershipStatus
                          : 'None (ready to link)'}
                      </div>
                    </>
                  ) : (
                    'No global user found with this email. Switch to "Create New Global User" to register them.'
                  )}
                </div>
              )}
            </div>
          )}

          {modalMode === 'create' && (
            <>
              <Input label="Full Name" required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Dr. Arjun Deshpande" />
              <Input label="Work Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="arjun@arogyacare.in" />
              <Input label="10-Digit Mobile" required value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="9825012345" />
              <Input label="Designation" required value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="Consultant Physician" />
              <Input
                label="Initial Password (min 8 characters)"
                type="password"
                autoComplete="new-password"
                required
                value={initialPassword}
                onChange={(e) => setInitialPassword(e.target.value)}
                placeholder="Set temporary password (min 8 chars)"
              />
            </>
          )}

          <div className="grid grid-cols-2 gap-3">
            {branches.length > 0 && (
              <Select
                label="Primary Branch"
                value={activeBranchId}
                onChange={(e) => {
                  const nb = e.target.value;
                  setBranchId(nb);
                  const depts = departments.filter((d) => d.branchId === nb && d.isActive);
                  if (depts.length > 0) setDepartmentName(depts[0].name);
                }}
                options={branches.map((b) => ({ value: b.id, label: b.name }))}
              />
            )}
            {branchDepts.length > 0 ? (
              <Select
                label="Department"
                value={departmentName || branchDepts[0]?.name || ''}
                onChange={(e) => setDepartmentName(e.target.value)}
                options={branchDepts.map((d) => ({ value: d.name, label: d.name }))}
              />
            ) : (
              <Input
                label="Department"
                value={departmentName}
                onChange={(e) => setDepartmentName(e.target.value)}
                placeholder="General Medicine"
              />
            )}
          </div>
          <div>
            <div className="text-xs font-semibold text-[#020B2D] mb-1.5">Assign Role(s) *</div>
            <div className="grid grid-cols-2 gap-1.5 max-h-40 overflow-y-auto border border-slate-200 rounded-lg p-2">
              {roles.map((r) => (
                <label key={r.id} className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedRoleIds.includes(r.id)}
                    onChange={(e) =>
                      setSelectedRoleIds((prev) =>
                        e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id)
                      )
                    }
                  />
                  <span>{r.name}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {/* Manage Membership Modal */}
      <Modal
        open={Boolean(managedRow)}
        onClose={() => setManageUserId(null)}
        title={managedRow ? `Manage Membership: ${managedRow.user.fullName}` : 'Manage Membership'}
        footer={
          <>
            <Button variant="outline" onClick={() => setManageUserId(null)}>Close</Button>
            <Button variant="primary" onClick={handleSaveRolesAndBranches}>Save Roles &amp; Branches</Button>
          </>
        }
      >
        {managedRow && (
          <div className="space-y-4">
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs">
              <div className="font-semibold text-[#020B2D]">{managedRow.user.email}</div>
              <div className="text-slate-600 mt-0.5">
                {managedRow.user.designation} · Status:{' '}
                {managedRow.membership?.status ?? (managedRow.membership?.isActive ? 'active' : 'inactive')}
                {managedRow.membership?.revokedReason ? ` (${managedRow.membership.revokedReason})` : ''}
              </div>
            </div>

            <div>
              <div className="text-xs font-semibold text-[#020B2D] mb-1.5">Hospital Roles</div>
              <div className="grid grid-cols-2 gap-1.5 max-h-36 overflow-y-auto border border-slate-200 rounded-lg p-2">
                {roles.map((r) => (
                  <label key={r.id} className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editRoleIds.includes(r.id)}
                      onChange={(e) =>
                        setEditRoleIds((prev) =>
                          e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id)
                        )
                      }
                    />
                    <span>{r.name}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <Select
                label="Primary Branch"
                value={editPrimaryBranchId}
                onChange={(e) => setEditPrimaryBranchId(e.target.value)}
                options={branches.map((b) => ({ value: b.id, label: b.name }))}
              />
              <div>
                <div className="text-xs font-semibold text-[#020B2D] mb-1">Allowed Branches</div>
                <div className="flex flex-wrap gap-3 border border-slate-200 rounded-lg p-2">
                  {branches.map((b) => (
                    <label key={b.id} className="flex items-center gap-1.5 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editAllowedBranchIds.includes(b.id) || b.id === editPrimaryBranchId}
                        disabled={b.id === editPrimaryBranchId}
                        onChange={(e) =>
                          setEditAllowedBranchIds((prev) =>
                            e.target.checked ? [...prev, b.id] : prev.filter((id) => id !== b.id)
                          )
                        }
                      />
                      <span>{b.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-3 space-y-2">
              <div className="text-xs font-semibold text-[#020B2D] flex items-center gap-1.5">
                <KeyRound className="h-3.5 w-3.5" />
                Reset Password
              </div>
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="New Temporary Password"
                    type="password"
                    value={resetPasswordValue}
                    onChange={(e) => setResetPasswordValue(e.target.value)}
                    placeholder="Min 6 characters"
                  />
                </div>
                <Button variant="outline" size="sm" onClick={handleResetPassword}>
                  Reset
                </Button>
              </div>
              <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireResetChange}
                  onChange={(e) => setRequireResetChange(e.target.checked)}
                />
                Require password change at next login
              </label>
            </div>

            <div className="border-t border-red-200 pt-3 space-y-2">
              <div className="text-xs font-semibold text-red-700">Revoke Hospital Membership</div>
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="Revocation Reason"
                    value={revokeReason}
                    onChange={(e) => setRevokeReason(e.target.value)}
                    placeholder="Contract ended / transferred"
                  />
                </div>
                <Button variant="danger" size="sm" onClick={handleRevoke}>
                  Revoke
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
