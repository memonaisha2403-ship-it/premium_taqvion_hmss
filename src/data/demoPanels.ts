import type { DemoPanelDefinition } from '../types/demoAccess';

export const DEMO_TENANT_ID = 'ten-arogya';
export const DEMO_HOSPITAL_ID = 'hosp-arogya-1';
export const DEMO_BRANCH_ID = 'br-ahm';
export const DEMO_PUBLIC_LOGIN_URL = 'https://tacvnhms.site/demo-login';

export const DEMO_PANEL_CATALOG: DemoPanelDefinition[] = [
  {
    id: 'hospital_owner',
    label: 'Hospital Owner',
    shortLabel: 'Owner',
    description: 'Executive revenue KPIs, occupancy, multi-branch analytics, and operations overview.',
    category: 'Management',
    backingRoleCode: 'hospital_owner',
    backingUserId: 'usr-arogya-owner',
    defaultRoute: '/analytics/owner',
    allowedRoutePrefixes: [
      '/',
      '/analytics/owner',
      '/analytics/data-quality',
      '/opd/reports',
      '/billing',
      '/insurance',
      '/patients',
      '/admin/organization',
      '/governance/audit',
      '/governance/break-glass',
      '/ai-assistant',
      '/ecosystem',
      '/training',
    ],
  },
  {
    id: 'hospital_admin',
    label: 'Hospital Admin',
    shortLabel: 'Admin',
    description: 'Departments, beds, tariffs, users/roles, branding, numbering, checklists & compliance.',
    category: 'Management',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/admin/organization',
    allowedRoutePrefixes: [
      '/',
      '/admin/organization',
      '/admin/users-roles',
      '/admin/services',
      '/admin/numbering',
      '/admin/branding',
      '/admin/emr-templates',
      '/admin/checklist',
      '/patients',
      '/opd/reports',
      '/analytics/data-quality',
      '/governance/compliance',
      '/governance/audit',
      '/governance/break-glass',
      '/support/grievance',
      '/ecosystem',
      '/training',
    ],
  },
  {
    id: 'doctor',
    label: 'Doctor',
    shortLabel: 'Doctor',
    description: 'OPD workbench, SOAP notes, e-prescriptions, results inbox, IPD rounds & telemedicine.',
    category: 'Clinical',
    backingRoleCode: 'doctor',
    backingUserId: 'usr-arogya-doc1',
    defaultRoute: '/emr/home',
    allowedRoutePrefixes: [
      '/',
      '/emr/home',
      '/emr/encounter',
      '/emr/results',
      '/patients',
      '/opd/appointments',
      '/opd/schedules',
      '/waiting-room',
      '/telemedicine',
      '/teleconsult/doctor',
      '/ipd',
      '/lis',
      '/radiology',
      '/ai-assistant',
      '/ecosystem',
    ],
  },
  {
    id: 'resident',
    label: 'Resident Doctor',
    shortLabel: 'Resident',
    description: 'Ward rounds, progress notes, draft orders, ER/ICU workflows & patient charts.',
    category: 'Clinical',
    backingRoleCode: 'resident',
    backingUserId: 'usr-arogya-resident',
    defaultRoute: '/emr/home',
    allowedRoutePrefixes: [
      '/',
      '/emr/home',
      '/emr/encounter',
      '/emr/results',
      '/patients',
      '/opd/appointments',
      '/waiting-room',
      '/ipd',
      '/er',
      '/icu',
      '/ecosystem',
    ],
  },
  {
    id: 'reception',
    label: 'Reception / OPD',
    shortLabel: 'Reception',
    description: 'Patient registration, UHID cards, OPD appointments, schedules & waiting-room board.',
    category: 'Operations',
    backingRoleCode: 'reception',
    backingUserId: 'usr-arogya-rec',
    defaultRoute: '/opd/appointments',
    allowedRoutePrefixes: [
      '/',
      '/patients',
      '/opd/appointments',
      '/opd/schedules',
      '/waiting-room',
      '/opd/waiting-board',
      '/opd/reports',
      '/billing',
      '/telemedicine',
      '/ecosystem',
    ],
  },
  {
    id: 'patient_portal',
    label: 'Patient Portal',
    shortLabel: 'Patient',
    description: 'Self-service synthetic patient portal: released lab reports, Rx, appointments & bills.',
    category: 'Patient',
    backingRoleCode: 'patient_portal',
    backingUserId: 'usr-arogya-patient',
    defaultRoute: '/portal',
    allowedRoutePrefixes: ['/portal'],
  },
  {
    id: 'lab_tech',
    label: 'Laboratory (Technician)',
    shortLabel: 'Lab Tech',
    description: 'Specimen accessioning, barcodes, result entry, draft PDF preview & IQC tracking.',
    category: 'Diagnostics',
    backingRoleCode: 'lab_tech',
    backingUserId: 'usr-arogya-labtech',
    defaultRoute: '/lis',
    allowedRoutePrefixes: ['/', '/lis', '/patients', '/emr/results', '/ecosystem'],
  },
  {
    id: 'pathologist',
    label: 'Laboratory (Pathologist)',
    shortLabel: 'Pathologist',
    description: 'Dual-user validation, final report release, corrected report chain & PDF verification.',
    category: 'Diagnostics',
    backingRoleCode: 'pathologist',
    backingUserId: 'usr-arogya-path',
    defaultRoute: '/lis',
    allowedRoutePrefixes: ['/', '/lis', '/patients', '/emr/results', '/ecosystem'],
  },
  {
    id: 'pharmacy',
    label: 'Pharmacy',
    shortLabel: 'Pharmacy',
    description: 'FEFO batch dispensing, signed Rx fulfilment, near-expiry alerts & H1/narcotic register.',
    category: 'Operations',
    backingRoleCode: 'pharmacist',
    backingUserId: 'usr-arogya-pharm',
    defaultRoute: '/pharmacy',
    allowedRoutePrefixes: ['/', '/pharmacy', '/patients', '/ecosystem'],
  },
  {
    id: 'store',
    label: 'Central Store',
    shortLabel: 'Store',
    description: 'Indents, POs, GRN 3-way match, vendor ledger & stock adjustments.',
    category: 'Operations',
    backingRoleCode: 'store_manager',
    backingUserId: 'usr-arogya-store',
    defaultRoute: '/store',
    allowedRoutePrefixes: ['/', '/store', '/ecosystem'],
  },
  {
    id: 'billing',
    label: 'Billing & Revenue',
    shortLabel: 'Billing',
    description: 'OPD/IPD/Lab/Pharmacy bills, receipts, advances, credit notes & cashier closing.',
    category: 'Operations',
    backingRoleCode: 'billing',
    backingUserId: 'usr-arogya-billing',
    defaultRoute: '/billing',
    allowedRoutePrefixes: ['/', '/billing', '/patients', '/opd/reports', '/ecosystem'],
  },
  {
    id: 'tpa_desk',
    label: 'Insurance / TPA Desk',
    shortLabel: 'TPA Desk',
    description: 'Pre-authorisation, claims packages & insurer settlement reconciliation.',
    category: 'Operations',
    backingRoleCode: 'tpa_desk',
    backingUserId: 'usr-arogya-tpa',
    defaultRoute: '/insurance',
    allowedRoutePrefixes: ['/', '/insurance', '/billing', '/patients', '/ipd', '/ecosystem'],
  },
  {
    id: 'nursing',
    label: 'Nursing & IPD',
    shortLabel: 'Nursing',
    description: 'IPD admissions, bed board, MAR administration, vitals/IO, SBAR & discharge checklist.',
    category: 'Clinical',
    backingRoleCode: 'nurse',
    backingUserId: 'usr-arogya-nurse',
    defaultRoute: '/ipd',
    allowedRoutePrefixes: ['/', '/ipd', '/er', '/icu', '/patients', '/support/dietary', '/ecosystem'],
  },
  {
    id: 'diet_kitchen',
    label: 'Diet Kitchen',
    shortLabel: 'Dietary',
    description: 'Therapeutic diet orders, meal prep sheets, allergy alerts & kitchen dispatch.',
    category: 'Support',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/support/dietary',
    allowedRoutePrefixes: ['/', '/support/dietary', '/patients', '/ecosystem'],
    extraPermissions: ['dietary.view', 'dietary.create', 'dietary.update', 'dietary.print'],
  },
  {
    id: 'ot',
    label: 'OT (Operation Theatre)',
    shortLabel: 'OT',
    description: 'Surgical scheduling, theatre allocation, pre-op checklist & operative logs.',
    category: 'Clinical',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/ot',
    allowedRoutePrefixes: ['/', '/ot', '/patients', '/ipd', '/ecosystem'],
    extraPermissions: ['ot.view', 'ot.create', 'ot.update', 'ot.approve', 'ot.print'],
  },
  {
    id: 'er_icu',
    label: 'ER & ICU',
    shortLabel: 'ER / ICU',
    description: 'Emergency triage, NEWS2 escalations, ICU flowsheet & critical care monitoring.',
    category: 'Clinical',
    backingRoleCode: 'nurse',
    backingUserId: 'usr-arogya-nurse',
    defaultRoute: '/er',
    allowedRoutePrefixes: ['/', '/er', '/icu', '/patients', '/ipd', '/ecosystem'],
    extraPermissions: ['er.view', 'er.create', 'er.update', 'icu.view', 'icu.create', 'icu.update'],
  },
  {
    id: 'radiology',
    label: 'Radiology',
    shortLabel: 'Radiology',
    description: 'Imaging worklist, modality scheduling, structured reporting & final report sign-off.',
    category: 'Diagnostics',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/radiology',
    allowedRoutePrefixes: ['/', '/radiology', '/patients', '/ecosystem'],
    extraPermissions: ['radiology.view', 'radiology.create', 'radiology.update', 'radiology.sign', 'radiology.print'],
  },
  {
    id: 'blood_bank',
    label: 'Blood Bank',
    shortLabel: 'Blood Bank',
    description: 'Donor registry, blood component inventory, crossmatch & transfusion reactions.',
    category: 'Support',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/support/blood-bank',
    allowedRoutePrefixes: ['/', '/support/blood-bank', '/patients', '/ecosystem'],
    extraPermissions: ['blood_bank.view', 'blood_bank.create', 'blood_bank.update', 'blood_bank.approve'],
  },
  {
    id: 'cssd',
    label: 'CSSD',
    shortLabel: 'CSSD',
    description: 'Sterilisation cycles, instrument sets, biological indicators & batch recalls.',
    category: 'Support',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/support/cssd',
    allowedRoutePrefixes: ['/', '/support/cssd', '/ecosystem'],
    extraPermissions: ['cssd.view', 'cssd.create', 'cssd.update', 'cssd.approve'],
  },
  {
    id: 'housekeeping',
    label: 'Housekeeping & Linen',
    shortLabel: 'Housekeeping',
    description: 'Bed turnaround tasks, cleaning checklists, linen logs & BMW tracking.',
    category: 'Support',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/support/housekeeping',
    allowedRoutePrefixes: ['/', '/support/housekeeping', '/ecosystem'],
    extraPermissions: ['housekeeping.view', 'housekeeping.create', 'housekeeping.update'],
  },
  {
    id: 'biomedical',
    label: 'Biomedical Engineering',
    shortLabel: 'Biomedical',
    description: 'Medical equipment inventory, calibration alerts, PM schedules & breakdowns.',
    category: 'Support',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/support/biomedical',
    allowedRoutePrefixes: ['/', '/support/biomedical', '/ecosystem'],
    extraPermissions: ['biomedical.view', 'biomedical.create', 'biomedical.update'],
  },
  {
    id: 'ambulance',
    label: 'Ambulance & Fleet',
    shortLabel: 'Ambulance',
    description: 'Fleet readiness, emergency trip dispatch & transport logs.',
    category: 'Support',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/support/ambulance',
    allowedRoutePrefixes: ['/', '/support/ambulance', '/ecosystem'],
    extraPermissions: ['ambulance.view', 'ambulance.create', 'ambulance.update'],
  },
  {
    id: 'hr_payroll',
    label: 'HR & Payroll',
    shortLabel: 'HR / Payroll',
    description: 'Employee directory, shift rosters, attendance, leave & licence compliance.',
    category: 'Support',
    backingRoleCode: 'hospital_admin',
    backingUserId: 'usr-arogya-admin',
    defaultRoute: '/support/hr-payroll',
    allowedRoutePrefixes: ['/', '/support/hr-payroll', '/ecosystem'],
    extraPermissions: ['hr_payroll.view', 'hr_payroll.create', 'hr_payroll.update', 'hr_payroll.export', 'hr_payroll.print'],
  },
];

