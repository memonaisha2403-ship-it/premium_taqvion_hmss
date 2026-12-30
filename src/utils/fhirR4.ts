import type { Patient } from '../types/patient';
import type { AllergyRecord, Encounter, ProblemListItem, Prescription } from '../types/emr';
import type { LabWorkOrder } from '../types/lis';
import type { Vitals } from '../types/opd';
import type {
  FhirR4Bundle,
  FhirR4BundleEntry,
  FhirValidationResult,
} from '../types/compliance';

function mapGender(sex: Patient['sex']): 'male' | 'female' | 'other' {
  if (sex === 'M') return 'male';
  if (sex === 'F') return 'female';
  return 'other';
}

export function buildPatientFhirR4Bundle(params: {
  patient: Patient;
  hospitalName: string;
  allergies: AllergyRecord[];
  problems: ProblemListItem[];
  encounters: Encounter[];
  prescriptions: Prescription[];
  labOrders: LabWorkOrder[];
  vitals: Vitals[];
}): FhirR4Bundle {
  const { patient, hospitalName, allergies, problems, encounters, prescriptions, labOrders, vitals } =
    params;
  const ts = new Date().toISOString();
  const entries: FhirR4BundleEntry[] = [];
  const patientRef = `Patient/${patient.id}`;

  const identifiers: Array<Record<string, unknown>> = [
    {
      use: 'usual',
      system: 'urn:taqvion:uhid',
      value: patient.uhid,
    },
  ];
  if (patient.abhaNumber) {
    identifiers.push({
      use: 'official',
      system: 'https://healthid.abdm.gov.in', // UNVERIFIED sandbox profile URI
      value: patient.abhaNumber,
    });
  }

  entries.push({
    fullUrl: `urn:uuid:${patient.id}`,
    resource: {
      resourceType: 'Patient',
      id: patient.id,
      meta: {
        profile: ['https://nrces.in/ndhm/fhir/r4/StructureDefinition/Patient'],
      },
      identifier: identifiers,
      active: true,
      name: [{ use: 'official', text: patient.fullName }],
      telecom: [{ system: 'phone', value: patient.mobile, use: 'mobile' }],
      gender: mapGender(patient.sex),
      birthDate: patient.dob,
      address: [
        {
          city: patient.city,
          state: patient.state ?? 'Gujarat',
          postalCode: patient.pinCode,
          country: 'IN',
        },
      ],
      managingOrganization: { display: hospitalName },
    },
  });

  for (const al of allergies) {
    entries.push({
      fullUrl: `urn:uuid:${al.id}`,
      resource: {
        resourceType: 'AllergyIntolerance',
        id: al.id,
        clinicalStatus: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
              code: al.status === 'active' ? 'active' : 'resolved',
            },
          ],
        },
        category: [al.category === 'drug' ? 'medication' : al.category],
        criticality: al.severity === 'life_threatening' || al.severity === 'severe' ? 'high' : 'low',
        code: { text: al.substance },
        patient: { reference: patientRef, display: patient.fullName },
      },
    });
  }

  for (const prob of problems) {
    entries.push({
      fullUrl: `urn:uuid:${prob.id}`,
      resource: {
        resourceType: 'Condition',
        id: prob.id,
        clinicalStatus: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
              code: prob.status === 'resolved' ? 'resolved' : 'active',
            },
          ],
        },
        code: {
          coding: prob.icd10Code
            ? [{ system: 'http://hl7.org/fhir/sid/icd-10', code: prob.icd10Code, display: prob.title }]
            : undefined,
          text: prob.title,
        },
        subject: { reference: patientRef },
        onsetDateTime: prob.onsetDate,
      },
    });
  }

  for (const enc of encounters) {
    entries.push({
      fullUrl: `urn:uuid:${enc.id}`,
      resource: {
        resourceType: 'Encounter',
        id: enc.id,
        status: enc.status === 'signed' ? 'finished' : 'in-progress',
        class: {
          system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
          code: 'AMB',
          display: 'ambulatory',
        },
        subject: { reference: patientRef },
        period: { start: enc.visitDate },
        reasonCode: enc.icd10Diagnoses.map((d) => ({
          coding: [{ system: 'http://hl7.org/fhir/sid/icd-10', code: d.code, display: d.title }],
          text: d.title,
        })),
      },
    });
  }

  for (const rx of prescriptions) {
    for (const item of rx.items) {
      const mrId = `${rx.id}-${item.id}`;
      entries.push({
        fullUrl: `urn:uuid:${mrId}`,
        resource: {
          resourceType: 'MedicationRequest',
          id: mrId,
          status: rx.status === 'signed' ? 'active' : 'draft',
          intent: 'order',
          medicationCodeableConcept: {
            text: `${item.genericName} (${item.brandName}) ${item.dose}`,
          },
          subject: { reference: patientRef },
          authoredOn: rx.signedAt ?? rx.createdAt,
          dosageInstruction: [
            {
              text: `${item.dose} · ${item.frequency} · ${item.route} · ${item.durationDays}d (${item.timingInstruction})`,
            },
          ],
        },
      });
    }
  }

  for (const lab of labOrders.filter((l) => l.status === 'released' || l.status === 'validated')) {
    entries.push({
      fullUrl: `urn:uuid:${lab.id}`,
      resource: {
        resourceType: 'DiagnosticReport',
        id: lab.id,
        status: lab.status === 'released' ? 'final' : 'preliminary',
        code: { text: `${lab.testName} (${lab.testCode})` },
        subject: { reference: patientRef },
        effectiveDateTime: lab.releasedAt ?? lab.updatedAt,
        conclusion: lab.interpretation ?? lab.resultValues.map((v) => `${v.name}: ${v.valueText} ${v.unit}`).join('; '),
      },
    });
  }

  for (const v of vitals) {
    if (v.bpSystolic !== undefined && v.bpDiastolic !== undefined) {
      entries.push({
        fullUrl: `urn:uuid:${v.id}-bp`,
        resource: {
          resourceType: 'Observation',
          id: `${v.id}-bp`,
          status: 'final',
          category: [
            { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'vital-signs' }] },
          ],
          code: { text: 'Blood pressure panel' },
          subject: { reference: patientRef },
          effectiveDateTime: v.recordedAt,
          valueString: `${v.bpSystolic}/${v.bpDiastolic} mmHg`,
        },
      });
    }
  }

  return {
    resourceType: 'Bundle',
    id: `bundle-${patient.id}-${Date.now()}`,
    meta: {
      lastUpdated: ts,
      profile: ['https://nrces.in/ndhm/fhir/r4/StructureDefinition/DocumentBundle'],
    },
    type: 'collection',
    timestamp: ts,
    total: entries.length,
    entry: entries,
  };
}

