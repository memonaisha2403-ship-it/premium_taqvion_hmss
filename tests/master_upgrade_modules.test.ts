import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  clearDbCache,
  createMemoryStorageAdapter,
  resetDbToSeed,
  setStorageAdapter,
} from '../src/api';
import { TenantIsolationError, ValidationError } from '../src/types/common';

function setupFreshDb() {
  setStorageAdapter(createMemoryStorageAdapter());
  clearDbCache();
  return resetDbToSeed();
}

function futureDateISO(daysAhead = 365): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString().slice(0, 10);
}

test('OT Room Master: Reception permissions, CRUD, duplicate guard, inactive/maintenance block, delete guard & tenant isolation', () => {
  const db = setupFreshDb();
  const reception = api.auth.login('reception@arogyacare.in', 'demo123');
  assert.ok(reception.permissions.includes('ot.create'), 'Reception should have ot.create');
  assert.ok(reception.permissions.includes('ot.update'), 'Reception should have ot.update');
  assert.ok(reception.permissions.includes('ot.print'), 'Reception should have ot.print');

  // Create new OT room
  const room = api.ot.saveRoom(reception, {
    name: 'Modular OT 9',
    code: 'ot-m9',
    specialty: 'Orthopaedics',
    department: 'Operation Theatre',
    floor: '3rd Floor',
    capacity: 2,
    otType: 'Modular',
    equipmentAvailable: ['C-Arm', 'Laminar Airflow'],
    status: 'available',
    notes: 'Newly commissioned arthroscopy theatre',
  });
  assert.equal(room.code, 'OT-M9');
  assert.equal(room.isActive, true);
  assert.equal(room.status, 'available');

  // Duplicate code in same branch is blocked
  assert.throws(
    () =>
      api.ot.saveRoom(reception, {
        name: 'Duplicate Room',
        code: 'OT-M9',
        specialty: 'General Surgery',
      }),
    ValidationError
  );

  // Edit room details
  const updated = api.ot.saveRoom(reception, {
    id: room.id,
    name: 'Modular OT 9A',
    code: 'OT-M9',
    specialty: 'Joint Replacement',
    floor: '3rd Floor',
    capacity: 3,
    otType: 'Orthopedic',
    status: 'available',
  });
  assert.equal(updated.name, 'Modular OT 9A');
  assert.equal(updated.capacity, 3);

  // Cross-tenant room edit must fail
  const suryaDoc = api.auth.login('sameer.joshi@suryahealth.in', 'demo123');
  assert.throws(
    () => api.ot.setRoomStatus(suryaDoc, room.id, 'maintenance'),
    TenantIsolationError
  );

  // Maintenance blocks booking
  const patient = db.patients.find((p) => p.tenantId === 'ten-arogya')!;
  api.ot.setRoomStatus(reception, room.id, 'maintenance');
  assert.throws(
    () =>
      api.ot.bookSurgery(reception, {
        patientId: patient.id,
        procedureName: 'Knee Arthroscopy',
        specialty: 'Orthopaedics',
        otRoomId: room.id,
        scheduledDate: futureDateISO(2),
        startTime: '09:00',
        endTime: '11:00',
        isEmergency: false,
        priority: 'urgent',
        preOpInstructions: 'NPO 8 hours prior',
        surgeonId: 'usr-arogya-doc4',
        anaesthetistId: 'usr-arogya-doc1',
        nurseIds: ['usr-arogya-nurse'],
        equipmentTags: ['C-Arm'],
        consentVerified: true,
      }),
    ValidationError
  );

  // Inactive blocks booking
  api.ot.setRoomStatus(reception, room.id, 'inactive');
  assert.throws(
    () =>
      api.ot.bookSurgery(reception, {
        patientId: patient.id,
        procedureName: 'Knee Arthroscopy',
        specialty: 'Orthopaedics',
        otRoomId: room.id,
        scheduledDate: futureDateISO(2),
        startTime: '09:00',
        endTime: '11:00',
        isEmergency: false,
        surgeonId: 'usr-arogya-doc4',
        anaesthetistId: 'usr-arogya-doc1',
        nurseIds: ['usr-arogya-nurse'],
        equipmentTags: [],
        consentVerified: true,
      }),
    ValidationError
  );

  // Delete unused room succeeds
  api.ot.deleteUnusedRoom(reception, room.id);
  assert.equal(db.otRooms.some((r) => r.id === room.id), false);

  // Delete room that has existing bookings fails
  const usedRoomId = db.otBookings.find((b) => b.deletedAt === null)?.otRoomId;
  if (usedRoomId) {
    assert.throws(() => api.ot.deleteUnusedRoom(reception, usedRoomId), ValidationError);
  }
});

