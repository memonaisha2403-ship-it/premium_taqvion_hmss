export interface JourneyStep {
  id: string;
  stepNumber: number;
  title: string;
  department: string;
  actor: string;
  summary: string;
  syntheticSample: { label: string; value: string }[];
  securityNote: string;
  route: string;
}

export const HOSPITAL_JOURNEY_STEPS: JourneyStep[] = [
  {
    id: 'registration',
    stepNumber: 1,
    title: 'Registration',
    department: 'Front Desk',
    actor: 'Receptionist',
    summary: 'Quick patient registration with phonetic duplicate detection, DPDP consent capture, and automatic UHID allocation.',
    syntheticSample: [
      { label: 'Sample UHID', value: 'DEMO-UHID-2041' },
      { label: 'Consent Status', value: 'Treatment + Data Sharing Active' },
    ],
    securityNote: 'Duplicate check prevents accidental fragmented records.',
    route: '/patients',
  },
  {
    id: 'qr_checkin',
    stepNumber: 2,
    title: 'Smart QR Check-In',
    department: 'Reception & Portal',
    actor: 'Patient / Desk',
    summary: 'Patient presents their TAQVION Smart Patient ID opaque QR card for fast authorized lookup with manual UHID fallback.',
    syntheticSample: [
      { label: 'QR Ref', value: 'TQID-DEMO9X4K2M...' },
      { label: 'PHI Inside QR', value: 'None (opaque token only)' },
    ],
    securityNote: 'Revoked and cross-tenant scans are blocked and audited.',
    route: '/patients',
  },
  {
    id: 'reception',
    stepNumber: 3,
    title: 'Reception Desk',
    department: 'OPD Registration',
    actor: 'Front Desk Coordinator',
    summary: 'Assigns doctor slot (in-person or video teleconsult), collects triage priority, and issues a live queue token.',
    syntheticSample: [
      { label: 'Token Issued', value: 'OPD-014' },
      { label: 'Priority Tier', value: 'Routine / Senior / Follow-up' },
    ],
    securityNote: 'All visits stay scoped to the active hospital branch.',
    route: '/opd/appointments',
  },
  {
    id: 'doctor_queue',
    stepNumber: 4,
    title: 'Live Doctor Queue',
    department: 'Digital Waiting Room',
    actor: 'Nurse / Display TV',
    summary: 'Patients track Current Token and Next Token live on the Waiting Room TV board with Privacy Mode ON by default.',
    syntheticSample: [
      { label: 'Display Name', value: 'A*** S*** (Masked)' },
      { label: 'Est. Wait', value: '~12 min' },
    ],
    securityNote: 'Public TV hides full UHIDs, phone numbers, and diagnoses.',
    route: '/opd/waiting-board',
  },
  {
    id: 'consultation',
    stepNumber: 5,
    title: 'Consultation & Rx',
    department: 'OPD / Telemedicine',
    actor: 'Consultant Doctor',
    summary: 'Doctor reviews Patient Timeline 360°, documents SOAP notes, and signs QR-verifiable prescriptions or runs Google Meet consults.',
    syntheticSample: [
      { label: 'Signed Rx', value: 'RX-DEMO-8812' },
      { label: 'Video Mode', value: 'Doctor-wise Google Meet Link' },
    ],
    securityNote: 'Draft notes remain hidden from patients until signed.',
    route: '/emr/home',
  },
  {
    id: 'laboratory',
    stepNumber: 6,
    title: 'Laboratory & Imaging',
    department: 'LIS / Radiology',
    actor: 'Lab Technologist / Radiologist',
    summary: 'Diagnostic orders flow directly to Lab and Radiology worklists with critical value flags and release gating.',
    syntheticSample: [
      { label: 'Lab Status', value: 'Finalized & Released' },
      { label: 'TAT (Demo)', value: '48 min avg' },
    ],
    securityNote: 'Preliminary reports are withheld from patient view until finalized.',
    route: '/lis',
  },
  {
    id: 'pharmacy',
    stepNumber: 7,
    title: 'Pharmacy Dispense',
    department: 'Pharmacy & Store',
    actor: 'Pharmacist',
    summary: 'Batch-tracked FEFO dispensing against signed prescriptions with low-stock alerts and return tracking.',
    syntheticSample: [
      { label: 'Dispense Ref', value: 'PHM-DEMO-319' },
      { label: 'Batch Check', value: 'Expiry Verified' },
    ],
    securityNote: 'Controlled drug register tracks restricted dispenses.',
    route: '/pharmacy',
  },
  {
    id: 'billing',
    stepNumber: 8,
    title: 'Billing & Payment QR',
    department: 'Billing & Accounts',
    actor: 'Cashier / Patient',
    summary: 'Consolidated invoicing with hospital-specific UPI QR upload, manual UTR verification queue, and Click-to-WhatsApp bill sharing.',
    syntheticSample: [
      { label: 'Payment Mode', value: 'Hospital UPI QR / Cash / TPA' },
      { label: 'Receipt', value: 'Verified by Billing Desk' },
    ],
    securityNote: 'Every hospital configures its own QR code with strict isolation.',
    route: '/billing',
  },
  {
    id: 'ipd_discharge',
    stepNumber: 9,
    title: 'IPD & Smart Discharge',
    department: 'Wards & Discharge Center',
    actor: 'Doctor / Nurse / Billing',
    summary: '7-department clearance tracking, readiness progress meter, blocker alerts, signed discharge summary, and auto follow-up scheduling.',
    syntheticSample: [
      { label: 'Readiness', value: '100% (7/7 Cleared)' },
      { label: 'Summary', value: 'Signed + Take-Home Rx' },
    ],
    securityNote: 'Supervisor override requires mandatory audit reason.',
    route: '/ipd',
  },
  {
    id: 'followup',
    stepNumber: 10,
    title: 'After-Care Follow-Up',
    department: 'Patient Portal',
    actor: 'Patient & Care Team',
    summary: 'Patient views released reports, active medicine schedule, post-discharge advice, and receives privacy-safe WhatsApp follow-up reminders.',
    syntheticSample: [
      { label: 'Languages', value: 'English · हिन्दी · ગુજરાતી' },
      { label: 'Portal Access', value: 'Mobile PWA Ready' },
    ],
    securityNote: 'WhatsApp templates never include diagnoses or test values.',
    route: '/portal',
  },
];

