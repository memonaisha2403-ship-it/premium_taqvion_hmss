import type { AuditEvent } from '../types/common';
import type { Role, User, Membership } from '../types/auth';
import type {
  Bed,
  Branch,
  Department,
  Hospital,
  NumberingConfig,
  NumberingEntityType,
  Tenant,
} from '../types/tenant';
import type { Invoice, InvoiceLine, PriceListType, PriceVersion, Service, ServiceCategory } from '../types/catalog';
import type { BreakGlassEvent, Patient } from '../types/patient';
import type { HmsDatabase } from './store';
import { ROLE_TEMPLATES } from './permissions';
import { buildStep2SeedData } from './seedOpd';
import { buildStep3SeedData } from './seedEmr';
import { buildStep4SeedData } from './seedLabPharmStore';
import { buildStep5SeedData } from './seedBillingInsurance';
import { buildStep6SeedData } from './seedIpdNursing';
import { buildStep7SeedData } from './seedErIcuOtRad';
import { buildStep8SeedData } from './seedSupport';
import { buildStep9SeedData } from './seedStep9';
import { buildStep9bSeedData } from './seedStep9b';
import { buildStep10SeedData } from './seedStep10';

const SEED_TS = '2026-04-01T09:00:00.000Z';

function base(id: string, tenantId: string, createdBy = 'system') {
  return {
    id,
    tenantId,
    createdAt: SEED_TS,
    createdBy,
    updatedAt: SEED_TS,
    updatedBy: createdBy,
    version: 1,
    deletedAt: null,
  };
}