export const ALL_DEMO_PANEL_IDS: string[] = DEMO_PANEL_CATALOG.map((p) => p.id);

export const DEMO_PANEL_MAP: Record<string, DemoPanelDefinition> = Object.fromEntries(
  DEMO_PANEL_CATALOG.map((p) => [p.id, p])
);

export function getDemoPanelById(panelId: string | undefined | null): DemoPanelDefinition | undefined {
  if (!panelId) return undefined;
  return DEMO_PANEL_MAP[panelId];
}

export function isValidDemoPanelId(panelId: string): boolean {
  return Boolean(DEMO_PANEL_MAP[panelId]);
}

function matchesRoutePrefix(pathname: string, prefix: string): boolean {
  if (prefix === '/') return pathname === '/';
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isRouteAllowedForDemoPanels(
  pathname: string,
  allowedPanelIds: string[] | undefined,
  activePanelId?: string | null
): boolean {
  // Never allow Founder / Platform Administration routes inside demo access
  if (pathname === '/platform' || pathname.startsWith('/platform/')) {
    return false;
  }
  // Demo panel hub & training/exhibition overview are always accessible to authenticated demo users
  if (pathname === '/demo/panels' || pathname === '/ecosystem' || pathname === '/training') {
    return true;
  }
  const allowed = (allowedPanelIds ?? []).filter((id) => Boolean(DEMO_PANEL_MAP[id]));
  if (allowed.length === 0) return false;

  // Check active panel first, then any authorized panel (so switching works naturally)
  const checkIds =
    activePanelId && allowed.includes(activePanelId)
      ? [activePanelId, ...allowed.filter((id) => id !== activePanelId)]
      : allowed;

  return checkIds.some((id) => {
    const def = DEMO_PANEL_MAP[id];
    if (!def) return false;
    return def.allowedRoutePrefixes.some((prefix) => matchesRoutePrefix(pathname, prefix));
  });
}

export function isRouteAllowedForActiveDemoPanel(
  pathname: string,
  activePanelId: string | undefined | null
): boolean {
  if (pathname === '/platform' || pathname.startsWith('/platform/')) return false;
  if (pathname === '/demo/panels') return true;
  const def = getDemoPanelById(activePanelId);
  if (!def) return false;
  return def.allowedRoutePrefixes.some((prefix) => matchesRoutePrefix(pathname, prefix));
}

export function validateDemoPasswordStrength(password: string): { valid: boolean; error?: string } {
  if (!password || password.length < 8) {
    return { valid: false, error: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, error: 'Password must not exceed 128 characters.' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, error: 'Password must include at least one lowercase letter.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, error: 'Password must include at least one uppercase letter.' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, error: 'Password must include at least one number.' };
  }
  if (!/[^a-zA-Z0-9]/.test(password)) {
    return { valid: false, error: 'Password must include at least one special character (e.g. @, #, !, $).' };
  }
  return { valid: true };
}

export function generateStrongDemoPasswordBrowser(length = 14): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*?';
  const all = upper + lower + digits + symbols;
  const arr = new Uint32Array(length);
  crypto.getRandomValues(arr);
  const chars = [
    upper[arr[0] % upper.length],
    lower[arr[1] % lower.length],
    digits[arr[2] % digits.length],
    symbols[arr[3] % symbols.length],
  ];
  for (let i = 4; i < length; i++) {
    chars.push(all[arr[i] % all.length]);
  }
  // Fisher-Yates shuffle
  const shuf = new Uint32Array(length);
  crypto.getRandomValues(shuf);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = shuf[i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function formatDemoCredentialsShareText(params: {
  clientName: string;
  organizationName?: string;
  loginUrl: string;
  email: string;
  password: string;
  expiresAt: string | null;
}): string {
  const validLine = params.expiresAt
    ? new Date(params.expiresAt).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }) + ' IST'
    : 'No Expiry (Active until revoked)';
  const displayName = params.organizationName
    ? `${params.organizationName} (${params.clientName})`
    : params.clientName;
  return [
    'TAQVION HMS – Demo Access',
    '',
    `Name: ${displayName}`,
    `Demo Login URL: ${params.loginUrl}`,
    `Email: ${params.email}`,
    `Password: ${params.password}`,
    `Valid Until: ${validLine}`,
    '',
    'Login using the above credentials to explore your authorized TAQVION HMS demo panels.',
    '',
    'This is demo access only and does not provide access to live hospital data.',
    '',
    'Regards,',
    'TAQVION HMS Team',
  ].join('\n');
}
