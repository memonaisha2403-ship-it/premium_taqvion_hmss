import type { BaseEntity } from './common';

export type DigitalPresenceSectionId =
  | 'hero'
  | 'departments'
  | 'doctors'
  | 'booking'
  | 'telemedicine'
  | 'contact';

export interface DigitalPresenceSection {
  id: DigitalPresenceSectionId;
  label: string;
  heading: string;
  description: string;
  enabled: boolean;
  order: number;
}

/**
 * Tenant-isolated Hospital Digital Presence / mini-website builder configuration.
 * Does NOT alter the external taqvionhms.site marketing site.
 */
export interface HospitalDigitalPresence extends BaseEntity {
  hospitalId: string;
  branchId?: string;
  siteTitle: string;
  tagline: string;
  opdTimings: string;
  emergencyPhone: string;
  whatsappPhone: string;
  websiteUrl: string;
  bookingEnabled: boolean;
  portalBannerText: string;
  published: boolean;
  publishedAt?: string | null;
  sections: DigitalPresenceSection[];
}
