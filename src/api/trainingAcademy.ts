import { ForbiddenError, NotFoundError, ValidationError } from '../types/common';
import type { SessionContext } from '../types/auth';
import type {
  TrainingGuideCategory,
  TrainingGuideLanguage,
  TrainingGuideResource,
  TrainingLocalizedContent,
  TrainingResourceType,
} from '../types/trainingAcademy';
import {
  DEFAULT_TRAINING_GUIDES,
  isSafeExternalUrl,
} from '../data/trainingAcademyData';
import { generateId, getDb, persistDb, type HmsDatabase } from './store';
import { assertTenantScope, hasPermission, recordAudit } from './guard';
import { nowISO } from '../utils/format';

function getCustomCollection(db: HmsDatabase): TrainingGuideResource[] {
  if (!Array.isArray(db.trainingGuides)) {
    db.trainingGuides = [];
  }
  return db.trainingGuides;
}

function assertStaffTrainingAccess(session: SessionContext): void {
  if (session.activeRoleCode === 'patient_portal') {
    throw new ForbiddenError('Training Academy is restricted to authorized hospital staff.');
  }
}

function assertAdminTrainingAccess(session: SessionContext): void {
  assertStaffTrainingAccess(session);
  if (!hasPermission(session, 'hospitals.update')) {
    throw new ForbiddenError('Only authorized hospital administrators can manage training resources.');
  }
}

function resolveHospitalId(db: HmsDatabase, session: SessionContext, explicitId?: string): string {
  if (explicitId) {
    const h = db.hospitals.find((item) => item.id === explicitId && item.deletedAt === null);
    if (!h) throw new NotFoundError('Hospital not found.');
    assertTenantScope(db, session, h.tenantId, 'hospitals', h.id);
    return h.id;
  }
  const branch = db.branches.find((b) => b.id === session.branchId && b.deletedAt === null);
  if (branch?.hospitalId) return branch.hospitalId;
  const fallback = db.hospitals.find((h) => h.tenantId === session.tenantId && h.deletedAt === null);
  return fallback?.id || session.tenantId;
}

function normalizeLocalizedContent(
  input: Partial<Record<TrainingGuideLanguage, Partial<TrainingLocalizedContent>>>
): Record<TrainingGuideLanguage, TrainingLocalizedContent> {
  const enTitle = (input.en?.title || '').trim();
  const enSummary = (input.en?.summary || '').trim();
  if (!enTitle) {
    throw new ValidationError('English title is required.');
  }
  const enSteps = (input.en?.steps || []).map((s) => s.trim()).filter(Boolean);

  const normalizeLang = (lang: TrainingGuideLanguage): TrainingLocalizedContent => {
    const item = input[lang];
    const title = (item?.title || '').trim() || enTitle;
    const summary = (item?.summary || '').trim() || enSummary;
    const steps = (item?.steps || []).map((s) => s.trim()).filter(Boolean);
    return {
      title,
      summary,
      steps: steps.length > 0 ? steps : enSteps,
    };
  };

  return {
    en: { title: enTitle, summary: enSummary, steps: enSteps },
    hi: normalizeLang('hi'),
    gu: normalizeLang('gu'),
  };
}

export interface SaveTrainingResourceInput {
  hospitalId?: string;
  resourceType: TrainingResourceType;
  category: TrainingGuideCategory;
  targetRoles: string[];
  estimatedMinutes: number;
  route?: string;
  externalUrl?: string;
  isPublished?: boolean;
  content: Partial<Record<TrainingGuideLanguage, Partial<TrainingLocalizedContent>>>;
}

