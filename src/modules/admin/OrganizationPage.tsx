import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { Bed, BedStatus, Department, DepartmentType, WardType } from '../../types/tenant';
import { BED_TRANSITIONS } from '../../utils/stateMachine';
import { formatINR, rupeesToPaise } from '../../utils/format';
import {
  Button,
  DataTable,
  Input,
  Modal,
  Select,
  StatusChip,
  type DataColumn,
} from '../../components/ui';

type OrgTab = 'branches' | 'departments' | 'beds';

export function OrganizationPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tab, setTab] = useState<OrgTab>('branches');
  const [tick, setTick] = useState(0);

  // Branch modal state
  const [branchModal, setBranchModal] = useState(false);
  const [brName, setBrName] = useState('');
  const [brCode, setBrCode] = useState('');
  const [brPhone, setBrPhone] = useState('');
  const [brEmail, setBrEmail] = useState('');
  const [brLine1, setBrLine1] = useState('');
  const [brCity, setBrCity] = useState('');
  const [brState, setBrState] = useState('Gujarat');
  const [brPin, setBrPin] = useState('');

  // Dept modal state
  const [deptModal, setDeptModal] = useState(false);
  const [deptName, setDeptName] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [deptType, setDeptType] = useState<DepartmentType>('clinical');
  const [deptHead, setDeptHead] = useState('');

  // Bed modal state
  const [bedModal, setBedModal] = useState(false);
  const [wardName, setWardName] = useState('');
  const [wardType, setWardType] = useState<WardType>('general');
  const [roomNo, setRoomNo] = useState('');
  const [bedCode, setBedCode] = useState('');
  const [bedRateRs, setBedRateRs] = useState('1800');

  const data = useMemo(() => {
    void tick;
    if (!session) return { hospitals: [], branches: [], departments: [], beds: [] };
    return {
      hospitals: api.admin.getHospitals(session),
      branches: api.admin.getBranches(session),
      departments: can('departments.view') ? api.admin.getDepartments(session) : [],
      beds: can('beds.view') ? api.admin.getBeds(session) : [],
    };
  }, [session, tick, can]);

  if (!session) return null;
  const primaryHospital = data.hospitals[0];

  const handleCreateBranch = () => {
    if (!primaryHospital) return;
    try {
      api.admin.createBranch(session, {
        hospitalId: primaryHospital.id,
        name: brName,
        code: brCode,
        phone: brPhone,
        email: brEmail,
        line1: brLine1,
        city: brCity,
        state: brState,
        pinCode: brPin,
      });
      setBranchModal(false);
      setBrName('');
      setBrCode('');
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: 'Branch added with numbering series' });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleCreateDept = () => {
    if (!primaryHospital) return;
    try {
      api.admin.createDepartment(session, {
        hospitalId: primaryHospital.id,
        branchId: session.branchId,
        name: deptName,
        code: deptCode,
        type: deptType,
        headName: deptHead,
      });
      setDeptModal(false);
      setDeptName('');
      setDeptCode('');
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: 'Department created' });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const handleCreateBed = () => {
    if (!primaryHospital) return;
    const dept = data.departments.find((d) => d.branchId === session.branchId) ?? data.departments[0];
    try {
      api.admin.createBed(session, {
        hospitalId: primaryHospital.id,
        branchId: session.branchId,
        departmentId: dept?.id ?? 'default',
        wardName,
        wardType,
        roomNumber: roomNo,
        bedCode,
        dailyRatePaise: rupeesToPaise(Number(bedRateRs) || 0),
      });
      setBedModal(false);
      setBedCode('');
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: 'Bed added to ward' });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const deptColumns: DataColumn<Department>[] = [
    { key: 'code', header: 'Code', sortValue: (r) => r.code, csvValue: (r) => r.code, render: (r) => <span className="font-mono font-semibold">{r.code}</span> },
    { key: 'name', header: 'Department', sortValue: (r) => r.name, csvValue: (r) => r.name, render: (r) => <span className="font-semibold">{r.name}</span> },
    { key: 'branch', header: 'Branch', render: (r) => data.branches.find((b) => b.id === r.branchId)?.code ?? r.branchId },
    { key: 'type', header: 'Type', sortValue: (r) => r.type, csvValue: (r) => r.type, render: (r) => <span className="capitalize">{r.type}</span> },
    { key: 'head', header: 'HOD / Lead', csvValue: (r) => r.headName ?? '', render: (r) => r.headName || '—' },
  ];

  const bedColumns: DataColumn<Bed>[] = [
    { key: 'code', header: 'Bed Code', sortValue: (r) => r.bedCode, csvValue: (r) => r.bedCode, render: (r) => <span className="font-mono font-semibold">{r.bedCode}</span> },
    { key: 'ward', header: 'Ward & Room', sortValue: (r) => r.wardName, csvValue: (r) => `${r.wardName} (${r.roomNumber})`, render: (r) => `${r.wardName} · ${r.roomNumber}` },
    { key: 'type', header: 'Category', sortValue: (r) => r.wardType, render: (r) => <span className="uppercase text-xs">{r.wardType.replace('_', ' ')}</span> },
    { key: 'rate', header: 'Tariff / Day', align: 'right', sortValue: (r) => r.dailyRatePaise, csvValue: (r) => r.dailyRatePaise / 100, render: (r) => formatINR(r.dailyRatePaise) },
    {
      key: 'status',
      header: 'Status',
      sortValue: (r) => r.status,
      render: (r) => (
        <StatusChip
          tone={r.status === 'available' ? 'green' : r.status === 'occupied' ? 'blue' : r.status === 'cleaning' || r.status === 'reserved' ? 'amber' : 'red'}
          label={r.status}
        />
      ),
    },
    {
      key: 'transition',
      header: 'Quick Update',
      align: 'right',
      render: (r) =>
        can('beds.update') ? (
          <select
            aria-label={`Change status for ${r.bedCode}`}
            value=""
            onChange={(e) => {
              if (!e.target.value) return;
              try {
                api.admin.updateBedStatus(session, r.id, e.target.value as BedStatus);
                setTick((x) => x + 1);
                pushToast({ variant: 'success', title: `${r.bedCode} -> ${e.target.value}` });
              } catch (err) {
                pushToast({ variant: 'error', title: 'Transition blocked', message: err instanceof Error ? err.message : '' });
              }
            }}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
          >
            <option value="">Set status...</option>
            {BED_TRANSITIONS[r.status].map((st) => (
              <option key={st} value={st}>{st}</option>
            ))}
          </select>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">
            {primaryHospital?.name ?? 'Hospital Organisation'}
          </h1>
          <p className="text-xs text-slate-600 font-mono">
            Reg: {primaryHospital?.registrationNumber} · GSTIN: {primaryHospital?.gstin}
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          {(['branches', 'departments', 'beds'] as OrgTab[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold capitalize cursor-pointer transition-colors ${
                tab === t ? 'bg-white text-[#020B2D] shadow-xs' : 'text-slate-600 hover:text-[#020B2D]'
              }`}
            >
              {t === 'beds' ? `Wards & Beds (${data.beds.length})` : t === 'departments' ? `Departments (${data.departments.length})` : `Branches (${data.branches.length})`}
            </button>
          ))}
        </div>
      </div>

      {tab === 'branches' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            {can('branches.create') && (
              <Button variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setBranchModal(true)}>
                Add Branch
              </Button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {data.branches.map((b) => (
              <div key={b.id} className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#020B2D]">{b.name}</h3>
                    <div className="font-mono text-xs text-slate-500">Branch Code: {b.code}</div>
                  </div>
                  <StatusChip tone={b.isActive ? 'green' : 'neutral'} label={b.isMain ? 'Main Campus' : 'Active Branch'} />
                </div>
                <p className="text-xs text-slate-600">
                  {b.address.line1}, {b.address.city}, {b.address.state} — {b.address.pinCode}
                </p>
                <div className="text-xs font-mono text-slate-500">
                  Ph: {b.phone} · {b.email}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'departments' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            {can('departments.create') && (
              <Button variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setDeptModal(true)}>
                Add Department
              </Button>
            )}
          </div>
          <DataTable
            rows={data.departments}
            columns={deptColumns}
            keyField={(r) => r.id}
            searchText={(r) => `${r.name} ${r.code} ${r.headName ?? ''}`}
            exportFilename="departments.csv"
          />
        </div>
      )}

      {tab === 'beds' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            {can('beds.create') && (
              <Button variant="primary" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setBedModal(true)}>
                Add Bed
              </Button>
            )}
          </div>
          <DataTable
            rows={data.beds}
            columns={bedColumns}
            keyField={(r) => r.id}
            searchText={(r) => `${r.bedCode} ${r.wardName} ${r.roomNumber} ${r.status}`}
            exportFilename="beds-inventory.csv"
          />
        </div>
      )}

      <Modal
        open={branchModal}
        onClose={() => setBranchModal(false)}
        title="Add Hospital Branch"
        footer={
          <>
            <Button variant="outline" onClick={() => setBranchModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreateBranch}>Save Branch</Button>
          </>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Branch Name" required value={brName} onChange={(e) => setBrName(e.target.value)} placeholder="Rajkot — Kalawad Road" />
          <Input label="Branch Code" required value={brCode} onChange={(e) => setBrCode(e.target.value)} placeholder="RJK" />
          <Input label="Phone" required value={brPhone} onChange={(e) => setBrPhone(e.target.value)} placeholder="02812451100" />
          <Input label="Email" required value={brEmail} onChange={(e) => setBrEmail(e.target.value)} placeholder="rajkot@arogyacare.in" />
          <Input label="Address Line" required value={brLine1} onChange={(e) => setBrLine1(e.target.value)} className="sm:col-span-2" />
          <Input label="City" required value={brCity} onChange={(e) => setBrCity(e.target.value)} />
          <Input label="State" required value={brState} onChange={(e) => setBrState(e.target.value)} />
          <Input label="PIN Code (6 digits)" required value={brPin} onChange={(e) => setBrPin(e.target.value)} placeholder="360005" />
        </div>
      </Modal>

      <Modal
        open={deptModal}
        onClose={() => setDeptModal(false)}
        title="Add Department"
        footer={
          <>
            <Button variant="outline" onClick={() => setDeptModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreateDept}>Save Department</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input label="Department Name" required value={deptName} onChange={(e) => setDeptName(e.target.value)} placeholder="Neurology" />
          <Input label="Code" required value={deptCode} onChange={(e) => setDeptCode(e.target.value)} placeholder="NEURO" />
          <Select
            label="Department Type"
            value={deptType}
            onChange={(e) => setDeptType(e.target.value as DepartmentType)}
            options={[
              { value: 'clinical', label: 'Clinical' },
              { value: 'diagnostic', label: 'Diagnostic' },
              { value: 'support', label: 'Support' },
              { value: 'administrative', label: 'Administrative' },
            ]}
          />
          <Input label="Head of Department" value={deptHead} onChange={(e) => setDeptHead(e.target.value)} placeholder="Dr. Rajeshwari Iyer" />
        </div>
      </Modal>

      <Modal
        open={bedModal}
        onClose={() => setBedModal(false)}
        title="Add Ward Bed"
        footer={
          <>
            <Button variant="outline" onClick={() => setBedModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreateBed}>Save Bed</Button>
          </>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Ward Name" required value={wardName} onChange={(e) => setWardName(e.target.value)} placeholder="Sardar General Ward" />
          <Select
            label="Ward Type"
            value={wardType}
            onChange={(e) => setWardType(e.target.value as WardType)}
            options={[
              { value: 'general', label: 'General Ward' },
              { value: 'semi_private', label: 'Semi-Private' },
              { value: 'private', label: 'Private Room' },
              { value: 'icu', label: 'ICU' },
              { value: 'nicu', label: 'NICU' },
              { value: 'emergency', label: 'Emergency' },
            ]}
          />
          <Input label="Room Number" required value={roomNo} onChange={(e) => setRoomNo(e.target.value)} placeholder="GW-102" />
          <Input label="Unique Bed Code" required value={bedCode} onChange={(e) => setBedCode(e.target.value)} placeholder="AHM-GW-09" />
          <Input label="Daily Tariff (₹)" type="number" required value={bedRateRs} onChange={(e) => setBedRateRs(e.target.value)} />
        </div>
      </Modal>
    </div>
  );
}
