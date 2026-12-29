import { ForbiddenError, NotFoundError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type {
  DigitalPresenceSection,
  HospitalDigitalPresence,
} from '../types/digitalPresence';
import { generateId, getDb, persistDb, type HmsDatabase } from './store';
import { assertTenantScope, hasPermission, recordAudit, requirePermission } from './guard';
import { nowISO } from '../utils/format';

export function buildDefaultDigitalPresenceSections(hospitalName: string): DigitalPresenceSection[] {
  return [
    {
      id: 'hero',
      label: 'Hero Banner',
      heading: `Trusted Healthcare at ${hospitalName}`,
      description: '24x7 emergency, OPD consultations, diagnostics, and seamless digital patient care.',
      enabled: true,
      order: 0,
    },
    {
      id: 'departments',
      label: 'Departments & Specialities',
      heading: 'Multi-Speciality Departments',
      description: 'Cardiology, General Medicine, Paediatrics, Orthopaedics, OBG, Lab & Imaging.',
      enabled: true,
      order: 1,
    },
    {
      id: 'doctors',
      label: 'Consultants Directory',
      heading: 'Meet Our Doctors',
      description: 'Experienced specialists available for in-person OPD and scheduled video consults.',
      enabled: true,
      order: 2,
    },
    {
      id: 'booking',
      label: 'Online Appointment Booking',
      heading: 'Book an Appointment Online',
      description: 'Reserve OPD tokens quickly and receive live waiting-room updates.',
      enabled: true,
      order: 3,
    },
    {
      id: 'telemedicine',
      label: 'Video Teleconsultation',
      heading: 'Secure Telemedicine Consults',
      description: 'Consult your assigned doctor remotely using hospital-configured Google Meet links.',
      enabled: true,
      order: 4,
    },
    {
      id: 'contact',
      label: 'Contact & OPD Hours',
      heading: 'Visit Us & 24x7 Helpdesk',
      description: 'Direct hospital reception phone, emergency contact, and OPD timings.',
      enabled: true,
      order: 5,
    },
  ];
}

export function reorderDigitalPresenceSections(
  sections: DigitalPresenceSection[],
  fromIndex: number,
  toIndex: number
): DigitalPresenceSection[] {
  const sorted = [...sections].sort((a, b) => a.order - b.order);
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= sorted.length ||
    toIndex >= sorted.length ||
    fromIndex === toIndex
  ) {
    return sorted;
  }
  const [moved] = sorted.splice(fromIndex, 1);
  sorted.splice(toIndex, 0, moved);
  return sorted.map((s, idx) => ({ ...s, order: idx }));
}

function ensureCollection(db: HmsDatabase): HospitalDigitalPresence[] {
  if (!Array.isArray(db.hospitalDigitalPresence)) {
    db.hospitalDigitalPresence = [];
  }
  return db.hospitalDigitalPresence;
}

export interface SaveDigitalPresenceInput {
  siteTitle: string;
  tagline: string;
  opdTimings: string;
  emergencyPhone: string;
  whatsappPhone: string;
  websiteUrl: string;
  bookingEnabled: boolean;
  portalBannerText: string;
  published: boolean;
  sections: DigitalPresenceSection[];
}

