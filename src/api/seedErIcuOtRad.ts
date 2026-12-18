import type { Patient } from '../types/patient';
import type { StockBatch } from '../types/pharmacy';
import type { StoreItem } from '../types/store';
import type {
  ErEncounter,
  IcuFlowsheetEntry,
  News2EscalationAlert,
  OtBooking,
  OtRoom,
  RadOrder,
  RadReportTemplate,
} from '../types/erIcuOtRad';
import { calculateNews2 } from '../utils/news2';

const SEED_TS = '2026-04-09T09:00:00.000Z';

function base(id: string, tenantId: string, createdBy = 'usr-arogya-doc1') {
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

export function buildStep7SeedData(patients: Patient[]) {
  const today = new Date().toISOString().slice(0, 10);
  const p1 = patients.find((p) => p.id === 'pat-arogya-1')!;
  const p2 = patients.find((p) => p.id === 'pat-arogya-2')!;
  const p3 = patients.find((p) => p.id === 'pat-arogya-3')!;
  const p6 = patients.find((p) => p.id === 'pat-arogya-6')!;

  const extraStoreItems: StoreItem[] = [
    {
      ...base('si-ot-1', 'ten-arogya', 'usr-arogya-store'),
      code: 'OT-VICRYL20',
      name: 'Vicryl 2-0 Absorbable Suture (Ethicon)',
      category: 'surgical_consumable',
      unit: 'Foil',
      reorderLevel: 10,
      gstPercent: 12,
    },
    {
      ...base('si-ot-2', 'ten-arogya', 'usr-arogya-store'),
      code: 'OT-TI-CLAV7',
      name: 'Titanium Clavicle Locking Plate 7-Hole (Implant)',
      category: 'surgical_consumable',
      unit: 'Piece',
      reorderLevel: 2,
      gstPercent: 12,
    },
  ];

  const extraStockBatches: StockBatch[] = [
    {
      ...base('sb-ot-1', 'ten-arogya', 'usr-arogya-store'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      location: 'central_store',
      itemType: 'consumable',
      storeItemId: 'si-ot-1',
      itemCode: 'OT-VICRYL20',
      itemName: 'Vicryl 2-0 Absorbable Suture (Ethicon)',
      batchNumber: 'VIC-2026-A1',
      expiryDate: '2028-03-31',
      purchaseRatePaise: 32000,
      mrpPaise: 45000,
      gstPercent: 12,
      qtyAvailable: 40,
    },
    {
      ...base('sb-ot-2', 'ten-arogya', 'usr-arogya-store'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      location: 'central_store',
      itemType: 'consumable',
      storeItemId: 'si-ot-2',
      itemCode: 'OT-TI-CLAV7',
      itemName: 'Titanium Clavicle Locking Plate 7-Hole (Implant)',
      batchNumber: 'IMP-TI-8841',
      expiryDate: '2030-12-31',
      purchaseRatePaise: 1400000,
      mrpPaise: 1850000,
      gstPercent: 12,
      qtyAvailable: 6,
    },
  ];

  // Seed Unknown ER patient + 2 active ER encounters
  const unknownErPat: Patient = {
    ...base('pat-er-unk-1', 'ten-arogya', 'usr-arogya-nurse'),
    hospitalId: 'hosp-arogya-1',
    branchId: 'br-ahm',
    uhid: 'AHM/2026-27/00901',
    fullName: 'Unknown Male (RTA SG Highway)',
    sex: 'M',
    dob: '1988-01-01',
    ageYears: 38,
    isEstimatedAge: true,
    mobile: '9999900001',
    city: 'Ahmedabad',
    pinCode: '380009',
    allergies: [],
    alerts: ['UNKNOWN_ER_PATIENT — Merge with verified UHID later'],
    payerClass: 'cash',
  };

  const erEncounters: ErEncounter[] = [
    {
      ...base('er-seed-1', 'ten-arogya', 'usr-arogya-nurse'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      erNumber: 'ER-AHM/2026-27/00001',
      patientId: unknownErPat.id,
      patientName: unknownErPat.fullName,
      patientUhid: unknownErPat.uhid,
      isUnknownPatient: true,
      triageLevel: 1,
      triageNote: 'Level 1 Resuscitation: GCS 13/15, hypotension post-RTA',
      chiefComplaint: 'Polytrauma post two-wheeler RTA near SG Highway',
      bayCode: 'ER-RESUS-01',
      attendingDoctorId: 'usr-arogya-doc4',
      attendingDoctorName: 'Dr. Vikramjeet Gill',
      bpSystolic: 88,
      bpDiastolic: 54,
      pulse: 118,
      spo2: 91,
      tempCelsius: 36.4,
      isMlc: true,
      mlcNumber: 'MLC-AHM-2026-0422',
      policeStation: 'Vastrapur Police Station',
      broughtBy: '108 EMRI Ambulance',
      quickOrders: [
        { id: 'erord-seed-1', name: 'eFAST Ultrasound + Crossmatch 2U PRBC', orderedAt: `${today}T07:20:00.000Z` },
      ],
      status: 'in_bay',
      arrivedAt: `${today}T07:10:00.000Z`,
      triagedAt: `${today}T07:12:00.000Z`,
    },
    {
      ...base('er-seed-2', 'ten-arogya', 'usr-arogya-nurse'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      erNumber: 'ER-AHM/2026-27/00002',
      patientId: p6.id,
      patientName: p6.fullName,
      patientUhid: p6.uhid,
      isUnknownPatient: false,
      triageLevel: 2,
      triageNote: 'Level 2 Emergent: Acute onset chest tightness',
      chiefComplaint: 'Retrosternal chest pain radiating to left arm since 45 mins',
      bayCode: 'ER-BAY-01',
      attendingDoctorId: 'usr-arogya-doc3',
      attendingDoctorName: 'Dr. Siddharth Nair',
      bpSystolic: 146,
      bpDiastolic: 92,
      pulse: 98,
      spo2: 95,
      tempCelsius: 36.9,
      isMlc: false,
      broughtBy: 'Son',
      quickOrders: [
        { id: 'erord-seed-2', name: '12-Lead ECG + STAT Troponin-I', orderedAt: `${today}T08:40:00.000Z` },
      ],
      status: 'in_bay',
      arrivedAt: `${today}T08:35:00.000Z`,
      triagedAt: `${today}T08:37:00.000Z`,
    },
  ];

  // ICU Flowsheets & active NEWS2 escalation alert
  const icuInput1 = {
    respirationRate: 24,
    spo2: 92,
    isHypercapnicScale2: false,
    onSupplementalO2: true,
    tempCelsius: 38.4,
    systolicBp: 102,
    heartRate: 112,
    consciousness: 'A' as const,
  };
  const icuRes1 = calculateNews2(icuInput1); // RR=2, SpO2=2, O2=2, Temp=1, SBP=1, HR=2, A=0 => Score 10 (HIGH)

  const icuInput2 = {
    respirationRate: 18,
    spo2: 97,
    isHypercapnicScale2: false,
    onSupplementalO2: false,
    tempCelsius: 36.8,
    systolicBp: 122,
    heartRate: 76,
    consciousness: 'A' as const,
  };
  const icuRes2 = calculateNews2(icuInput2); // Score 0 (LOW)

  const icuFlowsheets: IcuFlowsheetEntry[] = [
    {
      ...base('icuf-seed-1', 'ten-arogya', 'usr-arogya-nurse'),
      admissionId: 'adm-ahm-105',
      patientId: p3.id,
      patientName: p3.fullName,
      bedCode: 'AHM-ICU-02',
      recordedAt: `${today}T08:30:00.000Z`,
      recordedByName: 'Sister Lincy Thomas',
      news2Input: icuInput1,
      news2Result: icuRes1,
      ventMode: 'HFNC',
      fio2Percent: 40,
      peepCmH2o: 5,
      setRr: 14,
      tidalVolumeMl: 450,
      infusionDrug: 'Inj Paracetamol IV + Ringer Lactate',
      infusionRateMlHr: 80,
      infusionDoseLabel: '80 mL/hr',
      notes: 'Tachypnoeic & febrile post-clavicle injury; Intensivist alerted.',
    },
    {
      ...base('icuf-seed-2', 'ten-arogya', 'usr-arogya-nurse'),
      admissionId: 'adm-ahm-101',
      patientId: p2.id,
      patientName: p2.fullName,
      bedCode: 'AHM-ICU-01',
      recordedAt: `${today}T08:00:00.000Z`,
      recordedByName: 'Sister Lincy Thomas',
      news2Input: icuInput2,
      news2Result: icuRes2,
      ventMode: 'None (Spontaneous)',
      notes: 'Comfortable on room air; ready for step-down.',
    },
  ];

  const news2Alerts: News2EscalationAlert[] = [
    {
      ...base('newsal-seed-1', 'ten-arogya', 'usr-arogya-nurse'),
      admissionId: 'adm-ahm-105',
      patientId: p3.id,
      patientName: p3.fullName,
      bedCode: 'AHM-ICU-02',
      flowsheetEntryId: 'icuf-seed-1',
      news2Score: icuRes1.totalScore,
      riskLevel: icuRes1.riskLevel,
      hasExtremeSingleParam: icuRes1.hasExtremeSingleParam,
      escalationTarget: 'Critical Care / Intensivist Immediate Stat Review',
      triggeredAt: `${today}T08:30:00.000Z`,
      status: 'active',
    },
  ];

  // OT Rooms & Seed Bookings
  const otRooms: OtRoom[] = [
    { id: 'ot-ahm-1', branchId: 'br-ahm', name: 'Modular OT-1 (Ortho & Neuro)', code: 'OT-1', specialty: 'Orthopaedics', isEmergencyDedicated: false },
    { id: 'ot-ahm-2', branchId: 'br-ahm', name: 'Modular OT-2 (General & Lap)', code: 'OT-2', specialty: 'General Surgery', isEmergencyDedicated: false },
    { id: 'ot-ahm-emg', branchId: 'br-ahm', name: 'Emergency Trauma OT-3', code: 'OT-EMG', specialty: 'Emergency & Trauma', isEmergencyDedicated: true },
  ];

  const otBookings: OtBooking[] = [
    {
      ...base('ot-seed-1', 'ten-arogya', 'usr-arogya-doc4'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      otNumber: 'OT-AHM/2026-27/00001',
      patientId: p3.id,
      patientName: p3.fullName,
      patientUhid: p3.uhid,
      payerClass: p3.payerClass,
      admissionId: 'adm-ahm-105',
      procedureName: 'ORIF Left Clavicle with Titanium Locking Plate',
      specialty: 'Orthopaedics',
      otRoomId: 'ot-ahm-1',
      otRoomName: 'Modular OT-1 (Ortho & Neuro)',
      scheduledDate: today,
      startTime: '10:00',
      endTime: '12:00',
      isEmergency: false,
      surgeonId: 'usr-arogya-doc4',
      surgeonName: 'Dr. Vikramjeet Gill',
      anaesthetistId: 'usr-arogya-doc1',
      anaesthetistName: 'Dr. Kavita Deshmukh',
      nurseIds: ['usr-arogya-nurse'],
      nurseNames: ['Sister Lincy Thomas'],
      equipmentTags: ['C-Arm Fluoroscopy', 'Orthopaedic Fracture Table'],
      status: 'pre_op_ready',
      consentVerified: true,
      preOpChecklist: {
        fastingConfirmed: true,
        siteMarked: true,
        investigationsReviewed: true,
        bloodReserved: true,
      },
      whoChecklist: {
        signInDone: true,
        signInByName: 'Sister Lincy Thomas',
        signInAt: `${today}T09:15:00.000Z`,
        timeOutDone: false, // Deliberately false to demonstrate In-Theatre WHO gate!
        signOutDone: false,
      },
      swabInstrumentCount: { swabsInitial: 12, swabsFinal: 12, instrumentsMatched: true },
      consumablesUsed: [],
      consumablesPosted: false,
      consumablesChargeIds: [],
    },
    {
      ...base('ot-seed-2', 'ten-arogya', 'usr-arogya-doc3'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      otNumber: 'OT-AHM/2026-27/00002',
      patientId: p1.id,
      patientName: p1.fullName,
      patientUhid: p1.uhid,
      payerClass: p1.payerClass,
      procedureName: 'Laparoscopic Cholecystectomy',
      specialty: 'General Surgery',
      otRoomId: 'ot-ahm-2',
      otRoomName: 'Modular OT-2 (General & Lap)',
      scheduledDate: today,
      startTime: '14:00',
      endTime: '15:30',
      isEmergency: false,
      surgeonId: 'usr-arogya-doc3',
      surgeonName: 'Dr. Siddharth Nair',
      anaesthetistId: 'usr-arogya-doc2',
      anaesthetistName: 'Dr. Rohan Shah',
      nurseIds: [],
      nurseNames: [],
      equipmentTags: ['Laparoscopy Tower 4K'],
      status: 'approved',
      consentVerified: true,
      preOpChecklist: { fastingConfirmed: true, siteMarked: true, investigationsReviewed: true, bloodReserved: false },
      whoChecklist: { signInDone: false, timeOutDone: false, signOutDone: false },
      swabInstrumentCount: { swabsInitial: 10, swabsFinal: 10, instrumentsMatched: true },
      consumablesUsed: [],
      consumablesPosted: false,
      consumablesChargeIds: [],
    },
  ];

  // Radiology Templates & Seed Orders
  const radReportTemplates: RadReportTemplate[] = [
    {
      id: 'radtpl-cxr',
      modality: 'X-Ray',
      title: 'Chest X-Ray PA View (Normal / Acute)',
      defaultFindings: 'Both lung fields are clear. Costophrenic angles are sharp. Cardiac silhouette is within normal cardiothoracic ratio. Bony thorax intact.',
      defaultImpression: 'No active cardiopulmonary abnormality detected.',
    },
    {
      id: 'radtpl-ct-brain',
      modality: 'CT',
      title: 'NCCT Brain (Trauma / Stroke Protocol)',
      defaultFindings: 'No acute intracranial haemorrhage, midline shift, or territorial infarct seen. Ventricular system and basal cisterns are preserved. Calvarium intact.',
      defaultImpression: 'Normal non-contrast CT Brain study; no acute bleed.',
    },
    {
      id: 'radtpl-usg-abd',
      modality: 'USG',
      title: 'Ultrasound Whole Abdomen & Pelvis',
      defaultFindings: 'Liver normal in size and echotexture. Gallbladder distended with no calculi. Kidneys normal bilaterally with maintained CMD. No free fluid.',
      defaultImpression: 'Unremarkable abdominal ultrasound.',
    },
  ];

  const radOrders: RadOrder[] = [
    {
      ...base('rad-seed-1', 'ten-arogya', 'usr-arogya-doc4'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      accessionNumber: 'RAD-AHM/2026-27/00001',
      patientId: unknownErPat.id,
      patientName: unknownErPat.fullName,
      patientUhid: unknownErPat.uhid,
      payerClass: 'cash',
      orderedByDoctorId: 'usr-arogya-doc4',
      orderedByDoctorName: 'Dr. Vikramjeet Gill',
      modality: 'CT',
      studyName: 'NCCT Brain + Cervical Spine Screening',
      priority: 'stat',
      clinicalIndication: 'Polytrauma RTA with GCS 13/15 — rule out intracranial bleed',
      status: 'preliminary',
      scheduledAt: `${today}T07:25:00.000Z`,
      roomOrMachine: 'CT 128-Slice Suite',
      orderedAt: `${today}T07:18:00.000Z`,
      criticalFinding: true,
      dicomViewerPlaceholderUrl: 'pacs://viewer/RAD-AHM/2026-27/00001?status=integration_pending',
      pacsIntegrationNote: 'DICOMweb / PACS viewer integration planned; placeholder study link active for demo.',
      reportVersions: [
        {
          versionNumber: 1,
          stage: 'preliminary',
          findings: 'Small 6 mm right frontal acute subdural haematoma with mild sulcal effacement. No significant midline shift.',
          impression: 'CRITICAL: Small right frontal acute SDH — urgent neurosurgical correlation advised.',
          authoredById: 'usr-arogya-res',
          authoredByName: 'Dr. Priya Nair (Resident)',
          authoredAt: `${today}T07:42:00.000Z`,
        },
      ],
    },
    {
      ...base('rad-seed-2', 'ten-arogya', 'usr-arogya-doc1'),
      hospitalId: 'hosp-arogya-1',
      branchId: 'br-ahm',
      accessionNumber: 'RAD-AHM/2026-27/00002',
      patientId: p2.id,
      patientName: p2.fullName,
      patientUhid: p2.uhid,
      payerClass: p2.payerClass,
      orderedByDoctorId: 'usr-arogya-doc3',
      orderedByDoctorName: 'Dr. Siddharth Nair',
      modality: 'X-Ray',
      studyName: 'Chest X-Ray AP Portable',
      priority: 'routine',
      clinicalIndication: 'Post-angiography baseline cardiopulmonary check',
      status: 'ordered',
      orderedAt: `${today}T09:05:00.000Z`,
      criticalFinding: false,
      dicomViewerPlaceholderUrl: 'pacs://viewer/RAD-AHM/2026-27/00002?status=integration_pending',
      pacsIntegrationNote: 'DICOMweb / PACS viewer integration planned; placeholder study link active for demo.',
      reportVersions: [],
    },
  ];

  return {
    extraStoreItems,
    extraStockBatches,
    unknownErPat,
    erEncounters,
    icuFlowsheets,
    news2Alerts,
    otRooms,
    otBookings,
    radReportTemplates,
    radOrders,
  };
}
