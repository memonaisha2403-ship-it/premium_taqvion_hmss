import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  Globe,
  Pencil,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { api, reorderDigitalPresenceSections } from '../../api';
import { useAuthStore } from '../../store/useAuthStore';
import { useToastStore } from '../../store/useToastStore';
import type { DigitalPresenceSection } from '../../types/digitalPresence';
import { Button, Input, StatusChip, Textarea } from '../ui';

interface HospitalDigitalPresenceBuilderProps {
  hospitalId: string;
  hospitalName: string;
  canEdit: boolean;
}

export function HospitalDigitalPresenceBuilder({
  hospitalId,
  hospitalName,
  canEdit,
}: HospitalDigitalPresenceBuilderProps) {
  const { session } = useAuthStore();
  const pushToast = useToastStore((s) => s.push);

  const [siteTitle, setSiteTitle] = useState(hospitalName);
  const [tagline, setTagline] = useState('');
  const [opdTimings, setOpdTimings] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [whatsappPhone, setWhatsappPhone] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [bookingEnabled, setBookingEnabled] = useState(true);
  const [portalBannerText, setPortalBannerText] = useState('');
  const [published, setPublished] = useState(false);
  const [sections, setSections] = useState<DigitalPresenceSection[]>([]);
  const [previewMode, setPreviewMode] = useState(false);

  useEffect(() => {
    if (!session || !hospitalId) return;
    try {
      const cfg = api.digitalPresence.getForHospital(session, hospitalId);
      setSiteTitle(cfg.siteTitle);
      setTagline(cfg.tagline);
      setOpdTimings(cfg.opdTimings);
      setEmergencyPhone(cfg.emergencyPhone);
      setWhatsappPhone(cfg.whatsappPhone);
      setWebsiteUrl(cfg.websiteUrl);
      setBookingEnabled(cfg.bookingEnabled);
      setPortalBannerText(cfg.portalBannerText);
      setPublished(cfg.published);
      setSections(cfg.sections);
    } catch {
      // handled gracefully by empty default
    }
  }, [session, hospitalId]);

  if (!session) return null;

  const handleSave = (nextPublished = published) => {
    try {
      const saved = api.digitalPresence.saveForHospital(session, hospitalId, {
        siteTitle,
        tagline,
        opdTimings,
        emergencyPhone,
        whatsappPhone,
        websiteUrl,
        bookingEnabled,
        portalBannerText,
        published: nextPublished,
        sections,
      });
      setPublished(saved.published);
      setSections(saved.sections);
      pushToast({
        variant: 'success',
        title: saved.published ? 'Digital Presence published' : 'Draft saved',
        message: `Saved tenant-isolated settings for ${hospitalName}.`,
      });
    } catch (err) {
      pushToast({
        variant: 'error',
        title: 'Save failed',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  const enabledSections = [...sections]
    .sort((a, b) => a.order - b.order)
    .filter((s) => s.enabled);

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-[#020B2D]" />
              <h2 className="text-sm font-bold text-[#020B2D]">
                Hospital Website Builder &amp; Digital Presence
              </h2>
              <StatusChip
                tone={published ? 'green' : 'amber'}
                label={published ? 'Published' : 'Draft'}
              />
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Tenant-isolated public presence configuration for <strong>{hospitalName}</strong>.
              Toggle sections, edit headings, reorder blocks, and preview before publishing.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              leftIcon={previewMode ? <Pencil className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              onClick={() => setPreviewMode((p) => !p)}
            >
              {previewMode ? 'Back to Editor' : 'Live Preview'}
            </Button>
            {canEdit && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Save className="h-3.5 w-3.5" />}
                  onClick={() => handleSave(false)}
                >
                  Save Draft
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => handleSave(true)}
                >
                  Publish
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-[11px] text-slate-600 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-[#0F1D4A] shrink-0" />
          Saved per hospital tenant inside TAQVION HMS. This does not modify the external
          taqvionhms.site marketing website.
        </div>

        {previewMode ? (
          /* Clean hospital-branded live preview */
          <div className="rounded-2xl border border-slate-200 overflow-hidden bg-white">
            <div className="bg-[#020B2D] text-white px-6 py-8 space-y-2">
              <div className="text-[10px] font-bold uppercase tracking-widest text-[#12D9FF]">
                {published ? 'Live Hospital Page Preview' : 'Draft Preview (Unpublished)'}
              </div>
              <h3 className="text-2xl font-bold">{siteTitle || hospitalName}</h3>
              <p className="text-xs text-slate-300 max-w-2xl">{tagline}</p>
              <div className="flex flex-wrap gap-3 pt-2 text-[11px] text-[#12D9FF]">
                {opdTimings && <span>{opdTimings}</span>}
                {emergencyPhone && <span>Emergency: {emergencyPhone}</span>}
              </div>
            </div>

            <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              {enabledSections.length === 0 ? (
                <div className="text-xs text-slate-500 col-span-2">
                  All sections are currently disabled. Enable at least one section in the editor.
                </div>
              ) : (
                enabledSections.map((sec) => (
                  <div
                    key={sec.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-1"
                  >
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      {sec.label}
                    </div>
                    <div className="text-sm font-bold text-[#020B2D]">{sec.heading}</div>
                    <p className="text-xs text-slate-600">{sec.description}</p>
                  </div>
                ))
              )}
            </div>

            {portalBannerText && (
              <div className="border-t border-slate-200 bg-cyan-50/70 px-6 py-3 text-xs text-[#020B2D] flex flex-wrap items-center justify-between gap-2">
                <span>{portalBannerText}</span>
                {bookingEnabled && (
                  <span className="font-bold text-[#0F1D4A]">Online Booking Enabled</span>
                )}
              </div>
            )}
          </div>
        ) : (
          /* Editor */
          <div className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Public Hospital Title"
                disabled={!canEdit}
                value={siteTitle}
                onChange={(e) => setSiteTitle(e.target.value)}
              />
              <Input
                label="OPD Timings"
                disabled={!canEdit}
                value={opdTimings}
                onChange={(e) => setOpdTimings(e.target.value)}
              />
              <Input
                label="Emergency Hotline"
                disabled={!canEdit}
                value={emergencyPhone}
                onChange={(e) => setEmergencyPhone(e.target.value)}
              />
              <Input
                label="WhatsApp Contact Number"
                disabled={!canEdit}
                value={whatsappPhone}
                onChange={(e) => setWhatsappPhone(e.target.value)}
              />
              <Input
                label="Hospital Website URL"
                disabled={!canEdit}
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                placeholder="https://yourhospital.example"
              />
              <div className="flex items-end pb-1.5">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#020B2D] cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={bookingEnabled}
                    onChange={(e) => setBookingEnabled(e.target.checked)}
                  />
                  Show Online Appointment Booking CTA
                </label>
              </div>
            </div>

            <Textarea
              label="Hospital Tagline / Short Description"
              disabled={!canEdit}
              rows={2}
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
            />
            <Input
              label="Patient Portal Banner Text"
              disabled={!canEdit}
              value={portalBannerText}
              onChange={(e) => setPortalBannerText(e.target.value)}
            />

            {/* Reorderable sections */}
            <div className="space-y-2.5">
              <div className="text-xs font-bold text-[#020B2D]">
                Page Sections (Enable / Edit / Reorder)
              </div>
              {sections.map((sec, idx) => (
                <div
                  key={sec.id}
                  className={`rounded-xl border p-3.5 space-y-2.5 ${
                    sec.enabled ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-75'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-bold text-[#020B2D] cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canEdit}
                        checked={sec.enabled}
                        onChange={(e) =>
                          setSections((prev) =>
                            prev.map((item) =>
                              item.id === sec.id ? { ...item, enabled: e.target.checked } : item
                            )
                          )
                        }
                      />
                      <span>
                        {idx + 1}. {sec.label}
                      </span>
                    </label>
                    {canEdit && (
                      <div className="flex items-center gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={idx === 0}
                          leftIcon={<ArrowUp className="h-3 w-3" />}
                          onClick={() =>
                            setSections((prev) => reorderDigitalPresenceSections(prev, idx, idx - 1))
                          }
                        >
                          Up
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={idx === sections.length - 1}
                          leftIcon={<ArrowDown className="h-3 w-3" />}
                          onClick={() =>
                            setSections((prev) => reorderDigitalPresenceSections(prev, idx, idx + 1))
                          }
                        >
                          Down
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    <Input
                      label="Section Heading"
                      disabled={!canEdit}
                      value={sec.heading}
                      onChange={(e) =>
                        setSections((prev) =>
                          prev.map((item) =>
                            item.id === sec.id ? { ...item, heading: e.target.value } : item
                          )
                        )
                      }
                    />
                    <Input
                      label="Section Description"
                      disabled={!canEdit}
                      value={sec.description}
                      onChange={(e) =>
                        setSections((prev) =>
                          prev.map((item) =>
                            item.id === sec.id ? { ...item, description: e.target.value } : item
                          )
                        )
                      }
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