export function validateFhirR4Bundle(bundle: FhirR4Bundle): FhirValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const resourceCounts: Record<string, number> = {};

  if (!bundle || typeof bundle !== 'object') {
    return { valid: false, errors: ['Bundle payload is empty or not an object.'], warnings, resourceCounts };
  }
  if (bundle.resourceType !== 'Bundle') {
    errors.push(`Expected resourceType "Bundle", got "${String(bundle.resourceType)}".`);
  }
  if (bundle.type !== 'collection') {
    errors.push(`Expected Bundle.type "collection", got "${String(bundle.type)}".`);
  }
  if (!bundle.timestamp || Number.isNaN(Date.parse(bundle.timestamp))) {
    errors.push('Bundle.timestamp must be a valid ISO-8601 timestamp.');
  }
  if (!Array.isArray(bundle.entry)) {
    errors.push('Bundle.entry must be an array.');
    return { valid: false, errors, warnings, resourceCounts };
  }
  if (bundle.total !== bundle.entry.length) {
    errors.push(`Bundle.total (${bundle.total}) does not match entry length (${bundle.entry.length}).`);
  }

  const patientIds = new Set<string>();
  const seenFullUrls = new Set<string>();
  const seenResourceKeys = new Set<string>();

  for (const item of bundle.entry) {
    if (!item.fullUrl || (!item.fullUrl.startsWith('urn:uuid:') && !item.fullUrl.startsWith('http'))) {
      errors.push(`Entry missing valid fullUrl: "${String(item.fullUrl)}".`);
    } else if (seenFullUrls.has(item.fullUrl)) {
      errors.push(`Duplicate Bundle.entry.fullUrl detected: "${item.fullUrl}".`);
    } else {
      seenFullUrls.add(item.fullUrl);
    }

    const res = item.resource;
    if (!res || !res.resourceType || !res.id) {
      errors.push('Entry resource missing mandatory resourceType or id.');
      continue;
    }
    const resourceKey = `${res.resourceType}/${res.id}`;
    if (seenResourceKeys.has(resourceKey)) {
      errors.push(`Duplicate resource identifier in bundle: "${resourceKey}".`);
    } else {
      seenResourceKeys.add(resourceKey);
    }

    resourceCounts[res.resourceType] = (resourceCounts[res.resourceType] ?? 0) + 1;
    if (res.resourceType === 'Patient') {
      patientIds.add(`Patient/${res.id}`);
      const gender = res.gender as string | undefined;
      if (!gender || !['male', 'female', 'other', 'unknown'].includes(gender)) {
        errors.push(`Patient/${res.id} has invalid FHIR gender "${String(gender)}".`);
      }
      if (!Array.isArray(res.name) || res.name.length === 0) {
        errors.push(`Patient/${res.id} missing name array.`);
      }
      if (!Array.isArray(res.identifier) || res.identifier.length === 0) {
        errors.push(`Patient/${res.id} missing identifier array.`);
      } else {
        const hasAbha = (res.identifier as Array<Record<string, unknown>>).some(
          (idn) => String(idn.system || '').includes('abdm') && Boolean(idn.value)
        );
        if (!hasAbha) {
          warnings.push(`Patient/${res.id} has no ABHA identifier (local UHID only).`);
        }
      }
      if (res.birthDate && Number.isNaN(Date.parse(String(res.birthDate)))) {
        errors.push(`Patient/${res.id} has invalid birthDate "${String(res.birthDate)}".`);
      }
    }
  }

  if (patientIds.size === 0) {
    errors.push('Bundle must contain at least one Patient resource.');
  }

  for (const item of bundle.entry) {
    const res = item.resource;
    if (!res || res.resourceType === 'Patient') continue;
    const subj = (res.subject ?? res.patient) as { reference?: string } | undefined;
    if (!subj?.reference || !patientIds.has(subj.reference)) {
      errors.push(
        `${res.resourceType}/${res.id} references unknown patient "${String(subj?.reference)}".`
      );
    }
    if (res.resourceType === 'AllergyIntolerance' && (!res.code || !res.clinicalStatus)) {
      errors.push(`AllergyIntolerance/${res.id} missing code or clinicalStatus.`);
    }
    if (res.resourceType === 'Condition' && (!res.code || !res.clinicalStatus)) {
      errors.push(`Condition/${res.id} missing code or clinicalStatus.`);
    }
    if (res.resourceType === 'Encounter' && (!res.status || !res.class)) {
      errors.push(`Encounter/${res.id} missing status or class.`);
    }
    if (res.resourceType === 'MedicationRequest' && (!res.status || !res.intent || !res.medicationCodeableConcept)) {
      errors.push(`MedicationRequest/${res.id} missing status, intent, or medicationCodeableConcept.`);
    }
    if (res.resourceType === 'DiagnosticReport' && (!res.status || !res.code)) {
      errors.push(`DiagnosticReport/${res.id} missing status or code.`);
    }
    if (res.resourceType === 'Observation' && (!res.status || !res.code)) {
      errors.push(`Observation/${res.id} missing status or code.`);
    }
  }

  if (!bundle.meta?.profile || bundle.meta.profile.length === 0) {
    warnings.push('Bundle.meta.profile is not specified (expected NRCES DocumentBundle profile for ABDM).');
  }
  warnings.push('LOCAL ONLY: Structural FHIR R4 validation passed locally; official NHA NRCES IG validator is NOT CONNECTED.');
  warnings.push('DATA NOTE: Verify whether this bundle contains DEMO/TEST patient records before any external sandbox submission.');

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    resourceCounts,
  };
}
