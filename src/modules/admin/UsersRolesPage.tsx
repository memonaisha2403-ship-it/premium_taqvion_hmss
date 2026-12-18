import { useMemo, useState } from 'react';
import { Plus, Shield } from 'lucide-react';
import { api, PERMISSION_ACTIONS, PERMISSION_RESOURCES } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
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

export function UsersRolesPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tab, setTab] = useState<TabMode>('users');
  const [tick, setTick] = useState(0);

  // Add user modal
  const [userModal, setUserModal] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [designation, setDesignation] = useState('');
  const [branchId, setBranchId] = useState('');
  const [departmentName, setDepartmentName] = useState('');
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);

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

  const handleCreateUser = () => {
    try {
      api.admin.createUser(session, {
        fullName,
        email,
        mobile,
        designation,
        departmentName: departmentName || branchDepts[0]?.name || undefined,
        hospitalId: hospitals[0]?.id ?? session.hospitalId,
        branchId: activeBranchId,
        allowedBranchIds: branches.length > 0 ? branches.map((b) => b.id) : [activeBranchId],
        roleIds: selectedRoleIds,
      });
      setUserModal(false);
      setFullName('');
      setEmail('');
      setMobile('');
      setDesignation('');
      setDepartmentName('');
      setSelectedRoleIds([]);
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: 'Staff account created (demo password: demo123)' });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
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
          <div className="font-semibold text-[#020B2D]">{r.user.fullName}</div>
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
      header: 'Assigned Roles',
      csvValue: (r) => r.roleNames.join(', '),
      render: (r) => (
        <div className="text-xs font-medium text-[#020B2D]">
          {r.roleNames.join(' · ')}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <StatusChip tone={r.user.isActive ? 'green' : 'red'} label={r.user.isActive ? 'Active' : 'Inactive'} />
      ),
    },
    {
      key: 'toggle',
      header: 'Access',
      align: 'right',
      render: (r) =>
        can('users.update') && r.membership ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              api.admin.updateUserRoles(session, r.user.id, r.membership!.roleIds, !r.user.isActive);
              setTick((x) => x + 1);
            }}
          >
            {r.user.isActive ? 'Deactivate' : 'Activate'}
          </Button>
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
            Manage multi-role staff accounts and resource.action permissions enforced across UI and API.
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
          <div className="flex justify-end">
            {can('users.create') && (
              <Button variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setUserModal(true)}>
                Add Staff User
              </Button>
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

      <Modal
        open={userModal}
        onClose={() => setUserModal(false)}
        title="Add Staff Account"
        footer={
          <>
            <Button variant="outline" onClick={() => setUserModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreateUser}>Create Account</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input label="Full Name" required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Dr. Arjun Deshpande" />
          <Input label="Work Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="arjun@arogyacare.in" />
          <Input label="10-Digit Mobile" required value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="9825012345" />
          <Input label="Designation" required value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="Consultant Physician" />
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
    </div>
  );
}