export const trainingAcademyApi = {
  /**
   * Read-only merge of built-in default training guides and tenant-isolated custom videos/manuals.
   * Never mutates the database on read.
   */
  listResources(session: SessionContext): TrainingGuideResource[] {
    assertStaffTrainingAccess(session);
    const db = getDb();
    const isAdmin = hasPermission(session, 'hospitals.update');
    const customList = Array.isArray(db.trainingGuides) ? db.trainingGuides : [];

    const visibleCustom = customList.filter((item) => {
      if (item.deletedAt !== null) return false;
      if (!session.isSuperAdmin && item.tenantId !== session.tenantId) return false;
      if (!isAdmin && !item.isPublished) return false;
      return true;
    });

    const mergedDefaults = DEFAULT_TRAINING_GUIDES.map((g) => ({
      ...g,
      content: {
        en: { ...g.content.en, steps: [...g.content.en.steps] },
        hi: { ...g.content.hi, steps: [...g.content.hi.steps] },
        gu: { ...g.content.gu, steps: [...g.content.gu.steps] },
      },
      targetRoles: [...g.targetRoles],
    }));

    return [...visibleCustom, ...mergedDefaults];
  },

  createResource(session: SessionContext, input: SaveTrainingResourceInput): TrainingGuideResource {
    assertAdminTrainingAccess(session);
    if (!isSafeExternalUrl(input.externalUrl)) {
      throw new ValidationError('External link must start with https:// or http://.');
    }
    if (input.route && !input.route.startsWith('/')) {
      throw new ValidationError('Module route must start with /.');
    }

    const db = getDb();
    const hospitalId = resolveHospitalId(db, session, input.hospitalId);
    const content = normalizeLocalizedContent(input.content);
    const roles = input.targetRoles.map((r) => r.trim()).filter(Boolean);
    const ts = nowISO();

    const record: TrainingGuideResource = {
      id: generateId('trg'),
      tenantId: session.tenantId,
      hospitalId,
      resourceType: input.resourceType,
      category: input.category,
      targetRoles: roles.length > 0 ? roles : ['reception'],
      estimatedMinutes: Math.max(1, Math.min(180, Math.round(input.estimatedMinutes || 5))),
      route: input.route?.trim() || undefined,
      externalUrl: input.externalUrl?.trim() || undefined,
      content,
      isCustom: true,
      isPublished: input.isPublished !== false,
      createdAt: ts,
      createdBy: session.userId,
      updatedAt: ts,
      updatedBy: session.userId,
      version: 1,
      deletedAt: null,
    };

    const col = getCustomCollection(db);
    col.unshift(record);

    recordAudit(db, session, {
      action: 'create',
      resource: 'hospitals',
      recordId: record.id,
      summary: `Added training ${record.resourceType}: ${record.content.en.title}`,
    });

    persistDb(db);
    return record;
  },

  updateResource(
    session: SessionContext,
    resourceId: string,
    input: Partial<SaveTrainingResourceInput>
  ): TrainingGuideResource {
    assertAdminTrainingAccess(session);
    if (input.externalUrl !== undefined && !isSafeExternalUrl(input.externalUrl)) {
      throw new ValidationError('External link must start with https:// or http://.');
    }
    if (input.route && !input.route.startsWith('/')) {
      throw new ValidationError('Module route must start with /.');
    }

    const db = getDb();
    const col = getCustomCollection(db);
    const existing = col.find((item) => item.id === resourceId && item.deletedAt === null);
    if (!existing) throw new NotFoundError('Custom training resource not found.');
    assertTenantScope(db, session, existing.tenantId, 'hospitals', existing.id);

    if (input.resourceType) existing.resourceType = input.resourceType;
    if (input.category) existing.category = input.category;
    if (input.targetRoles) {
      const roles = input.targetRoles.map((r) => r.trim()).filter(Boolean);
      if (roles.length > 0) existing.targetRoles = roles;
    }
    if (input.estimatedMinutes !== undefined) {
      existing.estimatedMinutes = Math.max(1, Math.min(180, Math.round(input.estimatedMinutes || 5)));
    }
    if (input.route !== undefined) existing.route = input.route.trim() || undefined;
    if (input.externalUrl !== undefined) existing.externalUrl = input.externalUrl.trim() || undefined;
    if (input.isPublished !== undefined) existing.isPublished = Boolean(input.isPublished);
    if (input.content) {
      existing.content = normalizeLocalizedContent({
        en: { ...existing.content.en, ...input.content.en },
        hi: { ...existing.content.hi, ...input.content.hi },
        gu: { ...existing.content.gu, ...input.content.gu },
      });
    }

    existing.updatedAt = nowISO();
    existing.updatedBy = session.userId;
    existing.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'hospitals',
      recordId: existing.id,
      summary: `Updated training ${existing.resourceType}: ${existing.content.en.title}`,
    });

    persistDb(db);
    return existing;
  },

  deleteResource(session: SessionContext, resourceId: string): void {
    assertAdminTrainingAccess(session);
    const db = getDb();
    const col = getCustomCollection(db);
    const existing = col.find((item) => item.id === resourceId && item.deletedAt === null);
    if (!existing) throw new NotFoundError('Custom training resource not found.');
    assertTenantScope(db, session, existing.tenantId, 'hospitals', existing.id);

    existing.deletedAt = nowISO();
    existing.updatedAt = existing.deletedAt;
    existing.updatedBy = session.userId;
    existing.version += 1;

    recordAudit(db, session, {
      action: 'update',
      resource: 'hospitals',
      recordId: existing.id,
      summary: `Removed training ${existing.resourceType}: ${existing.content.en.title}`,
    });

    persistDb(db);
  },
};
