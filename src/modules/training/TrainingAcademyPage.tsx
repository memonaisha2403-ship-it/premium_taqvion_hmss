import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  FileText,
  GraduationCap,
  Maximize2,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Video,
} from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import { toast } from '../../store/useToastStore';
import { trainingAcademyApi } from '../../api/trainingAcademy';
import {
  TRAINING_CATEGORY_LABELS,
  TRAINING_LANGUAGE_LABELS,
  TRAINING_ROLE_OPTIONS,
  TRAINING_TYPE_LABELS,
  isSafeExternalUrl,
} from '../../data/trainingAcademyData';
import type {
  TrainingGuideCategory,
  TrainingGuideLanguage,
  TrainingGuideResource,
  TrainingResourceType,
} from '../../types/trainingAcademy';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  Select,
  StatusChip,
  Textarea,
} from '../../components/ui';

const TYPE_ICON: Record<TrainingResourceType, typeof BookOpen> = {
  guide: BookOpen,
  video: Video,
  manual: FileText,
};

const EMPTY_FORM = {
  resourceType: 'video' as TrainingResourceType,
  category: 'patient_id' as TrainingGuideCategory,
  targetRoles: ['reception'] as string[],
  estimatedMinutes: 5,
  route: '/patients',
  externalUrl: '',
  isPublished: true,
  enTitle: '',
  enSummary: '',
  enSteps: '',
  hiTitle: '',
  hiSummary: '',
  hiSteps: '',
  guTitle: '',
  guSummary: '',
  guSteps: '',
};