export const digitalPresenceApi = {
  /**
   * Returns the active tenant hospital's Digital Presence config or a non-persisted default preview.
   */
  getForHospital(session: SessionContext, hospitalId: string): HospitalDigitalPresence {
    const db = getDb();
    requirePermission(db, session, 'hospitals.view', 'hospitals');
    const hospital = db.hospitals.find((h) => h.id === hospitalId && h.deletedAt === null);
    if (!hospital) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hospital.tenantId, 'hospitals', hospitalId);

    const col = ensureCollection(db);
    const existing = col.find(
      (c) =>
        c.tenantId === hospital.tenantId &&
        c.hospitalId === hospital.id &&
        c.deletedAt === null
    );
    if (existing) {
      return {
        ...existing,
        sections: [...existing.sections].sort((a, b) => a.order - b.order),
      };
    }

    const ts = nowISO();
    return {
      id: `dp-default-${hospital.id}`,
      tenantId: hospital.tenantId,
      hospitalId: hospital.id,
      siteTitle: hospital.name,
      tagline: 'Patient-first clinical care, diagnostics, and digital convenience.',
      opdTimings: 'Mon–Sat · 09:00 AM – 07:00 PM IST',
      emergencyPhone: hospital.phone || '',
      whatsappPhone: hospital.phone || '',
      websiteUrl: hospital.website || '',
      bookingEnabled: true,
      portalBannerText: 'Access released reports, signed prescriptions & your Smart Patient ID online.',
      published: false,
      publishedAt: null,
      sections: buildDefaultDigitalPresenceSections(hospital.name),
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
  },

  /**
   * Saves tenant-isolated Digital Presence builder settings (Hospital Admin / update permission required).
   */
  saveForHospital(
    session: SessionContext,
    hospitalId: string,
    input: SaveDigitalPresenceInput
  ): HospitalDigitalPresence {
    const db = getDb();
    if (
      session.activeRoleCode === 'patient_portal' ||
      !hasPermission(session, 'hospitals.update')
    ) {
      throw new ForbiddenError('Only authorized hospital administrators can edit Digital Presence settings.');
    }
    const hospital = db.hospitals.find((h) => h.id === hospitalId && h.deletedAt === null);
    if (!hospital) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, hospital.tenantId, 'hospitals', hospitalId);

    const col = ensureCollection(db);
    const ts = nowISO();
    const normalizedSections = [...input.sections]
      .sort((a, b) => a.order - b.order)
      .map((s, idx) => ({
        ...s,
        heading: s.heading.trim(),
        description: s.description.trim(),
        order: idx,
      }));

    const existing = col.find(
      (c) =>
        c.tenantId === hospital.tenantId &&
        c.hospitalId === hospital.id &&
        c.deletedAt === null
    );

    if (existing) {
      existing.siteTitle = input.siteTitle.trim() || hospital.name;
      existing.tagline = input.tagline.trim();
      existing.opdTimings = input.opdTimings.trim();
      existing.emergencyPhone = input.emergencyPhone.trim();
      existing.whatsappPhone = input.whatsappPhone.trim();
      existing.websiteUrl = input.websiteUrl.trim();
      existing.bookingEnabled = Boolean(input.bookingEnabled);
      existing.portalBannerText = input.portalBannerText.trim();
      existing.published = Boolean(input.published);
      existing.publishedAt = input.published ? (existing.publishedAt || ts) : null;
      existing.sections = normalizedSections;
      existing.updatedAt = ts;
      existing.updatedBy = session.userId;
      existing.version += 1;

      recordAudit(db, session, {
        action: 'update',
        resource: 'hospitals',
        recordId: hospital.id,
        summary: `Updated Digital Presence builder (${existing.published ? 'Published' : 'Draft'}) for ${hospital.name}`,
      });
      persistDb(db);
      return existing;
    }

    const created: HospitalDigitalPresence = {
      id: generateId('hdp'),
      tenantId: hospital.tenantId,
      hospitalId: hospital.id,
      siteTitle: input.siteTitle.trim() || hospital.name,
      tagline: input.tagline.trim(),
      opdTimings: input.opdTimings.trim(),
      emergencyPhone: input.emergencyPhone.trim(),
      whatsappPhone: input.whatsappPhone.trim(),
      websiteUrl: input.websiteUrl.trim(),
      bookingEnabled: Boolean(input.bookingEnabled),
      portalBannerText: input.portalBannerText.trim(),
      published: Boolean(input.published),
      publishedAt: input.published ? ts : null,
      sections: normalizedSections,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };
    col.unshift(created);
    recordAudit(db, session, {
      action: 'create',
      resource: 'hospitals',
      recordId: hospital.id,
      summary: `Configured Digital Presence builder (${created.published ? 'Published' : 'Draft'}) for ${hospital.name}`,
    });
    persistDb(db);
    return created;
  },
};
