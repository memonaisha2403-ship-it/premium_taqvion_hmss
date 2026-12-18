import { useMemo, useState } from 'react';
import { Save } from 'lucide-react';
import { api } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { SpecialtyTemplate } from '../../types/emr';
import { Button, Input, StatusChip, Textarea } from '../../components/ui';

export function EmrTemplatesPage() {
  const { session, can } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);
  const [tick, setTick] = useState(0);
  const [selectedId, setSelectedId] = useState<string>('');

  const templates = useMemo(() => {
    void tick;
    if (!session) return [];
    return api.emr.getTemplates(session);
  }, [session, tick]);

  const active = templates.find((t) => t.id === selectedId) ?? templates[0];

  if (!session || !active) return null;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-[#020B2D]">EMR Specialty Templates (Admin Configurable)</h1>
        <p className="text-xs text-slate-600">
          Configure chief complaint prompts, history checklists, specialty exam fields, and default plans across all 9 clinical specialties.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {templates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => setSelectedId(tpl.id)}
              className={`w-full px-4 py-3 text-left flex items-center justify-between cursor-pointer ${
                tpl.id === active.id ? 'bg-[#020B2D] text-white' : 'hover:bg-slate-50 text-[#020B2D]'
              }`}
            >
              <div>
                <div className="text-xs font-bold">{tpl.specialtyName}</div>
                <div className={`text-[11px] ${tpl.id === active.id ? 'text-slate-300' : 'text-slate-500'}`}>
                  {tpl.examFields.length} exam fields · v{tpl.version}
                </div>
              </div>
              <StatusChip tone={tpl.isActive ? 'green' : 'neutral'} label={tpl.isActive ? 'Active' : 'Hidden'} />
            </button>
          ))}
        </div>

        <div className="lg:col-span-8">
          <TemplateEditorForm
            key={active.id + active.version}
            template={active}
            canEdit={can('emr_templates.update')}
            onSave={(patch) => {
              api.emr.updateTemplate(session, active.id, patch);
              pushToast({ variant: 'success', title: `Updated ${active.specialtyName} template` });
              setTick((t) => t + 1);
            }}
          />
        </div>
      </div>
    </div>
  );
}

function TemplateEditorForm({
  template,
  canEdit,
  onSave,
}: {
  template: SpecialtyTemplate;
  canEdit: boolean;
  onSave: (patch: Partial<SpecialtyTemplate>) => void;
}) {
  const [prompt, setPrompt] = useState(template.chiefComplaintPrompt);
  const [historyText, setHistoryText] = useState(template.historyChecklist.join('\n'));
  const [planText, setPlanText] = useState(template.defaultPlanChecklist.join('\n'));
  const [examFields, setExamFields] = useState(template.examFields);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-[#020B2D]">{template.specialtyName} Template</h2>
        <span className="font-mono text-xs text-slate-500">v{template.version}</span>
      </div>

      <Input
        label="Chief Complaint Prompt"
        disabled={!canEdit}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Textarea
          label="History Checklist (one per line)"
          rows={4}
          disabled={!canEdit}
          value={historyText}
          onChange={(e) => setHistoryText(e.target.value)}
        />
        <Textarea
          label="Default Plan Suggestions (one per line)"
          rows={4}
          disabled={!canEdit}
          value={planText}
          onChange={(e) => setPlanText(e.target.value)}
        />
      </div>

      <div className="space-y-2">
        <div className="text-xs font-bold text-[#020B2D]">Specialty Examination Fields</div>
        {examFields.map((fld, idx) => (
          <div key={fld.key} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Input
              label={`Field ${idx + 1} Label`}
              disabled={!canEdit}
              value={fld.label}
              onChange={(e) =>
                setExamFields((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))
              }
            />
            <Input
              label="Placeholder"
              disabled={!canEdit}
              value={fld.placeholder ?? ''}
              onChange={(e) =>
                setExamFields((prev) => prev.map((x, i) => (i === idx ? { ...x, placeholder: e.target.value } : x)))
              }
            />
          </div>
        ))}
      </div>

      {canEdit && (
        <Button
          variant="primary"
          leftIcon={<Save className="h-4 w-4" />}
          onClick={() =>
            onSave({
              chiefComplaintPrompt: prompt.trim(),
              historyChecklist: historyText.split('\n').map((s) => s.trim()).filter(Boolean),
              defaultPlanChecklist: planText.split('\n').map((s) => s.trim()).filter(Boolean),
              examFields,
            })
          }
        >
          Save Specialty Template
        </Button>
      )}
    </div>
  );
}