function parseSteps(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function TrainingAcademyPage() {
  const navigate = useNavigate();
  const { session, language, can } = useAuthStore();
  const canManage = can('hospitals.update');

  const initialLang: TrainingGuideLanguage =
    language === 'hi' || language === 'gu' ? language : 'en';
  const [guideLang, setGuideLang] = useState<TrainingGuideLanguage>(initialLang);

  const initialRole =
    session?.activeRoleCode &&
    TRAINING_ROLE_OPTIONS.some((r) => r.code === session.activeRoleCode)
      ? session.activeRoleCode
      : 'all';
  const [selectedRole, setSelectedRole] = useState<string>(initialRole);
  const [typeFilter, setTypeFilter] = useState<'all' | TrainingResourceType>('all');
  const [search, setSearch] = useState('');
  const [demoMode, setDemoMode] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  // Local practice checklist progress (keyed by `${resourceId}:${stepIndex}`)
  const [completedSteps, setCompletedSteps] = useState<Record<string, boolean>>({});

  // Admin modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formTab, setFormTab] = useState<TrainingGuideLanguage>('en');
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');

  const resources = useMemo<TrainingGuideResource[]>(() => {
    if (!session) return [];
    void refreshTick;
    try {
      return trainingAcademyApi.listResources(session);
    } catch {
      return [];
    }
  }, [session, refreshTick]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return resources.filter((item) => {
      if (selectedRole !== 'all' && !item.targetRoles.includes(selectedRole)) {
        return false;
      }
      if (typeFilter !== 'all' && item.resourceType !== typeFilter) {
        return false;
      }
      if (q) {
        const localized = item.content[guideLang] || item.content.en;
        const haystack = [
          localized.title,
          localized.summary,
          item.content.en.title,
          TRAINING_CATEGORY_LABELS[item.category],
          ...item.targetRoles,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [resources, selectedRole, typeFilter, search, guideLang]);

  const toggleStep = (resourceId: string, stepIdx: number) => {
    const key = `${resourceId}:${stepIdx}`;
    setCompletedSteps((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const openCreateModal = () => {
    setEditingId(null);
    setFormTab('en');
    setForm(EMPTY_FORM);
    setFormError('');
    setModalOpen(true);
  };

  const openEditModal = (item: TrainingGuideResource) => {
    setEditingId(item.id);
    setFormTab('en');
    setFormError('');
    setForm({
      resourceType: item.resourceType,
      category: item.category,
      targetRoles: [...item.targetRoles],
      estimatedMinutes: item.estimatedMinutes,
      route: item.route || '',
      externalUrl: item.externalUrl || '',
      isPublished: item.isPublished,
      enTitle: item.content.en.title,
      enSummary: item.content.en.summary,
      enSteps: item.content.en.steps.join('\n'),
      hiTitle: item.content.hi.title,
      hiSummary: item.content.hi.summary,
      hiSteps: item.content.hi.steps.join('\n'),
      guTitle: item.content.gu.title,
      guSummary: item.content.gu.summary,
      guSteps: item.content.gu.steps.join('\n'),
    });
    setModalOpen(true);
  };

  const toggleRoleInForm = (roleCode: string) => {
    setForm((prev) => {
      const exists = prev.targetRoles.includes(roleCode);
      const next = exists
        ? prev.targetRoles.filter((r) => r !== roleCode)
        : [...prev.targetRoles, roleCode];
      return { ...prev, targetRoles: next };
    });
  };

  const handleSave = () => {
    if (!session) return;
    if (!form.enTitle.trim()) {
      setFormError('English title is required.');
      setFormTab('en');
      return;
    }
    if (!isSafeExternalUrl(form.externalUrl)) {
      setFormError('Video or manual URL must start with https:// or http://.');
      return;
    }
    if (form.route.trim() && !form.route.trim().startsWith('/')) {
      setFormError('Optional module route must start with / (e.g. /patients).');
      return;
    }
    if (form.targetRoles.length === 0) {
      setFormError('Select at least one target staff role.');
      return;
    }

    const payload = {
      resourceType: form.resourceType,
      category: form.category,
      targetRoles: form.targetRoles,
      estimatedMinutes: Number(form.estimatedMinutes) || 5,
      route: form.route.trim() || undefined,
      externalUrl: form.externalUrl.trim() || undefined,
      isPublished: form.isPublished,
      content: {
        en: {
          title: form.enTitle,
          summary: form.enSummary,
          steps: parseSteps(form.enSteps),
        },
        hi: {
          title: form.hiTitle,
          summary: form.hiSummary,
          steps: parseSteps(form.hiSteps),
        },
        gu: {
          title: form.guTitle,
          summary: form.guSummary,
          steps: parseSteps(form.guSteps),
        },
      },
    };

    try {
      if (editingId) {
        trainingAcademyApi.updateResource(session, editingId, payload);
        toast.success('Training updated', 'Custom resource changes saved.');
      } else {
        trainingAcademyApi.createResource(session, payload);
        toast.success('Training added', 'New video/manual is now available in the academy.');
      }
      setModalOpen(false);
      setRefreshTick((n) => n + 1);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save training resource.');
    }
  };

  const handleDelete = (item: TrainingGuideResource) => {
    if (!session || !item.isCustom) return;
    try {
      trainingAcademyApi.deleteResource(session, item.id);
      toast.success('Resource removed', `Removed "${item.content.en.title}".`);
      setRefreshTick((n) => n + 1);
    } catch (err) {
      toast.error('Remove failed', err instanceof Error ? err.message : 'Unable to remove resource.');
    }
  };

  const handleTogglePublish = (item: TrainingGuideResource) => {
    if (!session || !item.isCustom) return;
    try {
      trainingAcademyApi.updateResource(session, item.id, { isPublished: !item.isPublished });
      toast.success(
        item.isPublished ? 'Moved to draft' : 'Published',
        `"${item.content.en.title}" status updated.`
      );
      setRefreshTick((n) => n + 1);
    } catch (err) {
      toast.error('Update failed', err instanceof Error ? err.message : 'Unable to update status.');
    }
  };

  if (session?.activeRoleCode === 'patient_portal') {
    return (
      <EmptyState
        title="Staff Training Academy"
        description="Role-based training guides are available exclusively to authorized hospital staff."
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <GraduationCap className="h-5 w-5 text-[#020B2D]" />
            <h1 className="text-xl font-bold text-[#020B2D]">
              TAQVION Training Academy
            </h1>
            <StatusChip
              tone={demoMode ? 'blue' : 'neutral'}
              label={demoMode ? 'Synthetic Demo Mode' : 'Reference Mode'}
            />
          </div>
          <p className="mt-1 text-xs text-slate-600">
            Role-based EN / HI / GU step-by-step onboarding guides, hospital SOP manuals, and training videos.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Maximize2 className="h-4 w-4" />}
            onClick={() => navigate('/exhibition')}
          >
            Exhibition Mode
          </Button>
          {canManage && (
            <Button
              size="sm"
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={openCreateModal}
            >
              Add Video / Manual
            </Button>
          )}
        </div>
      </div>

      {/* Synthetic Demo Sandbox Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#12D9FF]/40 bg-[#020B2D] px-4 py-3 text-white">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#12D9FF]" />
          <div className="text-xs leading-relaxed">
            <div className="font-semibold text-white">
              Safe Training Practice — Zero Real Patient Data
            </div>
            <p className="text-slate-300">
              {demoMode
                ? 'Checklist progress stays local to this session for safe walkthroughs. Use synthetic demo records when practicing in any module.'
                : 'Reference mode active. Switch back to Synthetic Demo Mode to display guided practice reminders.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setDemoMode((v) => !v)}
          className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
            demoMode
              ? 'border-[#12D9FF] bg-[#12D9FF]/15 text-[#12D9FF]'
              : 'border-white/25 bg-white/10 text-white hover:bg-white/20'
          }`}
        >
          {demoMode ? 'Demo Mode: ON' : 'Demo Mode: OFF'}
        </button>
      </div>

      {/* Language, Role, Type & Search Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Guide Language Toggle */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Training guide language">
            {(['en', 'hi', 'gu'] as TrainingGuideLanguage[]).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setGuideLang(code)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  guideLang === code
                    ? 'border-[#020B2D] bg-[#020B2D] text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-[#12D9FF]'
                }`}
              >
                {TRAINING_LANGUAGE_LABELS[code]}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-40">
              <Select
                aria-label="Filter by resource type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'all' | TrainingResourceType)}
              >
                <option value="all">All Formats</option>
                <option value="guide">Step-by-Step Guides</option>
                <option value="video">Training Videos</option>
                <option value="manual">SOP Manuals</option>
              </Select>
            </div>
            <div className="relative w-56 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                aria-label="Search training guides"
                placeholder="Search guides, roles..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
          </div>
        </div>

        {/* Role filter chips */}
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by staff role">
          {TRAINING_ROLE_OPTIONS.map((role) => (
            <button
              key={role.code}
              type="button"
              onClick={() => setSelectedRole(role.code)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                selectedRole === role.code
                  ? 'border-[#12D9FF] bg-[#12D9FF]/15 text-[#020B2D] font-semibold'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {role.label}
            </button>
          ))}
        </div>
      </div>

      {/* Resource Cards */}
      {filtered.length === 0 ? (
        <EmptyState
          title="No matching training resources"
          description="Try switching the role filter to All Roles or clearing your search."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSelectedRole('all');
                setTypeFilter('all');
                setSearch('');
              }}
            >
              Reset Filters
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {filtered.map((item) => {
            const Icon = TYPE_ICON[item.resourceType];
            const localized = item.content[guideLang] || item.content.en;
            const totalSteps = localized.steps.length;
            const doneCount = localized.steps.filter((_, idx) => completedSteps[`${item.id}:${idx}`]).length;
            const progressPct = totalSteps > 0 ? Math.round((doneCount / totalSteps) * 100) : 0;

            return (
              <article
                key={item.id}
                className="flex flex-col rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#020B2D] text-[#12D9FF]">
                      <Icon className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        {TRAINING_TYPE_LABELS[item.resourceType]} · {TRAINING_CATEGORY_LABELS[item.category]}
                      </div>
                      <h2 className="text-sm font-bold text-[#020B2D]">{localized.title}</h2>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {item.isCustom && (
                      <StatusChip
                        tone={item.isPublished ? 'green' : 'amber'}
                        label={item.isPublished ? 'Hospital Custom' : 'Draft'}
                      />
                    )}
                    <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      <Clock className="h-3 w-3" />
                      {item.estimatedMinutes} min
                    </span>
                  </div>
                </div>

                {localized.summary && (
                  <p className="mt-3 text-xs leading-relaxed text-slate-600">{localized.summary}</p>
                )}

                {/* Target roles */}
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {item.targetRoles.map((roleCode) => {
                    const label =
                      TRAINING_ROLE_OPTIONS.find((r) => r.code === roleCode)?.label || roleCode;
                    return (
                      <span
                        key={roleCode}
                        className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                      >
                        {label}
                      </span>
                    );
                  })}
                </div>

                {/* Interactive practice steps */}
                {totalSteps > 0 && (
                  <div className="mt-4 rounded-lg border border-slate-100 bg-slate-50 p-3">
                    <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-slate-600">
                      <span>Practice Checklist</span>
                      <span>
                        {doneCount}/{totalSteps} ({progressPct}%)
                      </span>
                    </div>
                    <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full rounded-full bg-[#12D9FF] transition-all"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                    <ul className="space-y-2">
                      {localized.steps.map((stepText, idx) => {
                        const checked = Boolean(completedSteps[`${item.id}:${idx}`]);
                        return (
                          <li key={idx}>
                            <button
                              type="button"
                              onClick={() => toggleStep(item.id, idx)}
                              className="flex w-full items-start gap-2 text-left text-xs text-slate-700 hover:text-[#020B2D] cursor-pointer"
                            >
                              {checked ? (
                                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                              ) : (
                                <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                              )}
                              <span className={checked ? 'line-through text-slate-400' : ''}>
                                {stepText}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {/* Card actions */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <div className="flex flex-wrap items-center gap-2">
                    {item.route && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => navigate(item.route!)}
                      >
                        <span>Open Module</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {item.externalUrl && isSafeExternalUrl(item.externalUrl) && (
                      <a
                        href={item.externalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#12D9FF] bg-[#12D9FF]/10 px-3 text-xs font-semibold text-[#020B2D] hover:bg-[#12D9FF]/20"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {item.resourceType === 'video' ? 'Watch Video' : 'Open Manual'}
                      </a>
                    )}
                  </div>

                  {canManage && item.isCustom && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleTogglePublish(item)}
                        className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                      >
                        {item.isPublished ? 'Unpublish' : 'Publish'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(item)}
                        aria-label={`Edit ${item.content.en.title}`}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#020B2D] cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(item)}
                        aria-label={`Delete ${item.content.en.title}`}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Admin Add / Edit Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingId ? 'Edit Custom Training Resource' : 'Add Training Video, Manual or Guide'}
        subtitle="Tenant-isolated resource stored for your hospital staff. External links must use https:// or http://."
        maxWidthClass="max-w-2xl"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSave}>
              {editingId ? 'Save Changes' : 'Add Resource'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {formError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Format</label>
              <Select
                value={form.resourceType}
                onChange={(e) =>
                  setForm((f) => ({ ...f, resourceType: e.target.value as TrainingResourceType }))
                }
              >
                <option value="video">Training Video</option>
                <option value="manual">SOP Manual</option>
                <option value="guide">Step-by-Step Guide</option>
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Category</label>
              <Select
                value={form.category}
                onChange={(e) =>
                  setForm((f) => ({ ...f, category: e.target.value as TrainingGuideCategory }))
                }
              >
                {Object.entries(TRAINING_CATEGORY_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Duration (min)</label>
              <Input
                type="number"
                min={1}
                max={180}
                value={form.estimatedMinutes}
                onChange={(e) =>
                  setForm((f) => ({ ...f, estimatedMinutes: Number(e.target.value) || 5 }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Video / Manual URL (optional)
              </label>
              <Input
                placeholder="https://youtube.com/..."
                value={form.externalUrl}
                onChange={(e) => setForm((f) => ({ ...f, externalUrl: e.target.value }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Module Route (optional)
              </label>
              <Input
                placeholder="/patients"
                value={form.route}
                onChange={(e) => setForm((f) => ({ ...f, route: e.target.value }))}
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">Target Roles</label>
            <div className="flex flex-wrap gap-1.5">
              {TRAINING_ROLE_OPTIONS.filter((r) => r.code !== 'all').map((role) => {
                const active = form.targetRoles.includes(role.code);
                return (
                  <button
                    key={role.code}
                    type="button"
                    onClick={() => toggleRoleInForm(role.code)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                      active
                        ? 'border-[#020B2D] bg-[#020B2D] text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {role.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Language content tabs */}
          <div className="rounded-lg border border-slate-200 p-3 space-y-3">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
              {(['en', 'hi', 'gu'] as TrainingGuideLanguage[]).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setFormTab(lang)}
                  className={`rounded-md px-3 py-1 text-xs font-semibold cursor-pointer ${
                    formTab === lang
                      ? 'bg-[#12D9FF]/20 text-[#020B2D]'
                      : 'text-slate-500 hover:bg-slate-100'
                  }`}
                >
                  {TRAINING_LANGUAGE_LABELS[lang]}
                  {lang === 'en' ? ' *' : ''}
                </button>
              ))}
              <span className="ml-auto text-[11px] text-slate-500">
                Blank HI/GU fields fall back to English.
              </span>
            </div>

            {formTab === 'en' && (
              <div className="space-y-3">
                <Input
                  placeholder="English title (required)"
                  value={form.enTitle}
                  onChange={(e) => setForm((f) => ({ ...f, enTitle: e.target.value }))}
                />
                <Textarea
                  rows={2}
                  placeholder="Short summary for staff"
                  value={form.enSummary}
                  onChange={(e) => setForm((f) => ({ ...f, enSummary: e.target.value }))}
                />
                <Textarea
                  rows={3}
                  placeholder="Checklist steps (one step per line)"
                  value={form.enSteps}
                  onChange={(e) => setForm((f) => ({ ...f, enSteps: e.target.value }))}
                />
              </div>
            )}

            {formTab === 'hi' && (
              <div className="space-y-3">
                <Input
                  placeholder="हिन्दी शीर्षक"
                  value={form.hiTitle}
                  onChange={(e) => setForm((f) => ({ ...f, hiTitle: e.target.value }))}
                />
                <Textarea
                  rows={2}
                  placeholder="संक्षिप्त विवरण"
                  value={form.hiSummary}
                  onChange={(e) => setForm((f) => ({ ...f, hiSummary: e.target.value }))}
                />
                <Textarea
                  rows={3}
                  placeholder="चेकलिस्ट चरण (प्रति पंक्ति एक चरण)"
                  value={form.hiSteps}
                  onChange={(e) => setForm((f) => ({ ...f, hiSteps: e.target.value }))}
                />
              </div>
            )}

            {formTab === 'gu' && (
              <div className="space-y-3">
                <Input
                  placeholder="ગુજરાતી શીર્ષક"
                  value={form.guTitle}
                  onChange={(e) => setForm((f) => ({ ...f, guTitle: e.target.value }))}
                />
                <Textarea
                  rows={2}
                  placeholder="ટૂંકો સારાંશ"
                  value={form.guSummary}
                  onChange={(e) => setForm((f) => ({ ...f, guSummary: e.target.value }))}
                />
                <Textarea
                  rows={3}
                  placeholder="ચેકલિસ્ટ પગલાં (દરેક લાઇનમાં એક પગલું)"
                  value={form.guSteps}
                  onChange={(e) => setForm((f) => ({ ...f, guSteps: e.target.value }))}
                />
              </div>
            )}
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={form.isPublished}
              onChange={(e) => setForm((f) => ({ ...f, isPublished: e.target.checked }))}
              className="rounded border-slate-300"
            />
            Publish immediately to authorized hospital staff
          </label>
        </div>
      </Modal>
    </div>
  );
}
