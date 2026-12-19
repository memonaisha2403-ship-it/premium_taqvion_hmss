import { NotFoundError, ValidationError } from '../types/common';
import type { SessionContext, User } from '../types/auth';
import type {
  HrAttendanceRecord,
  HrEmployee,
  HrLeaveRequest,
  HrPayrollLine,
  HrPayrollRun,
  HrRosterShift,
} from '../types/support';
import { allocateNumber, generateId, getDb, persistDb } from './store';
import { assertTenantScope, filterTenantRecords, recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';
import {
  assertNoDuplicateDoctorContact,
  hasDoctorRole,
  resolveTenantDoctorRoleId,
} from './doctorDirectory';

export type LicenceComplianceStatus = 'valid' | 'grace_period' | 'expired_blocked' | 'not_required';

export function getLicenceCompliance(
  emp: Pick<HrEmployee, 'licenceExpiryDate' | 'graceDays'>,
  targetDateStr?: string
): { status: LicenceComplianceStatus; daysPastExpiry: number } {
  if (!emp.licenceExpiryDate) {
    return { status: 'not_required', daysPastExpiry: 0 };
  }
  const refDate = (targetDateStr || nowISO().slice(0, 10)).slice(0, 10);
  const expMs = new Date(`${emp.licenceExpiryDate}T00:00:00Z`).getTime();
  const refMs = new Date(`${refDate}T00:00:00Z`).getTime();
  const daysPastExpiry = Math.floor((refMs - expMs) / 86400000);
  if (daysPastExpiry <= 0) {
    return { status: 'valid', daysPastExpiry };
  }
  if (daysPastExpiry <= (emp.graceDays ?? 15)) {
    return { status: 'grace_period', daysPastExpiry };
  }
  return { status: 'expired_blocked', daysPastExpiry };
}

export const hrPayrollApi = {
  getWorkspace(session: SessionContext) {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.view', 'hr_payroll');
    const today = nowISO().slice(0, 10);
    const employees = filterTenantRecords(session, db.hrEmployees)
      .filter((e) => e.branchId === session.branchId)
      .map((e) => {
        const linkedUser = e.linkedUserId
          ? db.users.find((u) => u.id === e.linkedUserId && u.deletedAt === null)
          : undefined;
        const linkedMem = linkedUser
          ? db.memberships.find(
              (m) =>
                m.userId === linkedUser.id &&
                m.tenantId === session.tenantId &&
                m.deletedAt === null
            )
          : undefined;
        const isDoctor = Boolean(
          linkedMem && hasDoctorRole(db, session.tenantId, linkedMem.roleIds)
        );
        const opdSchedule = e.linkedUserId
          ? db.doctorSchedules.find(
              (s) =>
                s.tenantId === session.tenantId &&
                s.doctorId === e.linkedUserId &&
                s.branchId === e.branchId &&
                s.deletedAt === null
            )
          : undefined;
        return {
          ...e,
          licenceCompliance: getLicenceCompliance(e, today),
          isDoctor,
          linkedUserActive: linkedUser ? linkedUser.isActive : undefined,
          opdScheduleId: opdSchedule?.id,
          opdScheduleActive: opdSchedule?.isActive,
        };
      });
    const rosters = filterTenantRecords(session, db.hrRosterShifts)
      .filter((r) => r.branchId === session.branchId)
      .sort((a, b) => b.shiftDate.localeCompare(a.shiftDate));
    const attendance = filterTenantRecords(session, db.hrAttendance)
      .filter((a) => a.branchId === session.branchId)
      .sort((a, b) => b.date.localeCompare(a.date));
    const leaves = filterTenantRecords(session, db.hrLeaves)
      .filter((l) => l.branchId === session.branchId)
      .sort((a, b) => b.fromDate.localeCompare(a.fromDate));
    const payrollRuns = filterTenantRecords(session, db.hrPayrollRuns)
      .filter((p) => p.branchId === session.branchId)
      .sort((a, b) => b.month.localeCompare(a.month));
    return { employees, rosters, attendance, leaves, payrollRuns };
  },

  addEmployee(
    session: SessionContext,
    input: {
      fullName: string;
      roleTitle: string;
      department: string;
      mobile: string;
      email: string;
      branchId?: string;
      allowedBranchIds?: string[];
      linkedUserId?: string;
      registerAsDoctor?: boolean;
      basicSalaryPaise: number;
      hraPaise: number;
      allowancesPaise: number;
      pfApplicable: boolean;
      esicApplicable: boolean;
      professionalTaxPaise: number;
      revenueSharePercent: number;
      licenceType?: string;
      licenceNumber?: string;
      licenceExpiryDate?: string;
      graceDays?: number;
    }
  ): HrEmployee {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.create', 'hr_payroll');
    if (!input.fullName.trim() || !input.roleTitle.trim()) {
      throw new ValidationError('Employee full name and designation are required.');
    }

    const branchId = input.branchId || session.branchId;
    const branch = db.branches.find((b) => b.id === branchId && b.deletedAt === null);
    if (!branch) throw new NotFoundError('Branch not found.');
    assertTenantScope(db, session, branch.tenantId, 'branches', branch.id);

    const allowedBranchIds =
      input.allowedBranchIds && input.allowedBranchIds.length > 0
        ? [...new Set([branch.id, ...input.allowedBranchIds])]
        : [branch.id];
    for (const bid of allowedBranchIds) {
      const ab = db.branches.find((b) => b.id === bid && b.deletedAt === null);
      if (!ab) throw new NotFoundError(`Branch "${bid}" not found.`);
      assertTenantScope(db, session, ab.tenantId, 'branches', ab.id);
    }

    const normEmail = input.email.trim().toLowerCase();
    const normMobile = input.mobile.trim();
    if (!normEmail) {
      throw new ValidationError('Employee work email is required.');
    }
    if (!/^\d{10}$/.test(normMobile)) {
      throw new ValidationError('Mobile number must be exactly 10 digits.');
    }

    // Prevent duplicate HR employee records by linkedUserId or email within tenant
    if (input.linkedUserId) {
      const dupLinked = db.hrEmployees.find(
        (e) =>
          e.tenantId === session.tenantId &&
          e.linkedUserId === input.linkedUserId &&
          e.deletedAt === null
      );
      if (dupLinked) {
        throw new ValidationError(
          `Staff user is already linked to HR employee "${dupLinked.fullName}" (${dupLinked.employeeCode}).`
        );
      }
    }
    const dupEmpEmail = db.hrEmployees.find(
      (e) =>
        e.tenantId === session.tenantId &&
        e.email.toLowerCase() === normEmail &&
        e.deletedAt === null
    );
    if (dupEmpEmail) {
      throw new ValidationError(
        `Duplicate HR employee: "${dupEmpEmail.fullName}" already uses email "${normEmail}".`
      );
    }

    const branchDepts = db.departments.filter(
      (d) =>
        d.tenantId === session.tenantId &&
        d.branchId === branch.id &&
        d.isActive &&
        d.deletedAt === null
    );
    const requestedDept = input.department.trim() || 'Clinical';
    const matchedDept = branchDepts.find(
      (d) => d.name.toLowerCase() === requestedDept.toLowerCase()
    );
    if (input.registerAsDoctor && branchDepts.length > 0 && !matchedDept) {
      throw new ValidationError(
        `Department "${requestedDept}" is not configured for branch "${branch.name}".`
      );
    }
    const finalDept = matchedDept?.name ?? requestedDept;

    const ts = nowISO();
    let linkedUserId = input.linkedUserId || undefined;

    if (linkedUserId) {
      const existingUser = db.users.find(
        (u) => u.id === linkedUserId && u.deletedAt === null
      );
      if (!existingUser) throw new NotFoundError('Linked staff user not found.');
      const existingMemCheck = db.memberships.find(
        (m) => m.userId === existingUser.id && m.tenantId === session.tenantId && m.deletedAt === null
      );
      if (!existingMemCheck) {
        assertTenantScope(db, session, existingUser.tenantId, 'users', existingUser.id);
      }

      if (input.registerAsDoctor) {
        requirePermission(db, session, 'users.update', 'users');
        const doctorRoleId = resolveTenantDoctorRoleId(db, session.tenantId);
        existingUser.departmentName = finalDept;
        existingUser.updatedAt = ts;
        existingUser.updatedBy = session.userId;
        existingUser.version += 1;

        const mem = db.memberships.find(
          (m) => m.userId === existingUser.id && m.tenantId === session.tenantId && m.deletedAt === null
        );
        if (mem) {
          mem.allowedBranchIds = [...new Set([...mem.allowedBranchIds, ...allowedBranchIds])];
          if (!mem.roleIds.includes(doctorRoleId)) {
            mem.roleIds = [...mem.roleIds, doctorRoleId];
          }
          mem.updatedAt = ts;
          mem.updatedBy = session.userId;
          mem.version += 1;
        } else {
          db.memberships.push({
            id: generateId('mem'),
            tenantId: session.tenantId,
            userId: existingUser.id,
            hospitalId: branch.hospitalId,
            branchId: branch.id,
            allowedBranchIds,
            roleIds: [doctorRoleId],
            isActive: existingUser.isActive,
            createdAt: ts,
            createdBy: session.userId,
            updatedAt: ts,
            updatedBy: session.userId,
            version: 1,
            deletedAt: null,
          });
        }
      }
    } else if (input.registerAsDoctor) {
      requirePermission(db, session, 'users.create', 'users');
      assertNoDuplicateDoctorContact(db, session.tenantId, normEmail, normMobile);

      const doctorRoleId = resolveTenantDoctorRoleId(db, session.tenantId);
      const userId = generateId('usr');
      const newUser: User = {
        id: userId,
        tenantId: session.tenantId,
        fullName: input.fullName.trim(),
        email: normEmail,
        mobile: normMobile,
        passwordDemo: 'demo123',
        designation: input.roleTitle.trim(),
        departmentName: finalDept,
        isSuperAdmin: false,
        isActive: true,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      };
      db.users.push(newUser);

      db.memberships.push({
        id: generateId('mem'),
        tenantId: session.tenantId,
        userId,
        hospitalId: branch.hospitalId,
        branchId: branch.id,
        allowedBranchIds,
        roleIds: [doctorRoleId],
        isActive: true,
        createdAt: ts,
        createdBy: session.userId,
        updatedAt: ts,
        updatedBy: session.userId,
        version: 1,
        deletedAt: null,
      });
      linkedUserId = userId;
    }

    const seq = db.hrEmployees.filter((e) => e.tenantId === session.tenantId).length + 1;
    const emp: HrEmployee = {
      id: generateId('emp'),
      tenantId: session.tenantId,
      hospitalId: branch.hospitalId,
      branchId: branch.id,
      employeeCode: `EMP-${String(seq).padStart(4, '0')}`,
      fullName: input.fullName.trim(),
      roleTitle: input.roleTitle.trim(),
      department: finalDept,
      mobile: normMobile,
      email: normEmail,
      linkedUserId,
      joiningDate: ts.slice(0, 10),
      basicSalaryPaise: Math.max(0, Math.round(input.basicSalaryPaise)),
      hraPaise: Math.max(0, Math.round(input.hraPaise)),
      allowancesPaise: Math.max(0, Math.round(input.allowancesPaise)),
      pfApplicable: input.pfApplicable,
      esicApplicable: input.esicApplicable,
      professionalTaxPaise: Math.max(0, Math.round(input.professionalTaxPaise)),
      revenueSharePercent: Math.max(0, Math.min(80, input.revenueSharePercent)),
      licenceType: input.licenceType?.trim() || undefined,
      licenceNumber: input.licenceNumber?.trim() || undefined,
      licenceExpiryDate: input.licenceExpiryDate || undefined,
      graceDays: input.graceDays ?? 15,
      status: 'active',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.hrEmployees.unshift(emp);
    recordAudit(db, session, {
      action: 'create',
      resource: 'hr_payroll',
      recordId: emp.id,
      summary: `Added HR employee ${emp.employeeCode} (${emp.fullName}, ${emp.department})${linkedUserId ? ` linked to user ${linkedUserId}` : ''}`,
    });
    persistDb(db);
    return emp;
  },

  updateEmployeeStatus(
    session: SessionContext,
    employeeId: string,
    status: HrEmployee['status']
  ): HrEmployee {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.update', 'hr_payroll');
    const emp = db.hrEmployees.find((e) => e.id === employeeId && e.deletedAt === null);
    if (!emp) throw new NotFoundError('Employee not found.');
    assertTenantScope(db, session, emp.tenantId, 'hr_payroll', emp.id);

    const ts = nowISO();
    emp.status = status;
    emp.version += 1;
    emp.updatedAt = ts;
    emp.updatedBy = session.userId;

    if (emp.linkedUserId) {
      const mem = db.memberships.find(
        (m) =>
          m.userId === emp.linkedUserId &&
          m.tenantId === session.tenantId &&
          m.deletedAt === null
      );
      const user = db.users.find(
        (u) =>
          u.id === emp.linkedUserId &&
          u.deletedAt === null &&
          (u.tenantId === session.tenantId || Boolean(mem))
      );
      if (user && (status === 'active' || status === 'inactive' || status === 'suspended')) {
        const shouldBeActive = status === 'active';
        if (mem && mem.status !== 'revoked') {
          mem.isActive = shouldBeActive;
          mem.status = shouldBeActive ? 'active' : 'inactive';
          mem.version += 1;
          mem.updatedAt = ts;
          mem.updatedBy = session.userId;
        }
        // Only deactivate the global user account when it has no other active hospital memberships
        if (!shouldBeActive) {
          const otherActive = db.memberships.some(
            (m) =>
              m.userId === user.id &&
              m.tenantId !== session.tenantId &&
              m.deletedAt === null &&
              m.isActive &&
              m.status !== 'revoked'
          );
          if (!otherActive && user.tenantId === session.tenantId) {
            user.isActive = false;
            user.version += 1;
            user.updatedAt = ts;
            user.updatedBy = session.userId;
          }
        } else {
          user.isActive = true;
          user.version += 1;
          user.updatedAt = ts;
          user.updatedBy = session.userId;
        }
      }
    }

    recordAudit(db, session, {
      action: 'update',
      resource: 'hr_payroll',
      recordId: emp.id,
      summary: `Updated HR status for ${emp.fullName} (${emp.employeeCode}) -> ${status}`,
    });
    persistDb(db);
    return emp;
  },

  renewLicence(session: SessionContext, employeeId: string, newExpiryDate: string, licenceNumber?: string): HrEmployee {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.update', 'hr_payroll');
    const emp = db.hrEmployees.find((e) => e.id === employeeId && e.deletedAt === null);
    if (!emp) throw new NotFoundError('Employee not found.');
    assertTenantScope(db, session, emp.tenantId, 'hr_payroll', emp.id);
    emp.licenceExpiryDate = newExpiryDate;
    if (licenceNumber?.trim()) emp.licenceNumber = licenceNumber.trim();
    emp.updatedAt = nowISO();
    emp.version += 1;
    persistDb(db);
    return emp;
  },

  scheduleShift(
    session: SessionContext,
    input: { employeeId: string; shiftDate: string; shiftCode: HrRosterShift['shiftCode'] }
  ): HrRosterShift {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.create', 'hr_payroll');
    const emp = db.hrEmployees.find((e) => e.id === input.employeeId && e.deletedAt === null);
    if (!emp) throw new NotFoundError('Employee not found.');
    assertTenantScope(db, session, emp.tenantId, 'hr_payroll', emp.id);

    const compliance = getLicenceCompliance(emp, input.shiftDate);
    if (compliance.status === 'expired_blocked') {
      throw new ValidationError(
        `Scheduling blocked: ${emp.fullName}'s ${emp.licenceType ?? 'professional licence'} expired ${compliance.daysPastExpiry} days ago (exceeded ${emp.graceDays}-day grace period).`
      );
    }

    const dup = db.hrRosterShifts.some(
      (r) =>
        r.tenantId === session.tenantId &&
        r.employeeId === emp.id &&
        r.shiftDate === input.shiftDate &&
        r.shiftCode === input.shiftCode &&
        r.deletedAt === null
    );
    if (dup) {
      throw new ValidationError(`${emp.fullName} is already scheduled for ${input.shiftCode} on ${input.shiftDate}.`);
    }

    const ts = nowISO();
    const shift: HrRosterShift = {
      id: generateId('ros'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      employeeId: emp.id,
      employeeCode: emp.employeeCode,
      employeeName: emp.fullName,
      department: emp.department,
      shiftDate: input.shiftDate,
      shiftCode: input.shiftCode,
      status: 'scheduled',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.hrRosterShifts.unshift(shift);
    persistDb(db);
    return shift;
  },

  importAttendanceCsv(
    session: SessionContext,
    csvText: string
  ): { importedCount: number; skippedLines: string[] } {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.update', 'hr_payroll');
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) throw new ValidationError('CSV content is empty.');

    let importedCount = 0;
    const skippedLines: string[] = [];
    const ts = nowISO();

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (i === 0 && line.toLowerCase().startsWith('employeecode')) continue;
      const [empCodeRaw, dateRaw, statusRaw, hoursRaw] = line.split(',').map((s) => s.trim());
      const emp = db.hrEmployees.find(
        (e) =>
          e.tenantId === session.tenantId &&
          e.employeeCode.toUpperCase() === (empCodeRaw || '').toUpperCase() &&
          e.deletedAt === null
      );
      if (!emp || !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw || '')) {
        skippedLines.push(line);
        continue;
      }
      const st = (statusRaw || 'present').toLowerCase() as HrAttendanceRecord['status'];
      const validSt: HrAttendanceRecord['status'] = ['present', 'absent', 'half_day', 'leave'].includes(st)
        ? st
        : 'present';
      const hours = Number(hoursRaw) || (validSt === 'present' ? 8 : validSt === 'half_day' ? 4 : 0);

      const existing = db.hrAttendance.find(
        (a) => a.tenantId === session.tenantId && a.employeeId === emp.id && a.date === dateRaw && a.deletedAt === null
      );
      if (existing) {
        existing.status = validSt;
        existing.hoursWorked = hours;
        existing.updatedAt = ts;
      } else {
        db.hrAttendance.unshift({
          id: generateId('att'),
          tenantId: session.tenantId,
          hospitalId: session.hospitalId,
          branchId: session.branchId,
          employeeId: emp.id,
          employeeCode: emp.employeeCode,
          employeeName: emp.fullName,
          date: dateRaw,
          status: validSt,
          hoursWorked: hours,
          source: 'csv_import',
          createdAt: ts,
          createdBy: session.userId,
          updatedAt: ts,
          updatedBy: session.userId,
          version: 1,
          deletedAt: null,
        });
      }
      importedCount += 1;
    }

    if (importedCount > 0) {
      recordAudit(db, session, {
        action: 'update',
        resource: 'hr_payroll',
        recordId: session.branchId,
        summary: `Imported ${importedCount} attendance CSV record(s)`,
      });
      persistDb(db);
    }
    return { importedCount, skippedLines };
  },

  applyLeave(
    session: SessionContext,
    input: {
      employeeId: string;
      leaveType: HrLeaveRequest['leaveType'];
      fromDate: string;
      toDate: string;
      days: number;
      reason: string;
    }
  ): HrLeaveRequest {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.create', 'hr_payroll');
    const emp = db.hrEmployees.find((e) => e.id === input.employeeId && e.deletedAt === null);
    if (!emp) throw new NotFoundError('Employee not found.');
    assertTenantScope(db, session, emp.tenantId, 'hr_payroll', emp.id);
    const ts = nowISO();
    const lv: HrLeaveRequest = {
      id: generateId('lv'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      employeeId: emp.id,
      employeeName: emp.fullName,
      leaveType: input.leaveType,
      fromDate: input.fromDate,
      toDate: input.toDate,
      days: Math.max(1, input.days),
      reason: input.reason.trim(),
      status: 'pending',
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.hrLeaves.unshift(lv);
    persistDb(db);
    return lv;
  },

  decideLeave(session: SessionContext, leaveId: string, approve: boolean): HrLeaveRequest {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.approve', 'hr_payroll');
    const lv = db.hrLeaves.find((l) => l.id === leaveId && l.deletedAt === null);
    if (!lv) throw new NotFoundError('Leave request not found.');
    assertTenantScope(db, session, lv.tenantId, 'hr_payroll', lv.id);
    const ts = nowISO();
    lv.status = approve ? 'approved' : 'rejected';
    lv.reviewedByName = session.userName;
    lv.reviewedAt = ts;
    lv.updatedAt = ts;
    persistDb(db);
    return lv;
  },

  runPayroll(session: SessionContext, month: string): HrPayrollRun {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.create', 'hr_payroll');
    if (!/^\d{4}-\d{2}$/.test(month)) {
      throw new ValidationError('Payroll month must be in YYYY-MM format.');
    }
    const existing = db.hrPayrollRuns.find(
      (r) => r.tenantId === session.tenantId && r.branchId === session.branchId && r.month === month && r.deletedAt === null
    );
    if (existing) {
      throw new ValidationError(`Payroll run ${existing.runNumber} already exists for ${month}.`);
    }

    const employees = filterTenantRecords(session, db.hrEmployees).filter(
      (e) => e.branchId === session.branchId && e.status === 'active'
    );
    const ts = nowISO();
    const runNumber = allocateNumber(db, session.tenantId, session.branchId, 'payroll', session.userId);

    const lines: HrPayrollLine[] = employees.map((emp) => {
      const monthAtt = db.hrAttendance.filter(
        (a) => a.tenantId === session.tenantId && a.employeeId === emp.id && a.date.startsWith(month)
      );
      const absentCount = monthAtt.filter((a) => a.status === 'absent').length;
      const halfCount = monthAtt.filter((a) => a.status === 'half_day').length;
      const lopDays = absentCount + halfCount * 0.5;
      const daysPresent = Math.max(0, 30 - lopDays);
      const factor = daysPresent / 30;

      const basicPaise = Math.round(emp.basicSalaryPaise * factor);
      const hraPaise = Math.round(emp.hraPaise * factor);
      const allowancesPaise = Math.round(emp.allowancesPaise * factor);

      // Doctor revenue share computed from branch patient charges attributed to linkedUserId
      let revenueSharePaise = 0;
      if (emp.revenueSharePercent > 0 && emp.linkedUserId) {
        const docChargesTotal = db.charges
          .filter(
            (c) =>
              c.tenantId === session.tenantId &&
              c.doctorId === emp.linkedUserId &&
              c.deletedAt === null
          )
          .reduce((sum, c) => sum + c.totalPaise, 0);
        revenueSharePaise = Math.round((docChargesTotal * emp.revenueSharePercent) / 100);
      }

      const grossPaise = basicPaise + hraPaise + allowancesPaise + revenueSharePaise;
      const epfPaise = emp.pfApplicable ? Math.min(180000, Math.round(basicPaise * 0.12)) : 0;
      const esicPaise = emp.esicApplicable && grossPaise <= 2100000 ? Math.round(grossPaise * 0.0075) : 0;
      const professionalTaxPaise = grossPaise >= 1200000 ? emp.professionalTaxPaise : 0;
      const tdsPaise = grossPaise > 8000000 ? Math.round((grossPaise - 8000000) * 0.1) : 0;
      const netPayPaise = Math.max(0, grossPaise - (epfPaise + esicPaise + professionalTaxPaise + tdsPaise));

      return {
        employeeId: emp.id,
        employeeCode: emp.employeeCode,
        employeeName: emp.fullName,
        department: emp.department,
        daysPresent,
        lopDays,
        basicPaise,
        hraPaise,
        allowancesPaise,
        revenueSharePaise,
        grossPaise,
        epfPaise,
        esicPaise,
        professionalTaxPaise,
        tdsPaise,
        netPayPaise,
      };
    });

    const totalGrossPaise = lines.reduce((s, l) => s + l.grossPaise, 0);
    const totalNetPaise = lines.reduce((s, l) => s + l.netPayPaise, 0);
    const totalDeductionsPaise = totalGrossPaise - totalNetPaise;

    const run: HrPayrollRun = {
      id: generateId('payr'),
      tenantId: session.tenantId,
      hospitalId: session.hospitalId,
      branchId: session.branchId,
      runNumber,
      month,
      status: 'draft',
      lines,
      totalGrossPaise,
      totalDeductionsPaise,
      totalNetPaise,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    db.hrPayrollRuns.unshift(run);
    recordAudit(db, session, {
      action: 'create',
      resource: 'hr_payroll',
      recordId: run.id,
      summary: `Generated Payroll Run ${run.runNumber} for ${month} (${lines.length} employees)`,
    });
    persistDb(db);
    return run;
  },

  approveOrPayPayroll(session: SessionContext, runId: string, action: 'approve' | 'pay'): HrPayrollRun {
    const db = getDb();
    requirePermission(db, session, 'hr_payroll.approve', 'hr_payroll');
    const run = db.hrPayrollRuns.find((r) => r.id === runId && r.deletedAt === null);
    if (!run) throw new NotFoundError('Payroll run not found.');
    assertTenantScope(db, session, run.tenantId, 'hr_payroll', run.id);
    const ts = nowISO();
    if (action === 'approve') {
      if (run.status !== 'draft') throw new ValidationError('Only draft payroll can be approved.');
      run.status = 'approved';
      run.approvedByName = session.userName;
      run.approvedAt = ts;
    } else {
      if (run.status !== 'approved') throw new ValidationError('Payroll must be approved before marking paid.');
      run.status = 'paid';
      run.paidAt = ts;
    }
    run.updatedAt = ts;
    persistDb(db);
    return run;
  },
};