export function buildSeedDatabase(): HmsDatabase {
  const tenants: Tenant[] = [
    {
      ...base('ten-arogya', 'ten-arogya'),
      name: 'Arogya Care Hospitals',
      legalName: 'Arogya Care Hospitals Pvt. Ltd.',
      edition: 'enterprise',
      subscriptionStatus: 'active',
      primaryContactName: 'Rajeshbhai Patel',
      primaryContactEmail: 'rajesh.patel@arogyacare.in',
      primaryContactMobile: '9825011223',
      modules: {
        opd: true,
        emr: true,
        lab: true,
        pharmacy: true,
        store: true,
        billing: true,
        insurance: true,
        ipd: true,
        er_icu_ot: true,
        support: true,
        portal: true,
        ai_assistant: false,
      },
    },
    {
      ...base('ten-surya', 'ten-surya'),
      name: 'Surya Health Foundation',
      legalName: 'Surya Health & Research Foundation',
      edition: 'growth',
      subscriptionStatus: 'trial',
      primaryContactName: 'Dr. Arvind Kulkarni',
      primaryContactEmail: 'arvind.kulkarni@suryahealth.in',
      primaryContactMobile: '9822044556',
      trialEndsAt: '2026-12-31T18:29:59.000Z',
      modules: {
        opd: true,
        emr: true,
        lab: true,
        pharmacy: true,
        store: false,
        billing: true,
        insurance: true,
        ipd: true,
        er_icu_ot: false,
        support: false,
        portal: true,
        ai_assistant: false,
      },
    },
  ];

  const hospitals: Hospital[] = [
    {
      ...base('hosp-arogya-1', 'ten-arogya'),
      name: 'Arogya Multispecialty Hospital',
      code: 'AMH',
      registrationNumber: 'GJ/AHM/HOSP/2019/04821',
      gstin: '24AABCA4321D1Z5',
      phone: '07926401100',
      email: 'care@arogyacare.in',
      address: {
        line1: '14, C.G. Road, Near Swastik Cross Road',
        line2: 'Navrangpura',
        city: 'Ahmedabad',
        state: 'Gujarat',
        pinCode: '380009',
      },
      letterhead: {
        headerTitle: 'Arogya Multispecialty Hospital',
        headerSubtitle: 'A Unit of Arogya Care Hospitals Pvt. Ltd. · Ahmedabad & Surat',
        registrationLine: 'Reg. No: GJ/AHM/HOSP/2019/04821 | GSTIN: 24AABCA4321D1Z5 | Helpline: 079-2640-1100',
        footerLine: '14, C.G. Road, Navrangpura, Ahmedabad 380009 · 24x7 Emergency & Trauma Care',
      },
    },
    {
      ...base('hosp-surya-1', 'ten-surya'),
      name: 'Surya Heart & Trauma Centre',
      code: 'SHTC',
      registrationNumber: 'MH/PUN/HOSP/2021/09114',
      gstin: '27AADCS8891M1Z2',
      phone: '02025532200',
      email: 'desk@suryahealth.in',
      address: {
        line1: '88, Fergusson College Road',
        line2: 'Shivajinagar',
        city: 'Pune',
        state: 'Maharashtra',
        pinCode: '411005',
      },
      letterhead: {
        headerTitle: 'Surya Heart & Trauma Centre',
        headerSubtitle: 'Surya Health & Research Foundation · Pune',
        registrationLine: 'Reg. No: MH/PUN/HOSP/2021/09114 | GSTIN: 27AADCS8891M1Z2 | Phone: 020-2553-2200',
        footerLine: '88, Fergusson College Road, Shivajinagar, Pune 411005',
      },
    },
  ];

  const branches: Branch[] = [
    {
      ...base('br-ahm', 'ten-arogya'),
      hospitalId: 'hosp-arogya-1',
      name: 'Ahmedabad — Navrangpura (Main)',
      code: 'AHM',
      phone: '07926401100',
      email: 'ahm@arogyacare.in',
      address: { line1: '14, C.G. Road, Navrangpura', city: 'Ahmedabad', state: 'Gujarat', pinCode: '380009' },
      isMain: true,
      isActive: true,
    },
    {
      ...base('br-srt', 'ten-arogya'),
      hospitalId: 'hosp-arogya-1',
      name: 'Surat — Adajan Diagnostics & Care',
      code: 'SRT',
      phone: '02612784400',
      email: 'surat@arogyacare.in',
      address: { line1: '21, Honey Park Road, Adajan', city: 'Surat', state: 'Gujarat', pinCode: '395009' },
      isMain: false,
      isActive: true,
    },
    {
      ...base('br-pun', 'ten-surya'),
      hospitalId: 'hosp-surya-1',
      name: 'Pune — Shivajinagar Centre',
      code: 'PUN',
      phone: '02025532200',
      email: 'pune@suryahealth.in',
      address: { line1: '88, F.C. Road, Shivajinagar', city: 'Pune', state: 'Maharashtra', pinCode: '411005' },
      isMain: true,
      isActive: true,
    },
  ];

  const departments: Department[] = [
    { ...base('dept-ahm-gm', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', name: 'General Medicine', code: 'GM', type: 'clinical', headName: 'Dr. Kavita Deshmukh', isActive: true },
    { ...base('dept-ahm-paed', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', name: 'Paediatrics', code: 'PAED', type: 'clinical', headName: 'Dr. Rohan Mehta', isActive: true },
    { ...base('dept-ahm-card', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', name: 'Cardiology', code: 'CARD', type: 'clinical', headName: 'Dr. Siddharth Nair', isActive: true },
    { ...base('dept-ahm-ortho', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', name: 'Orthopaedics', code: 'ORTHO', type: 'clinical', headName: 'Dr. Vikramjeet Gill', isActive: true },
    { ...base('dept-ahm-lab', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', name: 'Pathology & Microbiology', code: 'PATH', type: 'diagnostic', headName: 'Dr. Ananya Banerjee', isActive: true },
    { ...base('dept-ahm-pharm', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', name: 'Clinical Pharmacy', code: 'PHARM', type: 'support', headName: 'Manish Joshi', isActive: true },
    { ...base('dept-srt-gm', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-srt', name: 'General Medicine', code: 'GM', type: 'clinical', headName: 'Dr. Pratik Shah', isActive: true },
    { ...base('dept-srt-obg', 'ten-arogya'), hospitalId: 'hosp-arogya-1', branchId: 'br-srt', name: 'Obstetrics & Gynaecology', code: 'OBG', type: 'clinical', headName: 'Dr. Nidhi Desai', isActive: true },
    { ...base('dept-pun-card', 'ten-surya'), hospitalId: 'hosp-surya-1', branchId: 'br-pun', name: 'Interventional Cardiology', code: 'ICARD', type: 'clinical', headName: 'Dr. Arvind Kulkarni', isActive: true },
    { ...base('dept-pun-er', 'ten-surya'), hospitalId: 'hosp-surya-1', branchId: 'br-pun', name: 'Emergency & Trauma', code: 'ER', type: 'clinical', headName: 'Dr. Sameer Joshi', isActive: true },
    { ...base('dept-pun-lab', 'ten-surya'), hospitalId: 'hosp-surya-1', branchId: 'br-pun', name: 'Central Diagnostics Lab', code: 'LAB', type: 'diagnostic', headName: 'Dr. Pallavi Gokhale', isActive: true },
  ];

  // 24 Beds across branches
  const beds: Bed[] = [
    ...Array.from({ length: 8 }, (_, i) => ({
      ...base(`bed-ahm-gw-${i + 1}`, 'ten-arogya'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      departmentId: 'dept-ahm-gm',
      wardName: 'Sardar General Ward',
      wardType: 'general' as const,
      roomNumber: 'GW-101',
      bedCode: `AHM-GW-${String(i + 1).padStart(2, '0')}`,
      status: i < 3 ? ('occupied' as const) : i === 3 ? ('cleaning' as const) : ('available' as const),
      dailyRatePaise: 180000,
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      ...base(`bed-ahm-icu-${i + 1}`, 'ten-arogya'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      departmentId: 'dept-ahm-card',
      wardName: 'Cardiac ICU',
      wardType: 'icu' as const,
      roomNumber: `ICU-${i + 1}`,
      bedCode: `AHM-ICU-${String(i + 1).padStart(2, '0')}`,
      status: i < 2 ? ('occupied' as const) : i === 2 ? ('reserved' as const) : ('available' as const),
      dailyRatePaise: 850000,
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      ...base(`bed-srt-pvt-${i + 1}`, 'ten-arogya'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-srt',
      departmentId: 'dept-srt-obg',
      wardName: 'Matrushri Deluxe Suite',
      wardType: 'private' as const,
      roomNumber: `PVT-20${i + 1}`,
      bedCode: `SRT-PVT-${String(i + 1).padStart(2, '0')}`,
      status: i === 0 ? ('occupied' as const) : ('available' as const),
      dailyRatePaise: 520000,
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      ...base(`bed-pun-icu-${i + 1}`, 'ten-surya'),
      hospitalId: 'hosp-surya-1',
      branchId: 'br-pun',
      departmentId: 'dept-pun-card',
      wardName: 'Surya Coronary Care Unit',
      wardType: 'icu' as const,
      roomNumber: `CCU-${i + 1}`,
      bedCode: `PUN-CCU-${String(i + 1).padStart(2, '0')}`,
      status: i < 2 ? ('occupied' as const) : ('available' as const),
      dailyRatePaise: 920000,
    })),
  ];

  // Roles per tenant + platform super admin role
  const roles: Role[] = [
    {
      ...base('role-platform-super', 'platform'),
      code: ROLE_TEMPLATES.super_admin.code,
      name: ROLE_TEMPLATES.super_admin.name,
      description: ROLE_TEMPLATES.super_admin.description,
      isSystem: true,
      permissions: ROLE_TEMPLATES.super_admin.permissions,
    },
    ...(['ten-arogya', 'ten-surya'] as const).flatMap((tid) =>
      Object.entries(ROLE_TEMPLATES)
        .filter(([k]) => k !== 'super_admin')
        .map(([key, tpl]) => ({
          ...base(`role-${tid}-${key}`, tid),
          code: tpl.code,
          name: tpl.name,
          description: tpl.description,
          isSystem: true,
          permissions: [...tpl.permissions],
        }))
    ),
  ];

  // Seeded users (founder super admin is strictly server-managed, private, and non-demo)
  const users: User[] = [
    { ...base('usr-founder-super', 'platform'), fullName: 'TAQVION Founder', email: 'taqvion91@gmail.com', username: 'taqvion.founder', mobile: '9900000000', passwordDemo: '__SERVER_MANAGED__', designation: 'Founder & Platform Super Admin', isSuperAdmin: true, isActive: true, isDemoAccount: false },
    { ...base('usr-arogya-owner', 'ten-arogya'), fullName: 'Rajeshbhai Patel', email: 'owner@arogyacare.in', mobile: '9825011223', passwordDemo: 'demo123', designation: 'Managing Director', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-admin', 'ten-arogya'), fullName: 'Meera Trivedi', email: 'admin@arogyacare.in', mobile: '9825011224', passwordDemo: 'demo123', designation: 'Medical Superintendent & Admin', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-rec', 'ten-arogya'), fullName: 'Priya Solanki', email: 'reception@arogyacare.in', mobile: '9825011225', passwordDemo: 'demo123', designation: 'Front Desk Coordinator', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-doc1', 'ten-arogya'), fullName: 'Dr. Kavita Deshmukh', email: 'doctor@arogyacare.in', mobile: '9825011226', passwordDemo: 'demo123', designation: 'Senior Physician (MD)', departmentName: 'General Medicine', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-doc2', 'ten-arogya'), fullName: 'Dr. Rohan Mehta', email: 'rohan.mehta@arogyacare.in', mobile: '9825011227', passwordDemo: 'demo123', designation: 'Consultant Paediatrician', departmentName: 'Paediatrics', isSuperAdmin: false, isActive: true },
    { ...base('usr-arogya-doc3', 'ten-arogya'), fullName: 'Dr. Siddharth Nair', email: 'siddharth.nair@arogyacare.in', mobile: '9825011228', passwordDemo: 'demo123', designation: 'Senior Cardiologist', departmentName: 'Cardiology', isSuperAdmin: false, isActive: true },
    { ...base('usr-arogya-doc4', 'ten-arogya'), fullName: 'Dr. Vikramjeet Gill', email: 'vikram.gill@arogyacare.in', mobile: '9825011229', passwordDemo: 'demo123', designation: 'Orthopaedic Surgeon', departmentName: 'Orthopaedics', isSuperAdmin: false, isActive: true },
    { ...base('usr-arogya-doc5', 'ten-arogya'), fullName: 'Dr. Nidhi Desai', email: 'nidhi.desai@arogyacare.in', mobile: '9825011230', passwordDemo: 'demo123', designation: 'Consultant OBG', departmentName: 'Obstetrics & Gynaecology', isSuperAdmin: false, isActive: true },
    { ...base('usr-arogya-resident', 'ten-arogya'), fullName: 'Dr. Pooja Kulkarni', email: 'resident@arogyacare.in', mobile: '9825011238', passwordDemo: 'demo123', designation: 'Junior Resident (MD Medicine)', departmentName: 'General Medicine', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-nurse', 'ten-arogya'), fullName: 'Sister Lincy Thomas', email: 'nurse@arogyacare.in', mobile: '9825011231', passwordDemo: 'demo123', designation: 'Nursing Supervisor', departmentName: 'General Medicine', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-labtech', 'ten-arogya'), fullName: 'Harshad Parmar', email: 'labtech@arogyacare.in', mobile: '9825011232', passwordDemo: 'demo123', designation: 'Senior Lab Technologist', departmentName: 'Pathology & Microbiology', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-path', 'ten-arogya'), fullName: 'Dr. Ananya Banerjee', email: 'pathologist@arogyacare.in', mobile: '9825011233', passwordDemo: 'demo123', designation: 'Chief Pathologist (MD)', departmentName: 'Pathology & Microbiology', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-pharm', 'ten-arogya'), fullName: 'Manish Joshi', email: 'pharmacy@arogyacare.in', mobile: '9825011234', passwordDemo: 'demo123', designation: 'Chief Pharmacist', departmentName: 'Clinical Pharmacy', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-pharm2', 'ten-arogya'), fullName: 'Ritu Dave', email: 'pharmacy2@arogyacare.in', mobile: '9825011239', passwordDemo: 'demo123', designation: 'Senior Duty Pharmacist', departmentName: 'Clinical Pharmacy', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-store', 'ten-arogya'), fullName: 'Dinesh Rathod', email: 'store@arogyacare.in', mobile: '9825011235', passwordDemo: 'demo123', designation: 'Central Store Manager', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-billing', 'ten-arogya'), fullName: 'Sneha Chawla', email: 'billing@arogyacare.in', mobile: '9825011236', passwordDemo: 'demo123', designation: 'Billing & Revenue Officer', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-tpa', 'ten-arogya'), fullName: 'Karanveer Malhotra', email: 'tpa@arogyacare.in', mobile: '9825011237', passwordDemo: 'demo123', designation: 'Insurance & TPA Coordinator', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-arogya-patient', 'ten-arogya'), fullName: 'Aarav Vyas (Patient)', email: 'patient@arogyacare.in', mobile: '9825099001', passwordDemo: 'demo123', designation: 'Patient Portal User', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    // Surya Tenant Users (including 3 doctors)
    { ...base('usr-surya-owner', 'ten-surya'), fullName: 'Dr. Arvind Kulkarni', email: 'owner@suryahealth.in', mobile: '9822044556', passwordDemo: 'demo123', designation: 'Founder & Chief Cardiologist', departmentName: 'Interventional Cardiology', isSuperAdmin: false, isActive: true, isDemoAccount: true },
    { ...base('usr-surya-doc2', 'ten-surya'), fullName: 'Dr. Sameer Joshi', email: 'sameer.joshi@suryahealth.in', mobile: '9822044557', passwordDemo: 'demo123', designation: 'Head of Emergency', departmentName: 'Emergency & Trauma', isSuperAdmin: false, isActive: true },
    { ...base('usr-surya-doc3', 'ten-surya'), fullName: 'Dr. Pallavi Gokhale', email: 'pallavi.gokhale@suryahealth.in', mobile: '9822044558', passwordDemo: 'demo123', designation: 'Consultant Pathologist', departmentName: 'Central Diagnostics Lab', isSuperAdmin: false, isActive: true },
  ];

  const memberships: Membership[] = [
    { ...base('mem-founder-super', 'platform'), userId: 'usr-founder-super', hospitalId: 'platform', branchId: 'platform', allowedBranchIds: ['platform'], roleIds: ['role-platform-super'], isActive: true },
    // Multi-role owner (Owner + Hospital Admin)
    { ...base('mem-arogya-owner', 'ten-arogya'), userId: 'usr-arogya-owner', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm', 'br-srt'], roleIds: ['role-ten-arogya-hospital_owner', 'role-ten-arogya-hospital_admin'], isActive: true },
    { ...base('mem-arogya-admin', 'ten-arogya'), userId: 'usr-arogya-admin', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm', 'br-srt'], roleIds: ['role-ten-arogya-hospital_admin'], isActive: true },
    { ...base('mem-arogya-rec', 'ten-arogya'), userId: 'usr-arogya-rec', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-reception'], isActive: true },
    // Multi-role doctor (Doctor + Hospital Admin) to demonstrate role switcher easily
    { ...base('mem-arogya-doc1', 'ten-arogya'), userId: 'usr-arogya-doc1', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm', 'br-srt'], roleIds: ['role-ten-arogya-doctor', 'role-ten-arogya-hospital_admin'], isActive: true },
    { ...base('mem-arogya-doc2', 'ten-arogya'), userId: 'usr-arogya-doc2', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-doctor'], isActive: true },
    { ...base('mem-arogya-doc3', 'ten-arogya'), userId: 'usr-arogya-doc3', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-doctor'], isActive: true },
    { ...base('mem-arogya-doc4', 'ten-arogya'), userId: 'usr-arogya-doc4', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-doctor'], isActive: true },
    { ...base('mem-arogya-doc5', 'ten-arogya'), userId: 'usr-arogya-doc5', hospitalId: 'hosp-arogya-1', branchId: 'br-srt', allowedBranchIds: ['br-srt'], roleIds: ['role-ten-arogya-doctor'], isActive: true },
    { ...base('mem-arogya-resident', 'ten-arogya'), userId: 'usr-arogya-resident', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-resident'], isActive: true },
    { ...base('mem-arogya-nurse', 'ten-arogya'), userId: 'usr-arogya-nurse', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-nurse'], isActive: true },
    { ...base('mem-arogya-labtech', 'ten-arogya'), userId: 'usr-arogya-labtech', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-lab_tech'], isActive: true },
    { ...base('mem-arogya-path', 'ten-arogya'), userId: 'usr-arogya-path', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm', 'br-srt'], roleIds: ['role-ten-arogya-pathologist'], isActive: true },
    { ...base('mem-arogya-pharm', 'ten-arogya'), userId: 'usr-arogya-pharm', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-pharmacist'], isActive: true },
    { ...base('mem-arogya-pharm2', 'ten-arogya'), userId: 'usr-arogya-pharm2', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-pharmacist'], isActive: true },
    { ...base('mem-arogya-store', 'ten-arogya'), userId: 'usr-arogya-store', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm', 'br-srt'], roleIds: ['role-ten-arogya-store_manager'], isActive: true },
    { ...base('mem-arogya-billing', 'ten-arogya'), userId: 'usr-arogya-billing', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-billing'], isActive: true },
    { ...base('mem-arogya-tpa', 'ten-arogya'), userId: 'usr-arogya-tpa', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-tpa_desk'], isActive: true },
    { ...base('mem-arogya-patient', 'ten-arogya'), userId: 'usr-arogya-patient', hospitalId: 'hosp-arogya-1', branchId: 'br-ahm', allowedBranchIds: ['br-ahm'], roleIds: ['role-ten-arogya-patient_portal'], isActive: true },
    // Surya memberships
    { ...base('mem-surya-owner', 'ten-surya'), userId: 'usr-surya-owner', hospitalId: 'hosp-surya-1', branchId: 'br-pun', allowedBranchIds: ['br-pun'], roleIds: ['role-ten-surya-hospital_owner', 'role-ten-surya-doctor'], isActive: true },
    { ...base('mem-surya-doc2', 'ten-surya'), userId: 'usr-surya-doc2', hospitalId: 'hosp-surya-1', branchId: 'br-pun', allowedBranchIds: ['br-pun'], roleIds: ['role-ten-surya-doctor'], isActive: true },
    { ...base('mem-surya-doc3', 'ten-surya'), userId: 'usr-surya-doc3', hospitalId: 'hosp-surya-1', branchId: 'br-pun', allowedBranchIds: ['br-pun'], roleIds: ['role-ten-surya-pathologist'], isActive: true },
  ];

  // 66 realistic Indian services across Arogya (46) & Surya (20)
  const arogyaCatalogSeed: [string, string, ServiceCategory, string, string, number, number][] = [
    ['OPD-GM-01', 'OPD Consultation — General Medicine (First Visit)', 'consultation', 'General Medicine', '999312', 0, 60000],
    ['OPD-GM-02', 'OPD Consultation — General Medicine (Follow-up)', 'consultation', 'General Medicine', '999312', 0, 40000],
    ['OPD-CARD-01', 'OPD Consultation — Senior Cardiologist', 'consultation', 'Cardiology', '999312', 0, 120000],
    ['OPD-PAED-01', 'OPD Consultation — Paediatrics', 'consultation', 'Paediatrics', '999312', 0, 70000],
    ['OPD-ORTHO-01', 'OPD Consultation — Orthopaedics', 'consultation', 'Orthopaedics', '999312', 0, 80000],
    ['OPD-OBG-01', 'OPD Consultation — Obstetrics & Gynaecology', 'consultation', 'Obstetrics & Gynaecology', '999312', 0, 80000],
    ['OPD-ER-01', 'Emergency Casualty Triage & Assessment', 'consultation', 'General Medicine', '999312', 0, 100000],
    ['LAB-CBC-01', 'Complete Blood Count (CBC with ESR)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 45000],
    ['LAB-LFT-01', 'Liver Function Test (LFT Profile)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 95000],
    ['LAB-KFT-01', 'Kidney Function Test (KFT / RFT)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 85000],
    ['LAB-LIP-01', 'Fasting Lipid Profile', 'laboratory', 'Pathology & Microbiology', '999319', 0, 75000],
    ['LAB-HBA1C', 'Glycosylated Haemoglobin (HbA1c)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 65000],
    ['LAB-TSH-01', 'Thyroid Profile Total (T3, T4, TSH)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 90000],
    ['LAB-FBS-01', 'Fasting Blood Sugar (FBS)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 12000],
    ['LAB-PPBS-01', 'Post Prandial Blood Sugar (PPBS)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 12000],
    ['LAB-CRP-01', 'C-Reactive Protein (CRP Quantitative)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 55000],
    ['LAB-DENG-01', 'Dengue NS1 Antigen + IgM/IgG Combo', 'laboratory', 'Pathology & Microbiology', '999319', 0, 120000],
    ['LAB-URINE-01', 'Urine Routine & Microscopy', 'laboratory', 'Pathology & Microbiology', '999319', 0, 22000],
    ['LAB-CULT-01', 'Blood Culture & Sensitivity (Automated)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 145000],
    ['LAB-TROP-01', 'Troponin-I Quantitative (High Sensitivity)', 'laboratory', 'Pathology & Microbiology', '999319', 0, 160000],
    ['LAB-VITD-01', '25-OH Vitamin D3 Assay', 'laboratory', 'Pathology & Microbiology', '999319', 0, 135000],
    ['LAB-VITB12', 'Vitamin B12 Cyanocobalamin', 'laboratory', 'Pathology & Microbiology', '999319', 0, 110000],
    ['RAD-XRAY-01', 'Digital X-Ray Chest PA View', 'radiology', 'General Medicine', '999319', 0, 45000],
    ['RAD-XRAY-02', 'Digital X-Ray Knee AP & Lateral', 'radiology', 'Orthopaedics', '999319', 0, 65000],
    ['RAD-USG-01', 'Ultrasound Whole Abdomen & Pelvis', 'radiology', 'General Medicine', '999319', 0, 160000],
    ['RAD-CT-01', 'CT Scan Brain Plain (Non-Contrast)', 'radiology', 'General Medicine', '999319', 0, 320000],
    ['RAD-CT-02', 'HRCT Chest (High Resolution)', 'radiology', 'General Medicine', '999319', 0, 480000],
    ['RAD-MRI-01', 'MRI Brain with Screening', 'radiology', 'General Medicine', '999319', 0, 750000],
    ['RAD-ECHO-01', '2D Echocardiography with Colour Doppler', 'radiology', 'Cardiology', '999319', 0, 240000],
    ['RAD-ECG-01', '12-Lead Resting ECG', 'radiology', 'Cardiology', '999319', 0, 35000],
    ['PROC-NEB-01', 'Nebulisation Sitting (With Medication)', 'procedure', 'General Medicine', '999311', 0, 25000],
    ['PROC-DRESS-01', 'Sterile Wound Dressing (Minor)', 'procedure', 'Orthopaedics', '999311', 0, 40000],
    ['PROC-PLAST-01', 'Below-Knee POP Cast Application', 'procedure', 'Orthopaedics', '999311', 0, 180000],
    ['PROC-IV-01', 'IV Cannulation & Infusion Administration', 'procedure', 'General Medicine', '999311', 0, 30000],
    ['PROC-TMT-01', 'Treadmill Stress Test (TMT)', 'procedure', 'Cardiology', '999311', 0, 220000],
    ['PROC-CATH-01', 'Coronary Angiography (Radial Route)', 'procedure', 'Cardiology', '999311', 0, 1650000],
    ['ROOM-GW-01', 'General Ward Bed Charges (Per Day)', 'room_bed', 'General Medicine', '999311', 0, 180000],
    ['ROOM-SEMI-01', 'Twin-Sharing Semi-Private Room (Per Day)', 'room_bed', 'General Medicine', '999311', 0, 320000],
    ['ROOM-PVT-01', 'Private AC Room Charges (Per Day)', 'room_bed', 'Obstetrics & Gynaecology', '999311', 5, 520000],
    ['ROOM-ICU-01', 'Cardiac / Medical ICU Bed (Per Day)', 'room_bed', 'Cardiology', '999311', 0, 850000],
    ['PKG-MHC-01', 'Arogya Comprehensive Health Checkup', 'package', 'General Medicine', '999319', 0, 349900],
    ['PKG-CARD-01', 'Executive Cardiac Screening Package', 'package', 'Cardiology', '999319', 0, 549900],
    ['PKG-DEL-01', 'Normal Delivery Package (3 Days Stay)', 'package', 'Obstetrics & Gynaecology', '999311', 0, 3800000],
    ['PKG-LSCS-01', 'Caesarean Section (LSCS) Standard Package', 'package', 'Obstetrics & Gynaecology', '999311', 0, 5800000],
    ['PKG-TKR-01', 'Total Knee Replacement Package (Single)', 'package', 'Orthopaedics', '999311', 0, 16500000],
    ['PKG-CAT-01', 'Phaco Cataract Surgery Package (Indian IOL)', 'package', 'General Medicine', '999311', 0, 2200000],
  ];

  const suryaCatalogSeed: [string, string, ServiceCategory, string, string, number, number][] = [
    ['SY-OPD-CARD', 'OPD Consultation — Interventional Cardiology', 'consultation', 'Interventional Cardiology', '999312', 0, 150000],
    ['SY-OPD-ER', 'Trauma & Emergency First Assessment', 'consultation', 'Emergency & Trauma', '999312', 0, 110000],
    ['SY-LAB-CBC', 'Complete Blood Count (CBC)', 'laboratory', 'Central Diagnostics Lab', '999319', 0, 42000],
    ['SY-LAB-TROP', 'High-Sensitivity Troponin T', 'laboratory', 'Central Diagnostics Lab', '999319', 0, 180000],
    ['SY-LAB-DIMER', 'D-Dimer Quantitative', 'laboratory', 'Central Diagnostics Lab', '999319', 0, 140000],
    ['SY-LAB-PTINR', 'Coagulation Profile (PT / INR)', 'laboratory', 'Central Diagnostics Lab', '999319', 0, 55000],
    ['SY-LAB-ABG', 'Arterial Blood Gas (ABG) Analysis', 'laboratory', 'Central Diagnostics Lab', '999319', 0, 120000],
    ['SY-LAB-KFT', 'Renal Function Panel (KFT)', 'laboratory', 'Central Diagnostics Lab', '999319', 0, 88000],
    ['SY-LAB-LFT', 'Hepatic Panel (LFT)', 'laboratory', 'Central Diagnostics Lab', '999319', 0, 92000],
    ['SY-LAB-LIPID', 'Lipid Profile Extended', 'laboratory', 'Central Diagnostics Lab', '999319', 0, 80000],
    ['SY-RAD-ECG', '12-Lead Digital ECG', 'radiology', 'Interventional Cardiology', '999319', 0, 40000],
    ['SY-RAD-ECHO', '2D Echo + Strain Imaging', 'radiology', 'Interventional Cardiology', '999319', 0, 280000],
    ['SY-RAD-CTANG', 'CT Coronary Angiogram (128-Slice)', 'radiology', 'Interventional Cardiology', '999319', 0, 950000],
    ['SY-RAD-XRAY', 'Portable Chest X-Ray (ICU)', 'radiology', 'Emergency & Trauma', '999319', 0, 65000],
    ['SY-PROC-CAG', 'Coronary Angiography', 'procedure', 'Interventional Cardiology', '999311', 0, 1800000],
    ['SY-PROC-PTCA', 'Primary Angioplasty (Single Stent DES)', 'procedure', 'Interventional Cardiology', '999311', 0, 14500000],
    ['SY-PROC-HOLT', '24-Hour Holter ECG Monitoring', 'procedure', 'Interventional Cardiology', '999311', 0, 320000],
    ['SY-ROOM-CCU', 'Coronary Care Unit Bed (Per Day)', 'room_bed', 'Interventional Cardiology', '999311', 0, 920000],
    ['SY-ROOM-PVT', 'Deluxe Cardiac Recovery Room (Per Day)', 'room_bed', 'Interventional Cardiology', '999311', 5, 620000],
    ['SY-PKG-HEART', 'Surya Preventive Heart Checkup', 'package', 'Interventional Cardiology', '999319', 0, 650000],
  ];

  const services: Service[] = [];
  const priceVersions: PriceVersion[] = [];

  const priceListMultipliers: Record<PriceListType, number> = {
    cash: 1.0,
    corporate: 0.9,
    tpa: 1.15,
    pmjay: 0.7,
    staff: 0.5,
  };

  function seedServicesForTenant(
    tenantId: string,
    hospitalId: string,
    items: typeof arogyaCatalogSeed
  ) {
    items.forEach(([code, name, category, departmentName, sacHsnCode, gstPercent, basePaise], idx) => {
      const sid = `srv-${tenantId}-${idx + 1}`;
      services.push({
        ...base(sid, tenantId),
        hospitalId,
        code,
        name,
        category,
        departmentName,
        sacHsnCode,
        gstPercent,
        isActive: true,
      });
      (Object.keys(priceListMultipliers) as PriceListType[]).forEach((plist) => {
        const amt = Math.round((basePaise * priceListMultipliers[plist]) / 100) * 100;
        priceVersions.push({
          ...base(`pv-${sid}-${plist}-v1`, tenantId),
          serviceId: sid,
          priceList: plist,
          amountPaise: amt,
          effectiveFrom: SEED_TS,
          supersededAt: null,
          changeReason: 'Initial FY 2026-27 tariff schedule',
          isCurrent: true,
        });
      });
    });
  }

  seedServicesForTenant('ten-arogya', 'hosp-arogya-1', arogyaCatalogSeed);
  seedServicesForTenant('ten-surya', 'hosp-surya-1', suryaCatalogSeed);

  // Sample historical invoices referencing pinned PriceVersions to prove price-change immutability
  const firstSrv = services[0];
  const firstPv = priceVersions.find((p) => p.serviceId === firstSrv.id && p.priceList === 'cash')!;
  const labSrv = services[7];
  const labPv = priceVersions.find((p) => p.serviceId === labSrv.id && p.priceList === 'cash')!;
  const invoices: Invoice[] = [
    {
      ...base('inv-ahm-0001', 'ten-arogya', 'usr-arogya-billing'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      invoiceNumber: 'INV/AHM/2026-27/00001',
      patientName: 'Aarav Vyas',
      uhid: 'AHM/2026-27/00001',
      billedAt: '2026-04-02T11:30:00.000Z',
      status: 'paid',
      totalPaise: firstPv.amountPaise + labPv.amountPaise,
    },
  ];
  const invoiceLines: InvoiceLine[] = [
    {
      ...base('invl-1', 'ten-arogya', 'usr-arogya-billing'),
      invoiceId: 'inv-ahm-0001',
      serviceId: firstSrv.id,
      serviceName: firstSrv.name,
      priceVersionId: firstPv.id,
      priceList: 'cash',
      quantity: 1,
      unitPricePaise: firstPv.amountPaise,
      gstPercent: firstSrv.gstPercent,
      lineTotalPaise: firstPv.amountPaise,
    },
    {
      ...base('invl-2', 'ten-arogya', 'usr-arogya-billing'),
      invoiceId: 'inv-ahm-0001',
      serviceId: labSrv.id,
      serviceName: labSrv.name,
      priceVersionId: labPv.id,
      priceList: 'cash',
      quantity: 1,
      unitPricePaise: labPv.amountPaise,
      gstPercent: labSrv.gstPercent,
      lineTotalPaise: labPv.amountPaise,
    },
  ];

  // Numbering configs per branch (gap-free per series & FY)
  const entityTypes: { type: NumberingEntityType; suffix: string; next: number }[] = [
    { type: 'uhid', suffix: '', next: 31 },
    { type: 'bill', suffix: 'INV-', next: 2 },
    { type: 'opd_bill', suffix: 'OPD-', next: 3 },
    { type: 'pharm_bill', suffix: 'PHB-', next: 2 },
    { type: 'lab_bill', suffix: 'LBB-', next: 1 },
    { type: 'ipd_bill', suffix: 'IPB-', next: 3 },
    { type: 'receipt', suffix: 'RCPT-', next: 3 },
    { type: 'credit_note', suffix: 'CN-', next: 1 },
    { type: 'refund', suffix: 'REF-', next: 2 },
    { type: 'cashier_close', suffix: 'CLS-', next: 1 },
    { type: 'claim', suffix: 'CLM-', next: 6 },
    { type: 'lab_accession', suffix: 'LAB-', next: 1 },
    { type: 'ipd', suffix: 'IPD-', next: 106 },
  ];
  const numberingConfigs: NumberingConfig[] = branches.flatMap((b) =>
    entityTypes.map((et) => ({
      ...base(`num-${b.id}-${et.type}`, b.tenantId),
      hospitalId: b.hospitalId,
      branchId: b.id,
      entityType: et.type,
      prefix: `${et.suffix}${b.code}`,
      financialYear: '2026-27',
      padding: 5,
      nextSequence: et.next,
    }))
  );

  // 42 realistic Indian patients (28 in Arogya, 14 in Surya)
  const arogyaPatientNames = [
    'Aarav Vyas', 'Diya Parmar', 'Kishanbhai Modi', 'Bhavna Jadeja', 'Pranav Dave',
    'Riddhi Panchal', 'Hitesh Chavda', 'Nirali Acharya', 'Yashwant Gohil', 'Komal Rathod',
    'Dhruv Kansara', 'Sonal Bhatt', 'Jignesh Thakkar', 'Mitali Soni', 'Parthiv Trivedi',
    'Vaishali Chauhan', 'Nikhil Pandya', 'Heena Makwana', 'Darshan Rajput', 'Purvi Zala',
    'Chirag Kapadia', 'Anjali Kothari', 'Sanket Vaghela', 'Tanvi Sheth', 'Mahesh Prajapati',
    'Krupa Barot', 'Rakesh Gandhi', 'Shruti Oza',
  ];
  const suryaPatientNames = [
    'Omkar Deshpande', 'Snehal Bhosale', 'Rutuja Patwardhan', 'Abhijit Sawant', 'Pradnya Pawar',
    'Mandar Shinde', 'Ashwini Mane', 'Tushar Salunkhe', 'Gauri Phadke', 'Yogesh Kadam',
    'Tejaswini More', 'Swapnil Gaikwad', 'Pallavi Chitale', 'Nitin Jadhav',
  ];
  const bloodGroups = ['O+', 'B+', 'A+', 'AB+', 'O-', 'B-'];
  const payerClasses: PriceListType[] = ['cash', 'tpa', 'corporate', 'pmjay', 'cash'];

  const patients: Patient[] = [
    ...arogyaPatientNames.map((fullName, i) => {
      const isSurat = i >= 20;
      const branchId = isSurat ? 'br-srt' : 'br-ahm';
      const code = isSurat ? 'SRT' : 'AHM';
      return {
        ...base(`pat-arogya-${i + 1}`, 'ten-arogya'),
        hospitalId: 'hosp-arogya-1',
        branchId,
        uhid: `${code}/2026-27/${String(i + 1).padStart(5, '0')}`,
        fullName,
        sex: (i % 2 === 0 ? 'M' : 'F') as 'M' | 'F',
        dob: `${1965 + (i % 45)}-0${(i % 9) + 1}-1${i % 9}`,
        ageYears: 2026 - (1965 + (i % 45)),
        mobile: `98250${String(99001 + i).padStart(5, '0')}`,
        city: isSurat ? 'Surat' : 'Ahmedabad',
        pinCode: isSurat ? '395009' : '380009',
        abhaNumber: i % 3 === 0 ? `91-4421-8801-${String(1000 + i)}` : undefined,
        abhaAddress: i % 3 === 0 ? `${fullName.toLowerCase().replace(/\s+/g, '.')}@abdm` : undefined,
        bloodGroup: bloodGroups[i % bloodGroups.length],
        allergies: i % 4 === 0 ? ['Penicillin'] : i % 7 === 0 ? ['Sulfa drugs'] : [],
        alerts: i % 6 === 0 ? ['Diabetic — check fasting glucose'] : [],
        payerClass: payerClasses[i % payerClasses.length],
        isRestrictedScope: i >= 24, // last 4 Surat patients flagged as restricted-scope for Break-Glass testing
      };
    }),
    ...suryaPatientNames.map((fullName, i) => ({
      ...base(`pat-surya-${i + 1}`, 'ten-surya'),
      hospitalId: 'hosp-surya-1',
      branchId: 'br-pun',
      uhid: `PUN/2026-27/${String(i + 1).padStart(5, '0')}`,
      fullName,
      sex: (i % 2 === 0 ? 'M' : 'F') as 'M' | 'F',
      dob: `${1968 + (i % 40)}-0${(i % 9) + 1}-1${i % 9}`,
      ageYears: 2026 - (1968 + (i % 40)),
      mobile: `98220${String(77001 + i).padStart(5, '0')}`,
      city: 'Pune',
      pinCode: '411005',
      abhaNumber: i % 2 === 0 ? `91-5531-7201-${String(2000 + i)}` : undefined,
      bloodGroup: bloodGroups[i % bloodGroups.length],
      allergies: i % 5 === 0 ? ['Aspirin sensitivity'] : [],
      alerts: i % 4 === 0 ? ['Post-PTCA follow-up'] : [],
      payerClass: payerClasses[i % payerClasses.length],
      isRestrictedScope: false,
    })),
  ];

  const breakGlassEvents: BreakGlassEvent[] = [
    {
      ...base('bg-1', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      patientId: 'pat-arogya-25',
      patientName: 'Mahesh Prajapati',
      patientUhid: 'SRT/2026-27/00025',
      actorId: 'usr-arogya-doc1',
      actorName: 'Dr. Kavita Deshmukh',
      actorRole: 'Doctor',
      reason: 'Emergency cardiac consult referral from Surat casualty; patient transferred to Ahmedabad.',
      accessedAt: '2026-04-03T06:45:00.000Z',
      status: 'pending_review',
    },
  ];

  const auditEvents: AuditEvent[] = [
    {
      ...base('aud-1', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      actorId: 'usr-arogya-doc1',
      actorName: 'Dr. Kavita Deshmukh',
      actorRole: 'Doctor',
      action: 'break_glass',
      resource: 'patients',
      recordId: 'pat-arogya-25',
      summary: 'Break-glass patient view granted for Mahesh Prajapati (SRT/2026-27/00025)',
      reason: 'Emergency cardiac consult referral from Surat casualty; patient transferred to Ahmedabad.',
      timestamp: '2026-04-03T06:45:00.000Z',
      sequence: 2,
    },
    {
      ...base('aud-2', 'ten-arogya', 'usr-arogya-admin'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      actorId: 'usr-arogya-admin',
      actorName: 'Meera Trivedi',
      actorRole: 'Hospital Admin',
      action: 'create',
      resource: 'services',
      recordId: 'srv-ten-arogya-1',
      summary: 'Initialised FY 2026-27 Service Catalogue & Price Versions (46 services)',
      timestamp: SEED_TS,
      sequence: 1,
    },
  ];

  const step2 = buildStep2SeedData(patients, services, priceVersions);
  const step3 = buildStep3SeedData(patients, step2.appointments, services, priceVersions);
  const { extraCharges: step3Charges, ...step3Collections } = step3;
  step2.charges.push(...step3Charges);
  const step4 = buildStep4SeedData(services, patients);
  const step5 = buildStep5SeedData(patients);
  const { extraCharges: step5Charges, ...step5Collections } = step5;
  step2.charges.push(...step5Charges);
  const step6 = buildStep6SeedData(patients);
  const step7 = buildStep7SeedData(patients);
  patients.push(step7.unknownErPat);
  step4.storeItems.push(...step7.extraStoreItems);
  step4.stockBatches.push(...step7.extraStockBatches);
  const step8 = buildStep8SeedData(patients);
  const step9 = buildStep9SeedData();
  patients.push(...step9.extraPatients);
  step2.consents.push(...step9.extraConsents);
  step2.charges.push(...step9.extraCharges);
  const step9b = buildStep9bSeedData(patients, services, priceVersions);
  services.push(...step9b.extraServices);
  priceVersions.push(...step9b.extraPriceVersions);
  step2.appointments.push(...step9b.extraAppointments);
  step2.charges.push(...step9b.extraCharges);
  step5Collections.billingDocuments.push(...step9b.extraBillingDocs);
  step5Collections.paymentRecords.push(...step9b.extraPayments);
  const step10 = buildStep10SeedData(patients);
  patients.push(...step10.extraMinorPatients);

  return {
    schemaVersion: 11,
    auditSequence: 2,
    tenants,
    hospitals,
    branches,
    departments,
    beds,
    roles,
    users,
    memberships,
    services,
    priceVersions,
    invoices,
    invoiceLines,
    numberingConfigs,
    patients,
    ...step2,
    mergeRequests: [],
    ...step3Collections,
    ...step4,
    ...step5Collections,
    ...step6,
    erEncounters: step7.erEncounters,
    icuFlowsheets: step7.icuFlowsheets,
    news2Alerts: step7.news2Alerts,
    otRooms: step7.otRooms,
    otBookings: step7.otBookings,
    radReportTemplates: step7.radReportTemplates,
    radOrders: step7.radOrders,
    ...step8,
    aiFeatureConfigs: step9.aiFeatureConfigs,
    aiInteractionLogs: step9.aiInteractionLogs,
    scheduledReports: step9.scheduledReports,
    patientPortalPrefs: step9.patientPortalPrefs,
    otpChallenges: step9.otpChallenges,
    teleconsultSchedules: step9b.teleconsultSchedules,
    teleconsultPolicies: step9b.teleconsultPolicies,
    teleconsultSessions: step9b.teleconsultSessions,
    teleconsultMessages: step9b.teleconsultMessages,
    teleconsultSharedFiles: step9b.teleconsultSharedFiles,
    teleconsultNotifications: step9b.teleconsultNotifications,
    abdmCareContexts: step10.abdmCareContexts,
    abdmConsentArtefacts: step10.abdmConsentArtefacts,
    dpdpRequests: step10.dpdpRequests,
    dpdpBreachLogs: step10.dpdpBreachLogs,
    dpdpRetentionRules: step10.dpdpRetentionRules,
    offlineSyncQueue: step10.offlineSyncQueue,
    breakGlassEvents,
    auditEvents,
  };
}
