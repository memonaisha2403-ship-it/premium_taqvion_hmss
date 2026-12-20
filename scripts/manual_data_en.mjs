export const manualEn = {
  lang: 'en',
  filename: 'TAQVION_HMS_Operating_Guide_English.pdf',
  languageLabel: 'English Edition',
  coverBadge: 'OFFICIAL STAFF OPERATING MANUAL',
  title: 'TAQVION HMS Complete Operating Guide',
  subtitle: 'Step-by-step operational handbook covering Reception, OT Management, Doctor EMR & Prescriptions, Laboratory (LIS), Pharmacy, Central Store, Billing, Hospital Administration, Troubleshooting, and Security.',
  chapterLabel: 'CHAPTER',
  tocTitle: 'Table of Contents',
  tocSubtitle: 'All 11 chapters reflect the implemented TAQVION HMS workflows as of Version 2.0.',
  metaLabels: {
    version: 'Document Version',
    date: 'Document Date',
    language: 'Language',
    support: 'Support Contact',
    scope: 'Modules Covered',
  },
  metaScope: 'OPD, IPD, OT, EMR, LIS, Pharmacy, Store, Billing, Admin',
  coverFooter: 'Confidential internal hospital operations manual. Seeded demonstration data is for training only; verify clinical reference ranges, GST rules, and printer margins before live patient use.',
  chapters: [
    {
      title: 'Introduction & System Access',
      intro: 'TAQVION HMS is a multi-hospital, tenant-isolated healthcare management system built for Indian clinics and hospitals. Every clinical, diagnostic, billing, and administrative action is governed by role-based access control (RBAC) and logged in IST with full audit trails.',
      sections: [
        {
          heading: '1.1 System Overview & Hospital Selection',
          text: 'A single TAQVION HMS deployment supports multiple hospitals (tenants) and branches. Staff accounts hold explicit hospital and branch memberships so one identity can work across multiple authorized facilities without creating duplicate email records.',
          bullets: [
            'Staff Workspace tab: used by admins, doctors, nurses, reception, lab technicians, pathologists, pharmacists, store managers, and billing staff.',
            'Patient Mobile OTP tab: used by registered patients to access their own released reports, prescriptions, and bills.',
            'Top bar Hospital / Branch selector: switch between authorized hospitals or branches if your account holds multiple memberships.',
          ],
        },
        {
          heading: '1.2 Login, Password Management & Logout',
          steps: [
            'Open the TAQVION HMS web application and select the Staff Workspace tab.',
            'Enter your registered Work Email (case-insensitive; trimmed automatically) and assigned password.',
            'Click Sign In. Newly created accounts sync to the server database before navigation.',
            'To reset a forgotten password, ask an authorized Hospital Admin or Founder Admin to issue a password reset from Users & Role Matrix.',
            'To sign out securely on a shared workstation, click your profile menu in the top-right corner and select Sign Out. Sessions auto-lock after 15 minutes idle.',
          ],
        },
        {
          heading: '1.3 Built-in User Roles Summary',
          table: {
            headers: ['Role', 'Primary Scope', 'Key Permissions'],
            widths: [115, 165, 219],
            rows: [
              ['Platform Super Admin', 'Multi-tenant governance', 'Manage hospitals/tenants, editions, isolation self-test, platform audit.'],
              ['Hospital Admin / Owner', 'Full hospital configuration', 'Users, roles, branches, departments, tariffs, numbering, letterhead, reports.'],
              ['Reception', 'Front desk & OT scheduling', 'Patients, appointments, IPD/ER registration, Billing create, OT Room CRUD & booking.'],
              ['Doctor', 'OPD/IPD clinical care', 'Consultations, EMR notes, e-prescriptions, lab orders, OT/ICU/ER notes, signing.'],
              ['Lab Technician', 'LIS workflow execution', 'Sample collection, receiving, processing, result entry, barcode printing.'],
              ['Pathologist', 'Diagnostic authorization', 'Result verification, signing, final release, amended report approval.'],
              ['Pharmacist', 'Dispensary & stock', 'FEFO dispensing, counter sales, GRN/Add Stock, medicines, vendors, H1/X register.'],
              ['Store Manager', 'Central procurement', 'PO, 3-way match GRN, department indents, adjustments, physical stock-take.'],
              ['Billing / Accounts', 'Revenue cycle', 'OPD/IPD/Lab invoices, split payments, credit notes, refunds, cashier closing.'],
            ],
          },
        },
      ],
    },
    {
      title: 'Reception Panel & OT Room Management',
      intro: 'The Reception desk handles patient demographics, OPD appointments, admissions, discharge coordination, and complete Operation Theatre (OT) room setup and booking.',
      sections: [
        {
          heading: '2.1 Register, Search & Edit Patients',
          steps: [
            'Navigate to Patients -> Register Patient.',
            'Enter Full Name, Age/DOB, Sex, Mobile Number, and optional ABHA / Address fields.',
            'Save to generate a unique branch-scoped UHID automatically.',
            'Use the global search box to locate patients by Name, UHID, or Mobile Number and update contact details anytime.',
          ],
        },
        {
          heading: '2.2 Book OPD Appointments & Doctor Selection',
          steps: [
            'Open OPD -> Appointments and click New Appointment.',
            'Select the Hospital Branch, Department, and an active, scheduled Doctor.',
            'Pick an available session slot; doctors on approved leave or hospital holidays are flagged automatically.',
            'Generate the queue token and print the appointment slip if required.',
          ],
          note: 'If a doctor does not appear in the dropdown, verify that the doctor has an active HR/Staff record AND an active Doctor Schedule for the selected branch and department.',
        },
        {
          heading: '2.3 Admissions & Discharge Coordination',
          text: 'From IPD -> Admissions, register new inpatient admissions against an available ward/bed, record the admitting doctor and payer class, and coordinate clearance items before final discharge summary release.',
        },
        {
          heading: '2.4 OT Room Master (Create, Edit, Status & Delete)',
          steps: [
            'Open OT Workspace -> OT Room Master tab.',
            'Click Add OT Room to configure Room Code, Name, Branch, Department, Floor, Capacity, OT Type (General / Modular / Cardiac / Neuro / Ortho / Maternity / Minor), Status (Available / Occupied / Maintenance / Inactive), Equipment, and Notes.',
            'Use Edit to update details or Activate/Deactivate to toggle operational status.',
            'Delete Unused removes only rooms with zero linked surgery bookings. Rooms with historical bookings are safely protected from deletion.',
          ],
        },
        {
          heading: '2.5 OT Booking, Calendar & Printing',
          steps: [
            'Switch to the Schedule & Calendar tab and click Book Surgery.',
            'Choose an active, Available OT Room (Inactive and Maintenance rooms are strictly blocked from new bookings).',
            'Select Patient, Surgeon, Anesthetist, Procedure, Date/Time, Priority (Elective / Urgent / Emergency), and Pre-op Instructions.',
            'Toggle between Table, Daily, and Weekly calendar views to monitor theatre utilization and KPI cards.',
            'Click Print Schedule or open any booking slip to print cleanly via A4, A5, or 80mm thermal formats.',
          ],
        },
      ],
    },
    {
      title: 'Doctor Panel, EMR & Prescription Printing',
      intro: 'Clinicians manage OPD queues, review complete patient histories, record structured consultations, finalize e-prescriptions, and print clean prescription documents.',
      sections: [
        {
          heading: '3.1 Consultation & Diagnosis Workflow',
          steps: [
            'Open OPD Queue / EMR Workspace to view waiting and in-consultation patients.',
            'Review previous visits, allergies, problem list, vitals, and released lab/radiology reports.',
            'Document chief complaints, clinical findings, vitals, and provisional/final diagnosis using specialty templates.',
            'Place diagnostic orders directly into Laboratory (LIS) or Radiology.',
          ],
        },
        {
          heading: '3.2 E-Prescription Creation & Finalization',
          steps: [
            'Open the Prescriptions tab inside the encounter and add medications from the formulary.',
            'Enter Strength, Dose, Route (Oral / IV / IM / Topical / Inhalation), Frequency (e.g., 1-0-1), Duration (days), and food/clinical Instructions.',
            'Add general advice, diet notes, and a Follow-up date.',
            'Save Draft while editing, then click Sign & Finalize once verified.',
          ],
          note: 'Finalized prescriptions cannot be silently overwritten. Any later clinical correction creates an auditable amendment record.',
        },
        {
          heading: '3.3 Isolated Prescription Printing & PDF Download',
          text: 'The upgraded Print Engine renders prescriptions inside an isolated document portal so sidebars, menus, and buttons never appear on paper. The medication table prints all 7 clinical columns: Medicine, Strength, Dose, Route, Dose & Frequency, Duration, and Instructions.',
          steps: [
            'Click Print Rx on any signed or draft prescription.',
            'Choose your paper format: A4 (standard), A5 (half-sheet pad), or 80mm Thermal.',
            'Click Print / Save PDF and select a physical printer or "Save as PDF" in your browser print dialog.',
            'Reprint past prescriptions anytime from the patient encounter history.',
          ],
        },
      ],
    },
    {
      title: 'Laboratory Information System (LIS)',
      intro: 'The LIS supports end-to-end diagnostic workflows from a fully customizable Test Master and Unlimited Parameter Builder through barcode collection, result verification, and pathologist-signed reports.',
      sections: [
        {
          heading: '4.1 Test Catalogue & 16 Categories',
          text: 'Navigate to Laboratory -> Test Catalogue to manage all diagnostic tests across 16 clinical categories (Hematology, Biochemistry, Microbiology, Serology, Immunology, Histopathology, Cytology, Clinical Pathology, Hormones, Cardiac, Coagulation, Molecular, Fluid Analysis, Toxicology, Culture & Sensitivity, and Panel/Package).',
          bullets: [
            'Add New Test or Edit existing test definitions, tariffs, TAT, methodology, analyzer, and LOINC codes.',
            'Duplicate any test to clone its parameter setup rapidly.',
            'Toggle Active/Inactive to hide retired tests without breaking historical reports.',
            'Delete Unused removes only tests with no historical lab work orders.',
            'Use JSON Export/Import to back up or migrate test masters (duplicate codes are automatically skipped).',
          ],
        },
        {
          heading: '4.2 Unlimited Parameter Builder & Test Panels',
          steps: [
            'Inside Create / Edit Test, click Add Parameter to add unlimited parameters.',
            'Configure Name, Code, Unit, Data Type (Numeric / Text / Dropdown / Boolean / Qualitative / Calculated), Formula or Dropdown Options, and display order (Move Up / Down).',
            'Add age-, sex-, and critical-value-aware reference ranges (Low, High, Critical Low, Critical High).',
            'For Panel tests, check the child tests included in the panel.',
          ],
        },
        {
          heading: '4.3 Sample Tracking, Results & Pathologist Release',
          steps: [
            'Doctor or Desk creates a Lab Order with Routine, Urgent, or STAT priority.',
            'Collect sample to auto-generate the Accession ID and Barcode; print specimen labels.',
            'Receive sample at the lab bench; record condition or reject with a mandatory rejection reason for recollection.',
            'Lab Technician enters parameter results (auto-flagged Low/High/Critical), saves draft, and submits for verification.',
            'Authorized Pathologist reviews, signs, and releases the final report for isolated A4/A5 printing or amendments.',
          ],
        },
      ],
    },
    {
      title: 'Lab Technician Panel',
      intro: 'Dedicated bench workflow enabling technicians to track every sample stage quickly without losing sight of STAT or rejected orders.',
      sections: [
        {
          heading: '5.1 Stage Breakdown Dashboard',
          text: 'The Lab Workspace top KPI strip shows 9 live clickable stages: Pending Collect, Collected, Received, Processing, Pending Verify, Path. Review, Urgent / STAT, Rejected, and Released. Clicking any card filters the queue immediately.',
        },
        {
          heading: '5.2 Daily Bench Checklist',
          steps: [
            'Use the Search box to filter orders by Patient Name, UHID, Accession ID, or Barcode.',
            'Prioritize Urgent / STAT cards first.',
            'Record collection timestamps, sample condition, and receiving confirmation.',
            'Enter all numeric, dropdown, or qualitative values accurately and save drafts as analyzers complete.',
            'Flag abnormal or critical values immediately and click Submit for Verification so the Pathologist can sign off.',
          ],
          note: 'Lab Technicians cannot perform final Pathologist sign-off or release locked reports; strict RBAC separation is enforced.',
        },
      ],
    },
    {
      title: 'Pharmacy Management',
      intro: 'Complete dispensary operations covering medicine master, vendor management, direct GRN stock receipt, FEFO dispensing, Schedule H1/X narcotic logging, multi-line counter sales, and thermal/A4 invoicing.',
      sections: [
        {
          heading: '6.1 Medicines & Vendor Master',
          bullets: [
            'Click Add Medicine or Edit on any formulary item to manage generic name, brand, strength, category, HSN/GST %, schedule class (OTC / H / H1 / X), and reorder level.',
            'Open the Vendors tab to register and edit approved suppliers (shared directly with Central Store to prevent duplicate vendor masters).',
            'Review Stock Value (MRP), near-expiry alerts, and low-stock indicators on the top KPI strip.',
          ],
        },
        {
          heading: '6.2 Direct Add Stock / GRN Batch Receipt',
          steps: [
            'Click Add Stock / GRN from the Pharmacy toolbar.',
            'Select the Medicine, Vendor, Invoice Number, Batch Number, Expiry Date (must be in the future), Quantity (positive), Purchase Rate, and MRP.',
            'Save to create/update the batch in Pharmacy stock. Schedule H1 and X items automatically append a receipt entry to the Narcotic Register.',
          ],
        },
        {
          heading: '6.3 Multi-Line Counter Sale, Returns & Bill Print',
          steps: [
            'Click Counter Sale, add one or more medicines using Add Another Medicine, and verify FEFO batch allocation.',
            'Enter patient details, discount (if authorized), and payment mode.',
            'Complete sale to deduct stock automatically and open the isolated Pharmacy Tax Invoice preview.',
            'Select A4, A5, or 80mm Thermal and print or save PDF. Past bills can be reprinted anytime from Sales History.',
            'Use Returns to process authorized medicine returns back into stock with audit trails, and Stock CSV to export inventory reports.',
          ],
        },
      ],
    },
    {
      title: 'Central Store & Inventory Management',
      intro: 'Central procurement and department inventory control ensuring full traceability from Purchase Order through 3-way invoice match GRN, FEFO issue, and physical stock-take audits.',
      sections: [
        {
          heading: '7.1 Procurement & 3-Way Match GRN',
          steps: [
            'Create approved suppliers under the Vendors tab (GSTIN, Drug License, payment terms).',
            'In PO & GRN 3-Way Match, click Create PO to draft a Purchase Order and approve it with an authorized manager.',
            'Click Book GRN on an approved PO, enter batch number, expiry, received qty, MRP, vendor invoice number, and invoice total.',
            'The system compares PO Total, GRN Value, and Vendor Invoice Amount automatically to flag matched or variance records.',
          ],
        },
        {
          heading: '7.2 Department Indents, Stock Ledger & Audits',
          bullets: [
            'Departments submit requisitions via New Dept Indent; approved indents issue stock using FEFO (First Expiry, First Out).',
            'Indents issued to Pharmacy automatically credit Pharmacy batch stock.',
            'Search the Central Store Batch Ledger by item name, code, or batch number and export with Stock CSV.',
            'Use Adjustments & Stock-Take for maker-checker stock variance approvals (negative adjustments cannot drop stock below zero).',
          ],
        },
      ],
    },
    {
      title: 'Billing & Accounts',
      intro: 'Centralized revenue cycle management supporting OPD, IPD, Pharmacy, and Laboratory billing series with GST, split payments, credit notes, refunds, and daily cashier closing.',
      sections: [
        {
          heading: '8.1 Creating Bills, Taxes & Discounts',
          steps: [
            'Open Billing & Accounts -> New Bill and select patient, payer class, and billing series.',
            'Add tariff-linked services or packages; GST is calculated per line item automatically.',
            'Apply discounts with a mandatory reason code (large discounts route through approval rules).',
            'Record full, partial, or split payments (Cash + UPI + Card) to generate sequential receipts.',
          ],
        },
        {
          heading: '8.2 Refunds, Credit Notes & Printing',
          bullets: [
            'Cancel bills safely using Credit Notes (never delete financial history).',
            'Print Bills or Credit Notes in A4, A5, or 80mm Thermal via the isolated print preview.',
            'Click Save as PDF inside the browser print dialog to archive or share invoice PDFs.',
            'Close each shift using Cashier Closing to reconcile expected vs. physical collection totals.',
          ],
        },
      ],
    },
    {
      title: 'Hospital Administration',
      intro: 'Founders and Hospital Admins configure organizational structure, user accounts across multiple hospitals, RBAC matrices, letterhead branding, numbering series, and compliance logs.',
      sections: [
        {
          heading: '9.1 Users, Memberships & Roles',
          steps: [
            'Open Admin -> Users & Roles to create new staff accounts or link existing email identities to another hospital.',
            'Assign hospital-specific and branch-specific roles using the Role Permissions Matrix.',
            'Use Reset Password when a staff member needs updated credentials.',
            'Deactivate or revoke memberships cleanly when staff leave without deleting historical clinical records.',
          ],
        },
        {
          heading: '9.2 Departments, Settings & Audit Logs',
          bullets: [
            'Manage Hospitals, Branches, Departments, Wards & Beds, and Tariff/Service Pricing from Admin masters.',
            'Configure hospital Letterhead, Logo, GSTIN, and sequential Numbering Prefixes (UHID, OPD/IPD bills, Lab, OT).',
            'Monitor Audit Logs and export operational reports for governance and compliance review.',
          ],
        },
      ],
    },
    {
      title: 'Troubleshooting Guide',
      intro: 'Use the quick diagnostic table below to resolve common operational questions before contacting support.',
      sections: [
        {
          heading: '10.1 Common Issues & Resolutions',
          table: {
            headers: ['Problem', 'Likely Cause', 'Resolution'],
            widths: [135, 165, 199],
            rows: [
              ['Cannot login', 'Wrong password, wrong tab, or inactive membership', 'Verify Staff Workspace tab, check email spelling, or ask Admin to reset password and confirm active membership.'],
              ['Patient not showing', 'Different branch/hospital selected or typo', 'Check top-bar Hospital/Branch selector and search by UHID or mobile number.'],
              ['Doctor missing in OPD dropdown', 'No active Doctor Schedule on selected branch', 'Create and activate a Doctor Schedule linked to the doctor, branch, and department.'],
              ['OT room not saving', 'Missing permission or duplicate room code', 'Ensure Reception/Admin has ot.create/ot.update permission and use a unique Room Code.'],
              ['Lab test not appearing', 'Test is inactive or filtered by category', 'Toggle "Show Inactive" in Test Catalogue and clear category/search filters.'],
              ['Parameter not saving', 'Blank parameter name or invalid numeric range', 'Ensure every parameter row has a Name and valid Min/Max numbers before saving.'],
              ['Stock not updating', 'GRN expiry in past or zero quantity', 'Enter a future expiry date and positive quantity; refresh the Stock tab.'],
              ['Vendor not appearing', 'Registered under different hospital tenant', 'Confirm you are on the correct hospital tenant and refresh the Vendors tab.'],
              ['Bill or Rx prints whole screen', 'Browser print cache or old tab open', 'Hard refresh the browser (Ctrl+F5) and print using the modal Print Preview button.'],
              ['PDF cut off or too wide', 'Wrong paper size selected', 'Switch A4 / A5 / 80mm inside Print Preview and match printer paper size & disable headers/footers.'],
              ['Network / Sync error', 'Temporary server disconnect', 'Check internet connectivity, wait a few seconds, and avoid closing the tab until saved.'],
            ],
          },
        },
      ],
    },
    {
      title: 'Security & Best Practices',
      intro: 'Protecting patient health records and financial integrity requires disciplined daily habits from every user.',
      sections: [
        {
          heading: '11.1 Daily Security Checklist',
          bullets: [
            'Patient Confidentiality: never photograph patient records on personal phones or share login credentials.',
            'Strong Passwords: use unique passwords combining letters, numbers, and symbols; rotate after staff turnover.',
            'Least-Privilege Permissions: grant only the minimum roles required (e.g., Lab Tech vs. Pathologist sign-off).',
            'Data Backup: maintain regular server snapshots of the database directory and test recovery periodically.',
            'Safe Logout: always click Sign Out on shared reception, nursing, or lab computers.',
            'Audit Records: never attempt to delete finalized prescriptions, bills, or audit logs; use amendments and credit notes.',
            'Critical Results: verbally notify the ordering doctor immediately for Critical High/Low lab alerts in addition to digital flagging.',
          ],
        },
      ],
    },
  ],
  support: {
    heading: 'Support & Implementation Notes',
    lines: [
      'Product: TAQVION HMS (Multi-Hospital Management System)',
      'Edition: Version 2.0 — Production Upgrade',
      'Document Date: 20 December 2026',
      'Technical Support: taqvion91@gmail.com',
    ],
    availabilityHeading: 'Honest Implementation Status & Verification Notes',
    availabilityNotes: [
      'PDF Download uses your browser\'s built-in Print -> Save as PDF engine with isolated A4/A5/80mm templates rather than a separate server-side PDF renderer.',
      'Direct bank/NEFT automated vendor payout settlement APIs are not included; vendor payments are reconciled through Billing/Accounts.',
      'Seeded laboratory reference ranges are demonstration values; have your qualified Pathologist validate all ranges before clinical release.',
      'Physical thermal printer margins (80mm), A5 prescription pads, and USB barcode scanners should be verified on your actual Windows Chrome/Edge workstations.',
      'Visual screenshots of live clinical workstations are not embedded in this text edition because a headless browser screenshot tool is not bundled in the build container.',
    ],
  },
};
