import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarClock, CalendarPlus, FileSpreadsheet, IndianRupee, Plus, Printer, ShieldAlert, Users } from 'lucide-react';
import { api, getDb } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { HrPayrollRun, HrRosterShift } from '../../types/support';
import { Button, Input, Modal, PrintPreview, Select, StatusChip, Textarea } from '../../components/ui';
import { formatINR } from '../../utils/format';

const SAMPLE_CSV = `employeeCode,date,status,hoursWorked
EMP-0001,${new Date().toISOString().slice(0, 10)},present,8
EMP-0002,${new Date().toISOString().slice(0, 10)},present,8
EMP-0003,${new Date().toISOString().slice(0, 10)},half_day,4`;

export function HrPayrollPage() {
  const navigate = useNavigate();
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<'employees' | 'roster' | 'leaves' | 'payroll'>('employees');

  const [empModal, setEmpModal] = useState(false);
  const [rosterModal, setRosterModal] = useState(false);
  const [csvModal, setCsvModal] = useState(false);
  const [printRun, setPrintRun] = useState<HrPayrollRun | null>(null);

  const [eName, setEName] = useState('');
  const [eTitle, setETitle] = useState('Staff Nurse');
  const [eDept, setEDept] = useState('General Medicine');
  const [eMobile, setEMobile] = useState('');
  const [eEmail, setEEmail] = useState('');
  const [eRegisterAsDoctor, setERegisterAsDoctor] = useState(false);
  const [eLinkedUserId, setELinkedUserId] = useState('');
  const [eBasic, setEBasic] = useState('25000');
  const [eRevShare, setERevShare] = useState('0');
  const [eLicType, setELicType] = useState('GNC Nursing Council');
  const [eLicNum, setELicNum] = useState('');
  const [eLicExp, setELicExp] = useState(new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10));

  const [rEmpId, setREmpId] = useState('');
  const [rDate, setRDate] = useState(new Date().toISOString().slice(0, 10));
  const [rShift, setRShift] = useState<HrRosterShift['shiftCode']>('Morning');

  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [payMonth, setPayMonth] = useState(new Date().toISOString().slice(0, 7));

  if (!session) return null;
  const db = getDb();
  const ws = api.hrPayroll.getWorkspace(session);
  const hosp = db.hospitals.find((h) => h.id === session.hospitalId);
  const branchDepts = db.departments.filter(
    (d) =>
      d.tenantId === session.tenantId &&
      d.branchId === session.branchId &&
      d.isActive &&
      d.deletedAt === null
  );
  const linkedUserIds = new Set(
    db.hrEmployees
      .filter((e) => e.tenantId === session.tenantId && e.deletedAt === null && e.linkedUserId)
      .map((e) => e.linkedUserId!)
  );
  const unlinkedTenantUsers = db.users.filter(
    (u) =>
      u.tenantId === session.tenantId &&
      !u.isSuperAdmin &&
      u.deletedAt === null &&
      u.isActive &&
      !linkedUserIds.has(u.id)
  );
  const blockedStaff = ws.employees.filter((e) => e.licenceCompliance.status === 'expired_blocked');

  const runAction = (fn: () => void, title: string) => {
    try {
      fn();
      pushToast({ variant: 'success', title });
      setTick((n) => n + 1);
    } catch (err) {
      pushToast({ variant: 'error', title: 'HR / Payroll Action Blocked', message: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div key={tick} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D] flex items-center gap-2">
            <Users className="h-5 w-5 text-indigo-600" />
            HR, Credential Compliance, Rosters &amp; Payroll
          </h1>
          <p className="text-xs text-slate-600">
            Staff licence expiry blocking, shift rosters, CSV attendance import, statutory payroll (EPF/ESIC/PT/TDS) &amp; doctor revenue share
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can('hr_payroll.update') && (
            <Button variant="outline" leftIcon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => setCsvModal(true)}>
              Import Attendance CSV
            </Button>
          )}
          {can('hr_payroll.create') && (
            <>
              <Button
                variant="outline"
                leftIcon={<CalendarClock className="h-4 w-4" />}
                onClick={() => {
                  setREmpId(ws.employees[0]?.id ?? '');
                  setRosterModal(true);
                }}
              >
                Schedule Roster
              </Button>
              <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setEmpModal(true)}>
                Add Employee
              </Button>
            </>
          )}
        </div>
      </div>

      {blockedStaff.length > 0 && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-950 flex items-center gap-2.5">
          <ShieldAlert className="h-4 w-4 text-red-600 shrink-0" />
          <span>
            <strong>Expired Licence Scheduling Lock:</strong> {blockedStaff.map((s) => `${s.fullName} (${s.employeeCode})`).join(', ')} exceeded grace period and cannot be scheduled until licence renewal.
          </span>
        </div>
      )}

      <div className="flex gap-2 border-b border-slate-200">
        {(['employees', 'roster', 'leaves', 'payroll'] as const).map((tKey) => (
          <button
            key={tKey}
            type="button"
            onClick={() => setTab(tKey)}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 cursor-pointer capitalize ${
              tab === tKey ? 'border-[#020B2D] text-[#020B2D]' : 'border-transparent text-slate-500'
            }`}
          >
            {tKey === 'employees'
              ? `Employees & Licences (${ws.employees.length})`
              : tKey === 'roster'
              ? `Rosters (${ws.rosters.length}) / Att (${ws.attendance.length})`
              : tKey === 'leaves'
              ? `Leave Requests (${ws.leaves.length})`
              : `Payroll Runs (${ws.payrollRuns.length})`}
          </button>
        ))}
      </div>

      {tab === 'employees' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Emp Code</th>
                <th className="p-3">Employee &amp; Role</th>
                <th className="p-3">Compensation</th>
                <th className="p-3">Licence / Credential</th>
                <th className="p-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.employees.map((e) => (
                <tr key={e.id} className={e.licenceCompliance.status === 'expired_blocked' ? 'bg-red-50/50' : ''}>
                  <td className="p-3 font-mono font-semibold">
                    <div>{e.employeeCode}</div>
                    <div className="mt-1">
                      <StatusChip
                        tone={e.status === 'active' ? 'green' : e.status === 'on_leave' ? 'amber' : 'red'}
                        label={e.status}
                      />
                    </div>
                  </td>
                  <td className="p-3">
                    <div className="font-medium text-[#020B2D] flex flex-wrap items-center gap-1.5">
                      <span>{e.fullName}</span>
                      {e.isDoctor && (
                        <StatusChip
                          tone={e.opdScheduleId && e.opdScheduleActive ? 'blue' : 'amber'}
                          label={
                            e.opdScheduleId
                              ? e.opdScheduleActive
                                ? 'OPD Scheduled'
                                : 'OPD Paused'
                              : 'Doctor · No OPD Schedule'
                          }
                        />
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {e.roleTitle} · {e.department} · {e.email}
                    </div>
                  </td>
                  <td className="p-3 font-mono text-[11px]">
                    Basic: {formatINR(e.basicSalaryPaise)}
                    {e.revenueSharePercent > 0 && <div className="text-emerald-700">Rev Share: {e.revenueSharePercent}%</div>}
                  </td>
                  <td className="p-3 space-y-1">
                    <div className="text-[11px]">{e.licenceType ?? 'N/A'} ({e.licenceNumber ?? '-'})</div>
                    <StatusChip
                      tone={
                        e.licenceCompliance.status === 'valid' || e.licenceCompliance.status === 'not_required'
                          ? 'green'
                          : e.licenceCompliance.status === 'grace_period'
                          ? 'amber'
                          : 'red'
                      }
                      label={`${e.licenceCompliance.status} (${e.licenceExpiryDate ?? 'none'})`}
                    />
                  </td>
                  <td className="p-3 text-right space-x-1.5">
                    {e.isDoctor && !e.opdScheduleId && can('appointments.approve') && (
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<CalendarPlus className="h-3.5 w-3.5" />}
                        onClick={() => navigate('/opd/schedules')}
                      >
                        OPD Schedule
                      </Button>
                    )}
                    {can('hr_payroll.update') && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          runAction(
                            () =>
                              api.hrPayroll.updateEmployeeStatus(
                                session,
                                e.id,
                                e.status === 'active' ? 'inactive' : 'active'
                              ),
                            `${e.fullName} marked ${e.status === 'active' ? 'inactive' : 'active'}`
                          )
                        }
                      >
                        {e.status === 'active' ? 'Deactivate' : 'Activate'}
                      </Button>
                    )}
                    {can('hr_payroll.update') && e.licenceCompliance.status === 'expired_blocked' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          runAction(
                            () =>
                              api.hrPayroll.renewLicence(
                                session,
                                e.id,
                                new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
                              ),
                            'Licence renewed for 1 year'
                          )
                        }
                      >
                        Renew Licence
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'roster' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-[#020B2D]">
              Shift Roster ({ws.rosters.length})
            </div>
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr className="border-b border-slate-200 text-left">
                  <th className="p-2.5">Date</th>
                  <th className="p-2.5">Staff</th>
                  <th className="p-2.5">Shift</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ws.rosters.map((r) => (
                  <tr key={r.id}>
                    <td className="p-2.5 font-mono">{r.shiftDate}</td>
                    <td className="p-2.5">{r.employeeName} ({r.employeeCode})</td>
                    <td className="p-2.5"><StatusChip tone="blue" label={r.shiftCode} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-bold text-[#020B2D]">
              Imported Attendance ({ws.attendance.length})
            </div>
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr className="border-b border-slate-200 text-left">
                  <th className="p-2.5">Date</th>
                  <th className="p-2.5">Staff</th>
                  <th className="p-2.5">Status / Hours</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ws.attendance.length === 0 ? (
                  <tr><td colSpan={3} className="p-4 text-slate-500">No CSV attendance imported yet.</td></tr>
                ) : (
                  ws.attendance.map((a) => (
                    <tr key={a.id}>
                      <td className="p-2.5 font-mono">{a.date}</td>
                      <td className="p-2.5">{a.employeeName}</td>
                      <td className="p-2.5 font-mono">{a.status} ({a.hoursWorked}h)</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'leaves' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200 text-left">
                <th className="p-3">Employee</th>
                <th className="p-3">Type &amp; Dates</th>
                <th className="p-3">Reason</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ws.leaves.map((l) => (
                <tr key={l.id}>
                  <td className="p-3 font-medium">{l.employeeName}</td>
                  <td className="p-3 font-mono">{l.leaveType}: {l.fromDate} &rarr; {l.toDate} ({l.days}d)</td>
                  <td className="p-3">{l.reason}</td>
                  <td className="p-3"><StatusChip tone={l.status === 'approved' ? 'green' : l.status === 'rejected' ? 'red' : 'amber'} label={l.status} /></td>
                  <td className="p-3 text-right space-x-1.5">
                    {can('hr_payroll.approve') && l.status === 'pending' && (
                      <>
                        <Button size="sm" variant="primary" onClick={() => runAction(() => api.hrPayroll.decideLeave(session, l.id, true), 'Leave approved')}>
                          Approve
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => runAction(() => api.hrPayroll.decideLeave(session, l.id, false), 'Leave rejected')}>
                          Reject
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'payroll' && (
        <div className="space-y-4">
          {can('hr_payroll.create') && (
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
              <Input label="Payroll Month (YYYY-MM)" value={payMonth} onChange={(e) => setPayMonth(e.target.value)} />
              <Button
                variant="primary"
                leftIcon={<IndianRupee className="h-4 w-4" />}
                onClick={() => runAction(() => api.hrPayroll.runPayroll(session, payMonth), `Generated payroll for ${payMonth}`)}
              >
                Run Statutory Payroll
              </Button>
            </div>
          )}

          {ws.payrollRuns.map((run) => (
            <div key={run.id} className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
                <div>
                  <span className="font-mono font-bold text-[#020B2D]">{run.runNumber}</span> · Month: <strong>{run.month}</strong> · Net: <strong>{formatINR(run.totalNetPaise)}</strong>
                </div>
                <div className="flex items-center gap-2">
                  <StatusChip tone={run.status === 'paid' ? 'green' : run.status === 'approved' ? 'blue' : 'amber'} label={run.status} />
                  {can('hr_payroll.approve') && run.status === 'draft' && (
                    <Button size="sm" variant="primary" onClick={() => runAction(() => api.hrPayroll.approveOrPayPayroll(session, run.id, 'approve'), 'Payroll approved')}>
                      Approve Run
                    </Button>
                  )}
                  {can('hr_payroll.approve') && run.status === 'approved' && (
                    <Button size="sm" variant="primary" onClick={() => runAction(() => api.hrPayroll.approveOrPayPayroll(session, run.id, 'pay'), 'Payroll marked paid')}>
                      Mark Paid
                    </Button>
                  )}
                  <Button size="sm" variant="outline" leftIcon={<Printer className="h-3.5 w-3.5" />} onClick={() => setPrintRun(run)}>
                    Payslip Sheet
                  </Button>
                </div>
              </div>
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-600">
                  <tr className="border-b border-slate-200 text-left">
                    <th className="p-2.5">Employee</th>
                    <th className="p-2.5">Days / LOP</th>
                    <th className="p-2.5">Fixed Gross</th>
                    <th className="p-2.5">Doc Rev Share</th>
                    <th className="p-2.5">EPF / ESIC / PT / TDS</th>
                    <th className="p-2.5 text-right">Net Pay</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {run.lines.map((l) => (
                    <tr key={l.employeeId}>
                      <td className="p-2.5 font-medium">{l.employeeName} ({l.employeeCode})</td>
                      <td className="p-2.5 font-mono">{l.daysPresent}d / {l.lopDays} LOP</td>
                      <td className="p-2.5 font-mono">{formatINR(l.basicPaise + l.hraPaise + l.allowancesPaise)}</td>
                      <td className="p-2.5 font-mono text-emerald-700">{formatINR(l.revenueSharePaise)}</td>
                      <td className="p-2.5 font-mono text-[11px]">
                        {formatINR(l.epfPaise)} / {formatINR(l.esicPaise)} / {formatINR(l.professionalTaxPaise)} / {formatINR(l.tdsPaise)}
                      </td>
                      <td className="p-2.5 font-mono font-bold text-right text-[#020B2D]">{formatINR(l.netPayPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      <Modal open={empModal} onClose={() => setEmpModal(false)} title="Add Employee & Credential" maxWidthClass="max-w-xl">
        <div className="space-y-3">
          {(can('users.create') || can('users.update')) && (
            <label className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
              <input
                type="checkbox"
                checked={eRegisterAsDoctor}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setERegisterAsDoctor(checked);
                  if (checked) {
                    if (eTitle === 'Staff Nurse') setETitle('Consultant Specialist');
                    if (eLicType === 'GNC Nursing Council') setELicType('NMC / State Medical Council');
                    if (eRevShare === '0') setERevShare('15');
                    if (eBasic === '25000') setEBasic('120000');
                  }
                }}
              />
              <span>Register / Link as Clinical Doctor (enables Doctor role &amp; OPD Schedule setup)</span>
            </label>
          )}

          {unlinkedTenantUsers.length > 0 && (
            <Select
              label="Link to Existing Staff User (Optional)"
              placeholderOption="Create new login (or leave unlinked for non-login HR staff)"
              value={eLinkedUserId}
              onChange={(e) => {
                const uid = e.target.value;
                setELinkedUserId(uid);
                const u = unlinkedTenantUsers.find((usr) => usr.id === uid);
                if (u) {
                  setEName(u.fullName);
                  setEEmail(u.email);
                  setEMobile(u.mobile);
                  setETitle(u.designation);
                  if (u.departmentName) setEDept(u.departmentName);
                }
              }}
              options={unlinkedTenantUsers.map((u) => ({
                value: u.id,
                label: `${u.fullName} (${u.email})`,
              }))}
            />
          )}

          <div className="grid grid-cols-2 gap-3">
            <Input label="Full Name" required value={eName} onChange={(e) => setEName(e.target.value)} placeholder="Dr. Arjun Deshpande" />
            <Input label="Designation" required value={eTitle} onChange={(e) => setETitle(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Work Email" type="email" required value={eEmail} onChange={(e) => setEEmail(e.target.value)} placeholder="doctor@arogyacare.in" />
            <Input label="10-Digit Mobile" required value={eMobile} onChange={(e) => setEMobile(e.target.value)} placeholder="9825012345" />
          </div>
          <div className="grid grid-cols-3 gap-3">
            {branchDepts.length > 0 ? (
              <Select
                label="Department"
                value={eDept}
                onChange={(e) => setEDept(e.target.value)}
                options={branchDepts.map((d) => ({ value: d.name, label: d.name }))}
              />
            ) : (
              <Input label="Department" value={eDept} onChange={(e) => setEDept(e.target.value)} />
            )}
            <Input label="Basic Salary (₹)" type="number" value={eBasic} onChange={(e) => setEBasic(e.target.value)} />
            <Input label="Doctor Rev Share %" type="number" value={eRevShare} onChange={(e) => setERevShare(e.target.value)} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Input label="Licence Type" value={eLicType} onChange={(e) => setELicType(e.target.value)} />
            <Input label="Licence Number" value={eLicNum} onChange={(e) => setELicNum(e.target.value)} placeholder="GMC-12345" />
            <Input label="Licence Expiry Date" type="date" value={eLicExp} onChange={(e) => setELicExp(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setEmpModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  const basicPaise = Math.round(Number(eBasic) * 100);
                  api.hrPayroll.addEmployee(session, {
                    fullName: eName,
                    roleTitle: eTitle,
                    department: eDept,
                    mobile: eMobile,
                    email: eEmail,
                    branchId: session.branchId,
                    linkedUserId: eLinkedUserId || undefined,
                    registerAsDoctor: eRegisterAsDoctor,
                    basicSalaryPaise: basicPaise,
                    hraPaise: Math.round(basicPaise * 0.35),
                    allowancesPaise: 300000,
                    pfApplicable: true,
                    esicApplicable: basicPaise <= 2100000,
                    professionalTaxPaise: 20000,
                    revenueSharePercent: Number(eRevShare),
                    licenceType: eLicType,
                    licenceNumber: eLicNum.trim() || `LIC-${Date.now().toString().slice(-4)}`,
                    licenceExpiryDate: eLicExp,
                  });
                  setEmpModal(false);
                  setEName('');
                  setEEmail('');
                  setEMobile('');
                  setELinkedUserId('');
                  setELicNum('');
                  setERegisterAsDoctor(false);
                }, eRegisterAsDoctor ? 'Doctor registered & linked to Users/HR' : 'Employee added')
              }
            >
              {eRegisterAsDoctor ? 'Save & Link Doctor' : 'Save Employee'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={rosterModal} onClose={() => setRosterModal(false)} title="Schedule Shift Roster">
        <div className="space-y-3">
          <Select label="Employee" value={rEmpId} onChange={(e) => setREmpId(e.target.value)}>
            {ws.employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.employeeCode} — {e.fullName} ({e.licenceCompliance.status})
              </option>
            ))}
          </Select>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Shift Date" type="date" value={rDate} onChange={(e) => setRDate(e.target.value)} />
            <Select label="Shift" value={rShift} onChange={(e) => setRShift(e.target.value as HrRosterShift['shiftCode'])}>
              <option value="Morning">Morning (07:00-15:00)</option>
              <option value="Evening">Evening (15:00-23:00)</option>
              <option value="Night">Night (23:00-07:00)</option>
              <option value="On-Call">On-Call</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setRosterModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  api.hrPayroll.scheduleShift(session, { employeeId: rEmpId, shiftDate: rDate, shiftCode: rShift });
                  setRosterModal(false);
                }, 'Shift scheduled')
              }
            >
              Assign Shift
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={csvModal} onClose={() => setCsvModal(false)} title="Import Biometric / Duty Attendance (CSV)">
        <div className="space-y-3">
          <Textarea
            label="CSV Rows (employeeCode,YYYY-MM-DD,status,hoursWorked)"
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCsvModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                runAction(() => {
                  const res = api.hrPayroll.importAttendanceCsv(session, csvText);
                  setCsvModal(false);
                  if (res.skippedLines.length > 0) {
                    pushToast({ variant: 'info', title: `Skipped ${res.skippedLines.length} invalid row(s)` });
                  }
                }, 'Attendance CSV imported')
              }
            >
              Import CSV
            </Button>
          </div>
        </div>
      </Modal>

      <PrintPreview
        open={Boolean(printRun)}
        onClose={() => setPrintRun(null)}
        title={`Payroll Register — ${printRun?.runNumber ?? ''}`}
        letterhead={hosp?.letterhead}
      >
        {printRun && (
          <div className="space-y-3 text-xs">
            <h3 className="text-sm font-bold border-b pb-1">
              Statutory Payroll &amp; Doctor Revenue Share Register ({printRun.month})
            </h3>
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b text-left">
                  <th className="py-1">Employee</th>
                  <th className="py-1">Gross</th>
                  <th className="py-1">Rev Share</th>
                  <th className="py-1">Deductions</th>
                  <th className="py-1 text-right">Net Pay</th>
                </tr>
              </thead>
              <tbody>
                {printRun.lines.map((l) => (
                  <tr key={l.employeeId} className="border-b border-slate-100">
                    <td className="py-1">{l.employeeName}</td>
                    <td className="py-1 font-mono">{formatINR(l.grossPaise)}</td>
                    <td className="py-1 font-mono">{formatINR(l.revenueSharePaise)}</td>
                    <td className="py-1 font-mono">{formatINR(l.epfPaise + l.esicPaise + l.professionalTaxPaise + l.tdsPaise)}</td>
                    <td className="py-1 font-mono font-bold text-right">{formatINR(l.netPayPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PrintPreview>
    </div>
  );
}