test('LIS Test & Parameter Builder: multi-param create, edit, duplicate, toggle active, delete unused & JSON import', () => {
  const db = setupFreshDb();
  const labTech = api.auth.login('labtech@arogyacare.in', 'demo123');

  const testItem = api.lis.saveCatalogTest(labTech, {
    code: 'iron_prof',
    name: 'Iron Studies Profile',
    category: 'biochemistry',
    department: 'Clinical Biochemistry',
    isProfile: true,
    specimenType: 'Serum (SST)',
    containerColor: 'Yellow SST',
    sampleVolume: '3 mL',
    tatMinutes: 180,
    isOutsourced: false,
    cashPricePaise: 95000,
    parameters: [
      {
        id: 'p1',
        code: 'fe',
        name: 'Serum Iron',
        unit: 'ug/dL',
        dataType: 'numeric',
        ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 60, high: 170, criticalLow: 30, criticalHigh: 300 }],
      },
      {
        id: 'p2',
        code: 'morph',
        name: 'Smear Appearance',
        unit: '',
        dataType: 'dropdown',
        dropdownOptions: ['Normal', 'Microcytic', 'Macrocytic'],
        ranges: [],
      },
      {
        id: 'p3',
        code: 'tsat',
        name: 'Transferrin Saturation',
        unit: '%',
        dataType: 'calculated',
        formula: '(FE / TIBC) * 100',
        ranges: [{ sex: 'Any', minAgeYears: 0, maxAgeYears: 120, low: 20, high: 50 }],
      },
    ],
  });

  assert.equal(testItem.code, 'IRON_PROF');
  assert.equal(testItem.parameters.length, 3);
  assert.equal(testItem.parameters[0].displayOrder, 1);
  assert.equal(testItem.parameters[2].displayOrder, 3);

  // Duplicate code blocked
  assert.throws(
    () =>
      api.lis.saveCatalogTest(labTech, {
        code: 'IRON_PROF',
        name: 'Duplicate Iron',
        category: 'biochemistry',
        isProfile: false,
        specimenType: 'Serum (SST)',
        containerColor: 'Yellow',
        tatMinutes: 120,
        isOutsourced: false,
        cashPricePaise: 50000,
        parameters: [],
      }),
    ValidationError
  );

  // Edit test name & price
  const edited = api.lis.saveCatalogTest(labTech, {
    id: testItem.id,
    code: 'IRON_PROF',
    name: 'Comprehensive Iron Studies',
    category: 'biochemistry',
    isProfile: true,
    specimenType: 'Serum (SST)',
    containerColor: 'Yellow SST',
    tatMinutes: 240,
    isOutsourced: false,
    cashPricePaise: 110000,
    parameters: testItem.parameters,
  });
  assert.equal(edited.name, 'Comprehensive Iron Studies');
  assert.equal(edited.cashPricePaise, 110000);

  // Duplicate clones all 3 parameters
  const cloned = api.lis.duplicateCatalogTest(labTech, testItem.id);
  assert.equal(cloned.parameters.length, 3);
  assert.notEqual(cloned.id, testItem.id);
  assert.ok(cloned.name.includes('(Copy)'));

  // Toggle active
  const toggled = api.lis.toggleCatalogTestActive(labTech, cloned.id);
  assert.equal(toggled.isActive, false);

  // Delete unused clone succeeds
  api.lis.deleteUnusedCatalogTest(labTech, cloned.id);
  const deletedClone = db.labTestCatalog.find((t) => t.id === cloned.id);
  assert.ok(deletedClone?.deletedAt !== null);

  // JSON import skips duplicate codes and imports new ones
  const imp = api.lis.importCatalogTests(labTech, [
    { code: 'IRON_PROF', name: 'Existing Skipped' },
    { code: 'VIT_B12_NEW', name: 'Vitamin B12 Assay', category: 'hormones', cashPricePaise: 80000 },
  ]);
  assert.equal(imp.imported, 1);
  assert.equal(imp.skipped, 1);

  // Delete used test fails
  const usedTestId = db.labWorkOrders.find((w) => w.deletedAt === null)?.testId;
  if (usedTestId) {
    assert.throws(() => api.lis.deleteUnusedCatalogTest(labTech, usedTestId), ValidationError);
  }
});