export type TwinFloor = 'ground' | 'level1' | 'level2' | 'digital';

export interface DigitalTwinDepartment {
  id: string;
  name: string;
  shortLabel: string;
  floor: TwinFloor;
  floorLabel: string;
  x: number;
  y: number;
  connectedTo: string[];
  description: string;
  syntheticMetrics: { label: string; value: string }[];
  route: string;
}

export const DIGITAL_TWIN_DEPARTMENTS: DigitalTwinDepartment[] = [
  {
    id: 'reception',
    name: 'Reception & Registration',
    shortLabel: 'Reception',
    floor: 'ground',
    floorLabel: 'Ground Floor',
    x: 110,
    y: 350,
    connectedTo: ['queue', 'opd', 'billing', 'portal'],
    description: 'Central check-in desk, duplicate guard, consent capture, and Smart Patient ID QR scanning.',
    syntheticMetrics: [
      { label: 'Check-ins (Demo)', value: '142 / day' },
      { label: 'Avg Check-in', value: '55 sec' },
    ],
    route: '/patients',
  },
  {
    id: 'er',
    name: 'Emergency (ER)',
    shortLabel: 'Emergency',
    floor: 'ground',
    floorLabel: 'Ground Floor',
    x: 270,
    y: 390,
    connectedTo: ['radiology', 'lab', 'icu', 'ot'],
    description: '24x7 rapid triage, red/yellow/green priority tagging, and immediate clinical escalation.',
    syntheticMetrics: [
      { label: 'Triage Wait', value: '< 4 min' },
      { label: 'Active Bays', value: '6 / 8' },
    ],
    route: '/er',
  },
  {
    id: 'queue',
    name: 'Live Queue & TV Board',
    shortLabel: 'Queue TV',
    floor: 'ground',
    floorLabel: 'Ground Floor',
    x: 270,
    y: 280,
    connectedTo: ['reception', 'opd', 'telemedicine'],
    description: 'Real-time waiting-room token display with TV Privacy Mode masking names and UHIDs.',
    syntheticMetrics: [
      { label: 'Privacy Mode', value: 'ON by Default' },
      { label: 'Avg Wait', value: '14 min' },
    ],
    route: '/opd/waiting-board',
  },
  {
    id: 'pharmacy',
    name: 'Pharmacy & Store',
    shortLabel: 'Pharmacy',
    floor: 'ground',
    floorLabel: 'Ground Floor',
    x: 450,
    y: 360,
    connectedTo: ['opd', 'billing', 'ipd'],
    description: 'Batch-expiry tracked FEFO dispensing linked directly to signed electronic prescriptions.',
    syntheticMetrics: [
      { label: 'Fill Rate', value: '98%' },
      { label: 'Expiry Alerts', value: 'Monitored' },
    ],
    route: '/pharmacy',
  },
  {
    id: 'billing',
    name: 'Billing & Payment QR',
    shortLabel: 'Billing QR',
    floor: 'ground',
    floorLabel: 'Ground Floor',
    x: 640,
    y: 350,
    connectedTo: ['reception', 'pharmacy', 'ipd', 'portal'],
    description: 'Multi-payer invoicing, hospital-specific UPI QR setup, manual UTR queue, and WhatsApp bills.',
    syntheticMetrics: [
      { label: 'Modes', value: 'QR · Cash · TPA' },
      { label: 'Verification', value: 'Desk Approved' },
    ],
    route: '/billing',
  },
  {
    id: 'opd',
    name: 'OPD Consultation Suites',
    shortLabel: 'OPD Suites',
    floor: 'level1',
    floorLabel: 'Level 1 — Clinical',
    x: 160,
    y: 195,
    connectedTo: ['reception', 'queue', 'lab', 'radiology', 'pharmacy'],
    description: 'Specialty templates, vitals, Patient Timeline 360°, and QR-verifiable signed prescriptions.',
    syntheticMetrics: [
      { label: 'Active Suites', value: '8 Doctors' },
      { label: 'Signed Rx', value: 'QR Verified' },
    ],
    route: '/emr/home',
  },
  {
    id: 'lab',
    name: 'Laboratory (LIS)',
    shortLabel: 'Lab LIS',
    floor: 'level1',
    floorLabel: 'Level 1 — Clinical',
    x: 345,
    y: 195,
    connectedTo: ['opd', 'er', 'ipd', 'portal'],
    description: 'Sample tracking, delta checks, QC logs, critical call-backs, and release-gated reports.',
    syntheticMetrics: [
      { label: 'Avg TAT', value: '48 min' },
      { label: 'Report Gate', value: 'Final Only' },
    ],
    route: '/lis',
  },
  {
    id: 'radiology',
    name: 'Radiology & Imaging',
    shortLabel: 'Radiology',
    floor: 'level1',
    floorLabel: 'Level 1 — Clinical',
    x: 525,
    y: 195,
    connectedTo: ['opd', 'er', 'ipd', 'ot'],
    description: 'X-Ray, CT, MRI & USG worklist with structured templates and critical finding acknowledgements.',
    syntheticMetrics: [
      { label: 'Modalities', value: '4 Active' },
      { label: 'Readback Log', value: 'Enabled' },
    ],
    route: '/radiology',
  },
  {
    id: 'telemedicine',
    name: 'Telemedicine Hub',
    shortLabel: 'Telemed',
    floor: 'level1',
    floorLabel: 'Level 1 — Clinical',
    x: 700,
    y: 195,
    connectedTo: ['queue', 'opd', 'portal'],
    description: 'One-time admin-configured doctor Google Meet links launched directly from the Doctor Panel.',
    syntheticMetrics: [
      { label: 'Video Flow', value: 'Doctor-wise Meet' },
      { label: 'Sharing', value: 'Click-to-WA' },
    ],
    route: '/telemedicine',
  },
  {
    id: 'ipd',
    name: 'IPD Wards & Discharge',
    shortLabel: 'IPD Wards',
    floor: 'level2',
    floorLabel: 'Level 2 — Inpatient',
    x: 165,
    y: 90,
    connectedTo: ['lab', 'radiology', 'pharmacy', 'billing', 'support'],
    description: 'Bed board, MAR, nursing notes, SBAR handover, and Smart Discharge Readiness Center.',
    syntheticMetrics: [
      { label: 'Clearances', value: '7 Depts' },
      { label: 'Readiness', value: 'Live Meter' },
    ],
    route: '/ipd',
  },
  {
    id: 'icu',
    name: 'ICU & Critical Care',
    shortLabel: 'ICU',
    floor: 'level2',
    floorLabel: 'Level 2 — Inpatient',
    x: 345,
    y: 90,
    connectedTo: ['er', 'ot', 'ipd'],
    description: 'Continuous flowsheets, NEWS2 early warning alerts, and escalation tracking.',
    syntheticMetrics: [
      { label: 'NEWS2 Guard', value: 'Active' },
      { label: 'Beds (Demo)', value: '12 ICU Beds' },
    ],
    route: '/icu',
  },
  {
    id: 'ot',
    name: 'Operation Theatre (OT)',
    shortLabel: 'OT Suite',
    floor: 'level2',
    floorLabel: 'Level 2 — Inpatient',
    x: 525,
    y: 90,
    connectedTo: ['er', 'icu', 'radiology', 'support'],
    description: 'OT scheduling, surgical safety checklists, anaesthesia records, and CSSD tray linking.',
    syntheticMetrics: [
      { label: 'Theatres', value: '3 Modular' },
      { label: 'WHO Check', value: 'Enforced' },
    ],
    route: '/ot',
  },
  {
    id: 'support',
    name: 'Support, Dietary & CSSD',
    shortLabel: 'Support',
    floor: 'level2',
    floorLabel: 'Level 2 — Inpatient',
    x: 700,
    y: 90,
    connectedTo: ['ipd', 'ot'],
    description: '11 integrated support departments including Dietary & Kitchen, Blood Bank, CSSD, Biomedical & HR.',
    syntheticMetrics: [
      { label: 'Departments', value: '11 Modules' },
      { label: 'Dietary KOT', value: 'Live Flow' },
    ],
    route: '/support/dietary',
  },
  {
    id: 'portal',
    name: 'Patient Portal & Command',
    shortLabel: 'Portal & BI',
    floor: 'digital',
    floorLabel: 'Digital Cloud Layer',
    x: 450,
    y: 455,
    connectedTo: ['reception', 'telemedicine', 'lab', 'billing'],
    description: 'EN/HI/GU Patient Portal with After-Care, Smart ID QR, plus Owner Command Center KPIs.',
    syntheticMetrics: [
      { label: 'Languages', value: 'EN / HI / GU' },
      { label: 'KPIs', value: '15 Live + Pulse' },
    ],
    route: '/portal',
  },
];
