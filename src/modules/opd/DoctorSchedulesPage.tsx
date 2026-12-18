import { useMemo, useState } from 'react';
import { CalendarOff, CalendarPlus, Plus, Save, Trash2, UserPlus } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { DayOfWeek, DoctorSchedule, ScheduleSession } from '../../types/opd';
import { Button, DatePicker, Input, Modal, Select, StatusChip } from '../../components/ui';
import { formatINR } from '../../utils/format';

const ALL_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DEFAULT_SESSIONS: ScheduleSession[] = [
  { label: 'Morning OPD', startTime: '09:30', endTime: '13:00' },
  { label: 'Evening OPD', startTime: '16:30', endTime: '19:00' },
];

export function DoctorSchedulesPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);

  // Leave modal state
  const [leaveModal, setLeaveModal] = useState(false);
  const [lvDoctorId, setLvDoctorId] = useState('');
  const [lvDate, setLvDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [lvKind, setLvKind] = useState<'leave' | 'holiday'>('leave');
  const [lvReason, setLvReason] = useState('');

  // Create OPD Schedule modal state
  const [createSchModal, setCreateSchModal] = useState(false);
  const [schDoctorId, setSchDoctorId] = useState('');
  const [schBranchId, setSchBranchId] = useState('');
  const [schDept, setSchDept] = useState('');
  const [schRoom, setSchRoom] = useState('OPD-6');
  const [schServiceId, setSchServiceId] = useState('');
  const [schDays, setSchDays] = useState<DayOfWeek[]>(DEFAULT_DAYS);
  const [schSessions, setSchSessions] = useState<ScheduleSession[]>(DEFAULT_SESSIONS);
  const [schSlotLen, setSchSlotLen] = useState('15');
  const [schOverbook, setSchOverbook] = useState('1');
  const [schFreeDays, setSchFreeDays] = useState('7');

  // Unified Doctor Registration modal state
  const [regModal, setRegModal] = useState(false);
  const [regMode, setRegMode] = useState<'new' | 'link'>('new');
  const [regExistingUserId, setRegExistingUserId] = useState('');
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regMobile, setRegMobile] = useState('');
  const [regDesignation, setRegDesignation] = useState('Consultant Specialist');
  const [regBranchId, setRegBranchId] = useState('');
  const [regDept, setRegDept] = useState('');
  const [regLicType, setRegLicType] = useState('NMC / State Medical Council');
  const [regLicNum, setRegLicNum] = useState('');
  const [regLicExp, setRegLicExp] = useState(
    () => new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
  );
  const [regOpenScheduleNext, setRegOpenScheduleNext] = useState(true);

  const { schedules, leaves, registeredDoctors, formOptions, nonDoctorUsers } = useMemo(() => {
    void tick;
    if (!session) {
      return {
        schedules: [],
        leaves: [],
        registeredDoctors: [],
        formOptions: { branches: [], departments: [], consultationServices: [] },
        nonDoctorUsers: [],
      };
    }
    const docs = api.opd.getRegisteredDoctors(session, { includeInactive: true });
    const docIds = new Set(docs.map((d) => d.doctorId));
    const users = can('users.view')
      ? api.admin
          .getUsersWithMemberships(session)
          .filter((u) => u.user.isActive && !docIds.has(u.user.id))
      : [];
    return {
      schedules: api.opd.getSchedules(session),
      leaves: api.opd.listLeaves(session),
      registeredDoctors: docs,
      formOptions: api.opd.getScheduleFormOptions(session),
      nonDoctorUsers: users,
    };
  }, [session, tick, can]);

  if (!session) return null;

  const activeDoctors = registeredDoctors.filter((d) => d.isActive);
  const unscheduledActiveDoctors = activeDoctors.filter((d) => !d.hasSchedule);

  const openCreateScheduleModal = (preselectedDoctorId?: string) => {
    const candidateDoc =
      activeDoctors.find((d) => d.doctorId === preselectedDoctorId) ??
      unscheduledActiveDoctors[0] ??
      activeDoctors[0];
    const branchId = candidateDoc?.branchId || formOptions.branches[0]?.id || session.branchId;
    const branchDepts = formOptions.departments.filter((d) => d.branchId === branchId);
    const deptName =
      candidateDoc?.departmentName || branchDepts[0]?.name || 'General Medicine';
    const matchingSrv =
      formOptions.consultationServices.find(
        (s) => s.departmentName.toLowerCase() === deptName.toLowerCase()
      ) ?? formOptions.consultationServices[0];

    setSchDoctorId(candidateDoc?.doctorId ?? '');
    setSchBranchId(branchId);
    setSchDept(deptName);
    setSchRoom(`OPD-${schedules.length + 1}`);
    setSchServiceId(matchingSrv?.id ?? '');
    setSchDays(DEFAULT_DAYS);
    setSchSessions(DEFAULT_SESSIONS.map((s) => ({ ...s })));
    setSchSlotLen('15');
    setSchOverbook('1');
    setSchFreeDays('7');
    setCreateSchModal(true);
  };

  const openRegisterDoctorModal = () => {
    const branchId = session.branchId || formOptions.branches[0]?.id || '';
    const branchDepts = formOptions.departments.filter((d) => d.branchId === branchId);
    setRegMode('new');
    setRegExistingUserId(nonDoctorUsers[0]?.user.id ?? '');
    setRegName('');
    setRegEmail('');
    setRegMobile('');
    setRegDesignation('Consultant Specialist');
    setRegBranchId(branchId);
    setRegDept(branchDepts[0]?.name ?? 'General Medicine');
    setRegLicType('NMC / State Medical Council');
    setRegLicNum('');
    setRegOpenScheduleNext(true);
    setRegModal(true);
  };

  const handleDoctorSelectionInSchedule = (doctorId: string) => {
    setSchDoctorId(doctorId);
    const doc = activeDoctors.find((d) => d.doctorId === doctorId);
    if (!doc) return;
    const targetBranch =
      doc.allowedBranchIds.includes(schBranchId) ? schBranchId : doc.branchId || session.branchId;
    setSchBranchId(targetBranch);
    setSchDept(doc.departmentName);
    const matchingSrv =
      formOptions.consultationServices.find(
        (s) => s.departmentName.toLowerCase() === doc.departmentName.toLowerCase()
      ) ?? formOptions.consultationServices[0];
    if (matchingSrv) setSchServiceId(matchingSrv.id);
  };

  const handleCreateScheduleSubmit = () => {
    if (!schDoctorId || !schBranchId || !schDept || !schServiceId) {
      pushToast({
        variant: 'error',
        title: 'Complete Required Fields',
        message: 'Select doctor, branch, department, and consultation service.',
      });
      return;
    }
    try {
      const created = api.opd.createSchedule(session, {
        doctorId: schDoctorId,
        branchId: schBranchId,
        departmentName: schDept,
        roomNumber: schRoom,
        workingDays: schDays,
        sessions: schSessions,
        slotLengthMinutes: Number(schSlotLen) || 15,
        overbookLimit: Number(schOverbook) || 0,
        followUpFreeDays: Number(schFreeDays) || 0,
        consultationServiceId: schServiceId,
        isActive: true,
      });
      setCreateSchModal(false);
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: `OPD schedule created for ${created.doctorName}`,
        message: `${created.departmentName} · Room ${created.roomNumber} · Now bookable in OPD`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Cannot Create Schedule',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  const handleRegisterDoctorSubmit = () => {
    try {
      const res = api.admin.registerDoctor(session, {
        existingUserId: regMode === 'link' ? regExistingUserId : undefined,
        fullName: regMode === 'new' ? regName : undefined,
        email: regMode === 'new' ? regEmail : undefined,
        mobile: regMode === 'new' ? regMobile : undefined,
        designation: regDesignation,
        departmentName: regDept,
        branchId: regBranchId,
        allowedBranchIds: [regBranchId],
        licenceType: regLicType,
        licenceNumber: regLicNum || undefined,
        licenceExpiryDate: regLicExp || undefined,
        createHrProfile: true,
      });
      setRegModal(false);
      setTick((x) => x + 1);
      pushToast({
        variant: 'success',
        title: `Registered ${res.user.fullName}`,
        message: `Linked to Users & HR (${res.hrEmployee?.employeeCode ?? 'Active'})`,
      });
      if (regOpenScheduleNext) {
        // Open Create Schedule pre-populated with newly registered doctor
        const deptName = res.user.departmentName || regDept;
        const matchingSrv =
          formOptions.consultationServices.find(
            (s) => s.departmentName.toLowerCase() === deptName.toLowerCase()
          ) ?? formOptions.consultationServices[0];
        setSchDoctorId(res.user.id);
        setSchBranchId(regBranchId);
        setSchDept(deptName);
        setSchRoom(`OPD-${schedules.length + 1}`);
        setSchServiceId(matchingSrv?.id ?? '');
        setSchDays(DEFAULT_DAYS);
        setSchSessions(DEFAULT_SESSIONS.map((s) => ({ ...s })));
        setSchSlotLen('15');
        setSchOverbook('1');
        setSchFreeDays('7');
        setCreateSchModal(true);
      }
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Doctor Registration Blocked',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  const handleAddLeave = () => {
    const selectedDocId = lvDoctorId || activeDoctors[0]?.doctorId || schedules[0]?.doctorId || '';
    const docRecord =
      registeredDoctors.find((d) => d.doctorId === selectedDocId) ??
      schedules.find((s) => s.doctorId === selectedDocId);
    if (!docRecord) return;
    const doctorName = 'fullName' in docRecord ? docRecord.fullName : docRecord.doctorName;
    try {
      api.opd.addLeave(session, {
        doctorId: docRecord.doctorId,
        doctorName,
        date: lvDate,
        kind: lvKind,
        reason: lvReason,
      });
      setLeaveModal(false);
      setLvReason('');
      setTick((x) => x + 1);
      pushToast({ variant: 'success', title: `${lvKind} saved for ${lvDate}` });
    } catch (err) {
      pushToast({ variant: 'error', title: 'Error', message: err instanceof Error ? err.message : '' });
    }
  };

  const schBranchDepts = formOptions.departments.filter((d) => d.branchId === schBranchId);
  const regBranchDepts = formOptions.departments.filter((d) => d.branchId === regBranchId);
  const selectedCreateDoctor = activeDoctors.find((d) => d.doctorId === schDoctorId);
  const leaveDoctorOptions = activeDoctors.length > 0
    ? activeDoctors.map((d) => ({
        value: d.doctorId,
        label: `${d.fullName} (${d.departmentName}${d.hasSchedule ? '' : ' · No OPD Schedule'})`,
      }))
    : schedules.map((s) => ({ value: s.doctorId, label: s.doctorName }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#020B2D]">Doctor Schedules, Leaves &amp; Follow-up Rules</h1>
          <p className="text-xs text-slate-600">
            Configure OPD sessions, branch/department assignment, slot length, overbook limit, and follow-up free window days per doctor.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {can('users.create') && can('appointments.approve') && (
            <Button
              variant="outline"
              leftIcon={<UserPlus className="h-4 w-4" />}
              onClick={openRegisterDoctorModal}
            >
              Register Doctor
            </Button>
          )}
          {can('appointments.approve') && (
            <Button
              variant="primary"
              leftIcon={<CalendarPlus className="h-4 w-4" />}
              onClick={() => openCreateScheduleModal()}
            >
              Create Doctor Schedule
            </Button>
          )}
          {can('appointments.update') && (
            <Button
              variant="secondary"
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => {
                setLvDoctorId(activeDoctors[0]?.doctorId ?? schedules[0]?.doctorId ?? '');
                setLeaveModal(true);
              }}
            >
              Add Leave / Holiday
            </Button>
          )}
        </div>
      </div>

      {can('appointments.approve') && unscheduledActiveDoctors.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-amber-950">
            <strong>{unscheduledActiveDoctors.length} active registered doctor(s) have no OPD schedule yet:</strong>{' '}
            {unscheduledActiveDoctors.map((d) => `${d.fullName} (${d.departmentName})`).join(', ')}.
            Create a schedule to make them bookable in OPD Appointments.
          </div>
          <Button
            size="sm"
            variant="primary"
            leftIcon={<CalendarPlus className="h-3.5 w-3.5" />}
            onClick={() => openCreateScheduleModal(unscheduledActiveDoctors[0].doctorId)}
          >
            Configure {unscheduledActiveDoctors[0].fullName}
          </Button>
        </div>
      )}

      <div className="space-y-4">
        {schedules.map((sch) => {
          const docMeta = registeredDoctors.find((d) => d.doctorId === sch.doctorId);
          const branchName =
            formOptions.branches.find((b) => b.id === sch.branchId)?.name ?? sch.branchId;
          const srv = formOptions.consultationServices.find(
            (s) => s.id === sch.consultationServiceId
          );
          return (
            <ScheduleCard
              key={`${sch.id}-${sch.version}`}
              schedule={sch}
              branchName={branchName}
              serviceName={srv ? `${srv.name} (${formatINR(srv.cashPricePaise)})` : sch.consultationServiceId}
              doctorIsActive={docMeta ? docMeta.isActive : true}
              departments={formOptions.departments.filter((d) => d.branchId === sch.branchId)}
              consultationServices={formOptions.consultationServices}
              canEdit={can('appointments.update')}
              canAdminEdit={can('appointments.approve')}
              onSave={(patch) => {
                try {
                  api.opd.saveSchedule(session, sch.id, patch);
                  setTick((x) => x + 1);
                  pushToast({ variant: 'success', title: `Updated ${sch.doctorName} schedule` });
                } catch (err) {
                  pushToast({
                    variant: 'error',
                    title: 'Schedule Update Blocked',
                    message: err instanceof Error ? err.message : '',
                  });
                }
              }}
            />
          );
        })}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold text-[#020B2D]">
          <CalendarOff className="h-4 w-4" />
          <span>Scheduled Doctor Leaves &amp; Holidays</span>
        </div>
        {leaves.length === 0 ? (
          <p className="text-xs text-slate-500">No upcoming leaves or holidays recorded.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {leaves.map((l) => (
              <div key={l.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-mono font-bold text-[#020B2D]">{l.date}</span> ·{' '}
                  <strong>{l.doctorName}</strong> — {l.reason}
                </div>
                <StatusChip tone={l.kind === 'holiday' ? 'blue' : 'amber'} label={l.kind} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Doctor OPD Schedule Modal */}
      <Modal
        open={createSchModal}
        onClose={() => setCreateSchModal(false)}
        title="Create Doctor OPD Schedule"
        subtitle="Configure doctor, branch, department, sessions, slot rules, and consultation service"
        maxWidthClass="max-w-2xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateSchModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreateScheduleSubmit}>Create Schedule</Button>
          </>
        }
      >
        <div className="space-y-4">
          {activeDoctors.length === 0 ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
              No active registered doctors found. Register a doctor first via "Register Doctor" or HR &amp; Payroll.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Select
                  label="Registered Doctor"
                  required
                  value={schDoctorId}
                  onChange={(e) => handleDoctorSelectionInSchedule(e.target.value)}
                  options={activeDoctors.map((d) => ({
                    value: d.doctorId,
                    label: `${d.fullName} — ${d.departmentName}${d.hasSchedule ? ' (Scheduled)' : ' (Unscheduled)'}`,
                  }))}
                />
                <Select
                  label="Hospital Branch"
                  required
                  value={schBranchId}
                  onChange={(e) => {
                    const nextBr = e.target.value;
                    setSchBranchId(nextBr);
                    const nextDepts = formOptions.departments.filter((d) => d.branchId === nextBr);
                    if (nextDepts.length > 0 && !nextDepts.some((d) => d.name === schDept)) {
                      setSchDept(nextDepts[0].name);
                    }
                  }}
                  options={formOptions.branches
                    .filter(
                      (b) =>
                        !selectedCreateDoctor ||
                        selectedCreateDoctor.allowedBranchIds.length === 0 ||
                        selectedCreateDoctor.allowedBranchIds.includes(b.id)
                    )
                    .map((b) => ({ value: b.id, label: `${b.name} (${b.code})` }))}
                />
                <Select
                  label="Department"
                  required
                  value={schDept}
                  onChange={(e) => {
                    const nextDept = e.target.value;
                    setSchDept(nextDept);
                    const matchedSrv = formOptions.consultationServices.find(
                      (s) => s.departmentName.toLowerCase() === nextDept.toLowerCase()
                    );
                    if (matchedSrv) setSchServiceId(matchedSrv.id);
                  }}
                  options={
                    schBranchDepts.length > 0
                      ? schBranchDepts.map((d) => ({ value: d.name, label: d.name }))
                      : [{ value: schDept || 'General Medicine', label: schDept || 'General Medicine' }]
                  }
                />
                <Input
                  label="Consultation Room"
                  required
                  value={schRoom}
                  onChange={(e) => setSchRoom(e.target.value)}
                  placeholder="e.g. OPD-6"
                />
              </div>

              <Select
                label="Consultation Service (Tariff Linked)"
                required
                value={schServiceId}
                onChange={(e) => setSchServiceId(e.target.value)}
                options={formOptions.consultationServices.map((s) => ({
                  value: s.id,
                  label: `${s.name} — ${formatINR(s.cashPricePaise)} (${s.code})`,
                }))}
              />

              <div>
                <div className="text-xs font-semibold text-[#020B2D] mb-1.5">Working Days *</div>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_DAYS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() =>
                        setSchDays((prev) =>
                          prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]
                        )
                      }
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold border cursor-pointer ${
                        schDays.includes(d)
                          ? 'bg-[#020B2D] text-white border-[#020B2D]'
                          : 'bg-white text-slate-500 border-slate-200'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#020B2D]">OPD Sessions *</span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setSchSessions((prev) => [
                        ...prev,
                        { label: `Session ${prev.length + 1}`, startTime: '14:00', endTime: '17:00' },
                      ])
                    }
                  >
                    + Add Session
                  </Button>
                </div>
                {schSessions.map((sess, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                    <div className="col-span-5">
                      <Input
                        label={idx === 0 ? 'Label' : undefined}
                        value={sess.label}
                        onChange={(e) =>
                          setSchSessions((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, label: e.target.value } : row))
                          )
                        }
                      />
                    </div>
                    <div className="col-span-3">
                      <Input
                        label={idx === 0 ? 'Start' : undefined}
                        type="time"
                        value={sess.startTime}
                        onChange={(e) =>
                          setSchSessions((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, startTime: e.target.value } : row))
                          )
                        }
                      />
                    </div>
                    <div className="col-span-3">
                      <Input
                        label={idx === 0 ? 'End' : undefined}
                        type="time"
                        value={sess.endTime}
                        onChange={(e) =>
                          setSchSessions((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, endTime: e.target.value } : row))
                          )
                        }
                      />
                    </div>
                    <div className="col-span-1">
                      {schSessions.length > 1 && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setSchSessions((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label="Remove session"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-red-600" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-3">
                <Input
                  label="Slot Duration (min)"
                  type="number"
                  min={5}
                  max={120}
                  value={schSlotLen}
                  onChange={(e) => setSchSlotLen(e.target.value)}
                />
                <Input
                  label="Overbooking Limit"
                  type="number"
                  min={0}
                  max={10}
                  value={schOverbook}
                  onChange={(e) => setSchOverbook(e.target.value)}
                />
                <Input
                  label="Follow-up Free Days"
                  type="number"
                  min={0}
                  max={90}
                  value={schFreeDays}
                  onChange={(e) => setSchFreeDays(e.target.value)}
                />
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* Unified Register Doctor Modal */}
      <Modal
        open={regModal}
        onClose={() => setRegModal(false)}
        title="Register & Link Clinical Doctor"
        subtitle="Creates or links canonical User account, Doctor role membership, and HR Employee record"
        maxWidthClass="max-w-xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setRegModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleRegisterDoctorSubmit}>Register Doctor</Button>
          </>
        }
      >
        <div className="space-y-3">
          {nonDoctorUsers.length > 0 && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setRegMode('new')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  regMode === 'new'
                    ? 'bg-[#020B2D] text-white border-[#020B2D]'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                New Doctor Account
              </button>
              <button
                type="button"
                onClick={() => setRegMode('link')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  regMode === 'link'
                    ? 'bg-[#020B2D] text-white border-[#020B2D]'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                Link Existing Staff User ({nonDoctorUsers.length})
              </button>
            </div>
          )}

          {regMode === 'link' && nonDoctorUsers.length > 0 ? (
            <Select
              label="Existing Staff User"
              required
              value={regExistingUserId}
              onChange={(e) => setRegExistingUserId(e.target.value)}
              options={nonDoctorUsers.map((u) => ({
                value: u.user.id,
                label: `${u.user.fullName} (${u.user.email} · ${u.roleNames.join(', ')})`,
              }))}
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Doctor Full Name"
                required
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                placeholder="Dr. Anjali Kapoor"
              />
              <Input
                label="Work Email"
                type="email"
                required
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
                placeholder="anjali.kapoor@arogyacare.in"
              />
              <Input
                label="10-Digit Mobile"
                required
                value={regMobile}
                onChange={(e) => setRegMobile(e.target.value)}
                placeholder="9825011999"
              />
              <Input
                label="Designation"
                required
                value={regDesignation}
                onChange={(e) => setRegDesignation(e.target.value)}
                placeholder="Consultant Dermatologist"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Primary Branch"
              required
              value={regBranchId}
              onChange={(e) => {
                const nextBr = e.target.value;
                setRegBranchId(nextBr);
                const depts = formOptions.departments.filter((d) => d.branchId === nextBr);
                if (depts.length > 0 && !depts.some((d) => d.name === regDept)) {
                  setRegDept(depts[0].name);
                }
              }}
              options={formOptions.branches.map((b) => ({
                value: b.id,
                label: `${b.name} (${b.code})`,
              }))}
            />
            <Select
              label="Department"
              required
              value={regDept}
              onChange={(e) => setRegDept(e.target.value)}
              options={
                regBranchDepts.length > 0
                  ? regBranchDepts.map((d) => ({ value: d.name, label: d.name }))
                  : [{ value: regDept || 'General Medicine', label: regDept || 'General Medicine' }]
              }
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Input
              label="Medical Council / Licence"
              value={regLicType}
              onChange={(e) => setRegLicType(e.target.value)}
            />
            <Input
              label="Registration Number"
              value={regLicNum}
              onChange={(e) => setRegLicNum(e.target.value)}
              placeholder="GMC-45821"
            />
            <Input
              label="Licence Expiry"
              type="date"
              value={regLicExp}
              onChange={(e) => setRegLicExp(e.target.value)}
            />
          </div>

          <label className="flex items-center gap-2 text-xs font-medium cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={regOpenScheduleNext}
              onChange={(e) => setRegOpenScheduleNext(e.target.checked)}
            />
            <span>Immediately configure OPD Schedule after registration</span>
          </label>
        </div>
      </Modal>

      {/* Add Leave / Holiday Modal */}
      <Modal
        open={leaveModal}
        onClose={() => setLeaveModal(false)}
        title="Schedule Doctor Leave or Hospital Holiday"
        footer={
          <>
            <Button variant="outline" onClick={() => setLeaveModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleAddLeave}>Save</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Select
            label="Doctor"
            value={lvDoctorId || leaveDoctorOptions[0]?.value || ''}
            onChange={(e) => setLvDoctorId(e.target.value)}
            options={leaveDoctorOptions}
          />
          <DatePicker label="Date" value={lvDate} onChange={(e) => setLvDate(e.target.value)} />
          <Select
            label="Type"
            value={lvKind}
            onChange={(e) => setLvKind(e.target.value as 'leave' | 'holiday')}
            options={[
              { value: 'leave', label: 'Doctor Leave' },
              { value: 'holiday', label: 'Hospital Public Holiday (All Doctors)' },
            ]}
          />
          <Input
            label="Reason"
            required
            value={lvReason}
            onChange={(e) => setLvReason(e.target.value)}
            placeholder="e.g. CME Conference / Diwali Holiday"
          />
        </div>
      </Modal>
    </div>
  );
}

function ScheduleCard({
  schedule,
  branchName,
  serviceName,
  doctorIsActive,
  departments,
  consultationServices,
  canEdit,
  canAdminEdit,
  onSave,
}: {
  schedule: DoctorSchedule;
  branchName: string;
  serviceName: string;
  doctorIsActive: boolean;
  departments: { id: string; name: string }[];
  consultationServices: { id: string; name: string; code: string; cashPricePaise: number }[];
  canEdit: boolean;
  canAdminEdit: boolean;
  onSave: (patch: Partial<DoctorSchedule>) => void;
}) {
  const [days, setDays] = useState<DayOfWeek[]>(schedule.workingDays);
  const [sessions, setSessions] = useState<ScheduleSession[]>(schedule.sessions);
  const [slotLen, setSlotLen] = useState(schedule.slotLengthMinutes);
  const [overbook, setOverbook] = useState(schedule.overbookLimit);
  const [freeDays, setFreeDays] = useState(schedule.followUpFreeDays);
  const [room, setRoom] = useState(schedule.roomNumber);
  const [dept, setDept] = useState(schedule.departmentName);
  const [serviceId, setServiceId] = useState(schedule.consultationServiceId);

  const toggleDay = (d: DayOfWeek) => {
    setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));
  };

  const bookableNow = schedule.isActive && doctorIsActive && days.length > 0 && sessions.length > 0;

  return (
    <div className={`rounded-xl border p-5 space-y-4 ${!bookableNow ? 'border-slate-300 bg-slate-50/70' : 'border-slate-200 bg-white'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[#020B2D]">{schedule.doctorName}</h3>
            <StatusChip tone="blue" label={branchName} />
            <StatusChip
              tone={!doctorIsActive ? 'red' : schedule.isActive ? 'green' : 'amber'}
              label={
                !doctorIsActive
                  ? 'Doctor Inactive'
                  : schedule.isActive
                  ? 'OPD Active'
                  : 'Schedule Paused'
              }
            />
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {schedule.departmentName} · {serviceName}
          </p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            {canAdminEdit && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onSave({ isActive: !schedule.isActive })}
              >
                {schedule.isActive ? 'Pause Schedule' : 'Activate Schedule'}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Save className="h-3.5 w-3.5" />}
              onClick={() =>
                onSave({
                  workingDays: days,
                  sessions,
                  slotLengthMinutes: slotLen,
                  overbookLimit: overbook,
                  followUpFreeDays: freeDays,
                  roomNumber: room,
                  ...(canAdminEdit ? { departmentName: dept, consultationServiceId: serviceId } : {}),
                })
              }
            >
              Save Schedule
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {ALL_DAYS.map((d) => (
          <button
            key={d}
            type="button"
            disabled={!canEdit}
            onClick={() => toggleDay(d)}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold border cursor-pointer ${
              days.includes(d)
                ? 'bg-[#020B2D] text-white border-[#020B2D]'
                : 'bg-white text-slate-500 border-slate-200'
            }`}
          >
            {d}
          </button>
        ))}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-[#020B2D]">OPD Sessions</span>
          {canEdit && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setSessions((prev) => [
                  ...prev,
                  { label: `Session ${prev.length + 1}`, startTime: '14:00', endTime: '17:00' },
                ])
              }
            >
              + Add Session
            </Button>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {sessions.map((sess, idx) => (
            <div key={idx} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
              <input
                type="text"
                disabled={!canEdit}
                value={sess.label}
                onChange={(e) =>
                  setSessions((prev) =>
                    prev.map((row, i) => (i === idx ? { ...row, label: e.target.value } : row))
                  )
                }
                className="w-28 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-[#020B2D]"
                aria-label="Session label"
              />
              <input
                type="time"
                disabled={!canEdit}
                value={sess.startTime}
                onChange={(e) =>
                  setSessions((prev) =>
                    prev.map((row, i) => (i === idx ? { ...row, startTime: e.target.value } : row))
                  )
                }
                className="rounded border border-slate-200 px-1.5 py-1 font-mono text-xs"
                aria-label="Session start time"
              />
              <span>–</span>
              <input
                type="time"
                disabled={!canEdit}
                value={sess.endTime}
                onChange={(e) =>
                  setSessions((prev) =>
                    prev.map((row, i) => (i === idx ? { ...row, endTime: e.target.value } : row))
                  )
                }
                className="rounded border border-slate-200 px-1.5 py-1 font-mono text-xs"
                aria-label="Session end time"
              />
              {canEdit && sessions.length > 1 && (
                <button
                  type="button"
                  onClick={() => setSessions((prev) => prev.filter((_, i) => i !== idx))}
                  className="ml-auto text-red-600 hover:text-red-700 cursor-pointer"
                  aria-label="Remove OPD session"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {canAdminEdit && (
          <>
            <Select
              label="Department"
              value={dept}
              onChange={(e) => setDept(e.target.value)}
              options={
                departments.length > 0
                  ? departments.map((d) => ({ value: d.name, label: d.name }))
                  : [{ value: dept, label: dept }]
              }
            />
            <Select
              label="Consultation Service"
              value={serviceId}
              onChange={(e) => setServiceId(e.target.value)}
              options={consultationServices.map((s) => ({
                value: s.id,
                label: `${s.name} (${formatINR(s.cashPricePaise)})`,
              }))}
            />
          </>
        )}
        <Input
          label="Room"
          value={room}
          disabled={!canEdit}
          onChange={(e) => setRoom(e.target.value)}
        />
        <Input
          label="Slot Length (min)"
          type="number"
          min={5}
          max={120}
          value={slotLen}
          disabled={!canEdit}
          onChange={(e) => setSlotLen(Number(e.target.value) || 15)}
        />
        <Input
          label="Overbook Limit / Slot"
          type="number"
          min={0}
          max={10}
          value={overbook}
          disabled={!canEdit}
          onChange={(e) => setOverbook(Number(e.target.value) || 0)}
        />
        <Input
          label="Follow-up Free Days"
          type="number"
          min={0}
          max={90}
          value={freeDays}
          disabled={!canEdit}
          onChange={(e) => setFreeDays(Number(e.target.value) || 0)}
        />
      </div>
    </div>
  );
}