test('Pharmacy Vendors, Medicine Master & Direct Stock/GRN with H1/X narcotic register hook', () => {
  const db = setupFreshDb();
  const pharm = api.auth.login('pharmacy@arogyacare.in', 'demo123');

  // Shared Vendor Master create + edit
  const vendor = api.pharmacy.savePharmacyVendor(pharm, {
    code: 'vnd-medx',
    name: 'MedX Gujarat Distributors',
    gstin: '24AABCM1234F1Z5',
    drugLicenseNo: 'GJ-AHM-20B-7788',
    contactPerson: 'Kiran Shah',
    phone: '9825099887',
    email: 'sales@medx.in',
    city: 'Ahmedabad',
    paymentTermsDays: 30,
  });
  assert.ok(db.vendors.some((v) => v.id === vendor.id), 'Pharmacy vendor must reuse db.vendors');

  const updatedVendor = api.pharmacy.savePharmacyVendor(pharm, {
    id: vendor.id,
    code: 'VND-MEDX',
    name: 'MedX Gujarat Pharma LLP',
    gstin: '24AABCM1234F1Z5',
    drugLicenseNo: 'GJ-AHM-20B-7788',
    contactPerson: 'Kiran Shah',
    phone: '9825099887',
    email: 'orders@medx.in',
    city: 'Vadodara',
    paymentTermsDays: 45,
  });
  assert.equal(updatedVendor.city, 'Vadodara');
  assert.ok(api.pharmacy.listPharmacyVendors(pharm).some((v) => v.id === vendor.id));

  // Add & edit H1 medicine
  const drug = api.pharmacy.saveFormularyDrug(pharm, {
    code: 'DRG-TRAM50',
    genericName: 'Tramadol Hydrochloride',
    brandName: 'Ultramed 50',
    manufacturer: 'Sun Pharma',
    drugClass: 'Analgesic',
    allergyGroup: 'opioid',
    scheduleClass: 'H1',
    gstPercent: 12,
    mrpPaise: 12000,
    packUnit: 'Strip',
    dispenseUnit: 'Tablet',
    unitsPerPack: 10,
    reorderLevelUnits: 50,
    allowGenericSubstitution: false,
    isActive: true,
  });
  assert.equal(drug.unitMrpPaise, 1200);

  const editedDrug = api.pharmacy.updateFormularyDrug(pharm, drug.id, {
    mrpPaise: 15000,
    reorderLevelUnits: 80,
  });
  assert.equal(editedDrug.unitMrpPaise, 1500);
  assert.equal(editedDrug.reorderLevelUnits, 80);

  // Reject past expiry and zero qty
  assert.throws(
    () =>
      api.pharmacy.receivePharmacyStock(pharm, {
        drugId: drug.id,
        batchNumber: 'TRM-OLD',
        expiryDate: '2020-01-01',
        qtyAdded: 10,
        purchaseRatePaise: 8000,
        mrpPaise: 15000,
      }),
    ValidationError
  );
  assert.throws(
    () =>
      api.pharmacy.receivePharmacyStock(pharm, {
        drugId: drug.id,
        batchNumber: 'TRM-ZERO',
        expiryDate: futureDateISO(365),
        qtyAdded: 0,
        purchaseRatePaise: 8000,
        mrpPaise: 15000,
      }),
    ValidationError
  );

  // Valid GRN stock receipt creates batch AND writes H1 narcotic register receipt
  const beforeNarc = db.narcoticRegister.length;
  const batch = api.pharmacy.receivePharmacyStock(pharm, {
    drugId: drug.id,
    batchNumber: 'trm-2027a',
    expiryDate: futureDateISO(365),
    qtyAdded: 100,
    purchaseRatePaise: 9000,
    mrpPaise: 15000,
    vendorName: updatedVendor.name,
    invoiceNumber: 'INV-9001',
  });
  assert.equal(batch.batchNumber, 'TRM-2027A');
  assert.equal(batch.qtyAvailable, 100);
  assert.equal(batch.location, 'pharmacy');
  assert.equal(db.narcoticRegister.length, beforeNarc + 1, 'H1 stock receipt must append to narcoticRegister');

  // Receiving same batch again increments quantity
  const batchAgain = api.pharmacy.receivePharmacyStock(pharm, {
    drugId: drug.id,
    batchNumber: 'TRM-2027A',
    expiryDate: futureDateISO(365),
    qtyAdded: 25,
    purchaseRatePaise: 9000,
    mrpPaise: 15000,
    vendorName: updatedVendor.name,
    invoiceNumber: 'INV-9002',
  });
  assert.equal(batchAgain.qtyAvailable, 125);
});
