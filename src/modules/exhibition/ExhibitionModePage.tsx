import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronRight,
  Globe,
  Mail,
  Maximize2,
  MessageCircle,
  Minimize2,
  Network,
  Pause,
  Phone,
  Play,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import {
  EXHIBITION_CONTACT_INFO,
  EXHIBITION_HIGHLIGHTS,
} from '../../data/trainingAcademyData';
import { InteractiveHospitalJourney } from '../../components/ecosystem/InteractiveHospitalJourney';
import { DigitalHospitalTwin } from '../../components/ecosystem/DigitalHospitalTwin';
import { generateQrDataUrl } from '../../utils/qr';

type ExhibitionSlideId = 'highlights' | 'journey' | 'twin' | 'contact';

const SLIDES: { id: ExhibitionSlideId; label: string }[] = [
  { id: 'highlights', label: 'Overview & Highlights' },
  { id: 'journey', label: '10-Step Journey' },
  { id: 'twin', label: '14-Dept Digital Twin' },
  { id: 'contact', label: 'Connect & Demo' },
];

/**
 * Fullscreen-ready Exhibition Mode kiosk for healthcare expos and hospital demos.
 * Uses synthetic demo data only (zero PHI) and displays official TAQVION contact channels.
 */
export function ExhibitionModePage() {
  const navigate = useNavigate();
  const session = useAuthStore((s) => s.session);

  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [autoRotate, setAutoRotate] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [websiteQrUrl, setWebsiteQrUrl] = useState<string>('');

  const currentSlide = SLIDES[activeSlideIndex];

  useEffect(() => {
    let active = true;
    generateQrDataUrl(EXHIBITION_CONTACT_INFO.websiteUrl, 196)
      .then((url) => {
        if (active) setWebsiteQrUrl(url);
      })
      .catch(() => {
        if (active) setWebsiteQrUrl('');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!autoRotate) return;
    const timer = window.setInterval(() => {
      setActiveSlideIndex((idx) => (idx + 1) % SLIDES.length);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [autoRotate]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen?.();
      } else {
        await document.exitFullscreen?.();
      }
    } catch {
      // Browser/iframe may restrict fullscreen API; keep responsive full-viewport mode working cleanly.
    }
  };

  const goPrev = () => setActiveSlideIndex((idx) => (idx - 1 + SLIDES.length) % SLIDES.length);
  const goNext = () => setActiveSlideIndex((idx) => (idx + 1) % SLIDES.length);

  return (
    <div className="flex min-h-screen flex-col bg-[#020B2D] text-white">
      {/* Kiosk Top Bar */}
      <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#020B2D]/95 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex items-center gap-3">
          <svg className="h-8 w-8 shrink-0" viewBox="0 0 64 64" fill="none" aria-hidden="true">
            <rect width="64" height="64" rx="14" fill="#0F1D4A" />
            <path d="M27 15H37V27H49V37H37V49H27V37H15V27H27V15Z" fill="#12D9FF" />
          </svg>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold tracking-tight text-white sm:text-base">
                {EXHIBITION_CONTACT_INFO.brandName}
              </span>
              <span className="rounded border border-[#12D9FF]/40 bg-[#12D9FF]/15 px-2 py-0.5 text-[11px] font-semibold text-[#12D9FF]">
                Exhibition Mode · Synthetic Demo
              </span>
            </div>
            <div className="text-[11px] text-slate-400">
              Connected Hospital Ecosystem Showcase
            </div>
          </div>
        </div>

        {/* Slide navigation pills */}
        <nav className="flex flex-wrap items-center gap-1.5" aria-label="Exhibition slides">
          {SLIDES.map((slide, idx) => (
            <button
              key={slide.id}
              type="button"
              onClick={() => setActiveSlideIndex(idx)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                idx === activeSlideIndex
                  ? 'border-[#12D9FF] bg-[#12D9FF]/20 text-[#12D9FF]'
                  : 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'
              }`}
            >
              {slide.label}
            </button>
          ))}
        </nav>

        {/* Playback, Fullscreen, Exit */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoRotate((v) => !v)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 text-xs font-semibold text-white hover:bg-white/10 cursor-pointer"
          >
            {autoRotate ? <Pause className="h-3.5 w-3.5 text-[#12D9FF]" /> : <Play className="h-3.5 w-3.5 text-[#12D9FF]" />}
            <span className="hidden sm:inline">{autoRotate ? 'Pause Tour' : 'Auto Tour'}</span>
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 text-xs font-semibold text-white hover:bg-white/10 cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => navigate(session ? '/training' : '/login')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
            <span>Exit</span>
          </button>
        </div>
      </header>

      {/* Main Slide Canvas */}
      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col justify-center px-4 py-6 sm:px-6 sm:py-8">
        {currentSlide.id === 'highlights' && (
          <div className="space-y-8">
            <div className="max-w-3xl space-y-4">
              <div className="inline-flex items-center gap-2 rounded-lg border border-[#12D9FF]/35 bg-[#12D9FF]/10 px-3 py-1 text-xs font-semibold text-[#12D9FF]">
                <Sparkles className="h-3.5 w-3.5" />
                One Patient · One Smart ID · One Connected Hospital
              </div>
              <h1 className="text-3xl font-extrabold tracking-tight text-white sm:text-5xl">
                Experience Modern Healthcare Operations with{' '}
                <span className="text-[#12D9FF]">TAQVION HMS</span>
              </h1>
              <p className="text-sm leading-relaxed text-slate-300 sm:text-base">
                End-to-end digital hospital management spanning OPD queues, opaque Smart Patient IDs,
                EMR &amp; Google Meet telemedicine, Lab/Radiology, Pharmacy, Hospital UPI QR Billing,
                Smart Discharge, and EN/HI/GU Patient After-Care.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {EXHIBITION_HIGHLIGHTS.map((card) => (
                <div
                  key={card.id}
                  className="rounded-xl border border-white/15 bg-white/5 p-5 backdrop-blur-sm"
                >
                  <div className="text-2xl font-extrabold text-[#12D9FF] sm:text-3xl">
                    {card.metric}
                  </div>
                  <div className="mt-2 text-sm font-bold text-white">{card.title}</div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                    {card.subtitle}
                  </p>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setActiveSlideIndex(1)}
                className="inline-flex items-center gap-2 rounded-lg bg-[#12D9FF] px-5 py-2.5 text-sm font-bold text-[#020B2D] hover:bg-[#12D9FF]/90 cursor-pointer"
              >
                Explore 10-Step Hospital Journey
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setActiveSlideIndex(2)}
                className="inline-flex items-center gap-2 rounded-lg border border-white/25 bg-white/10 px-5 py-2.5 text-sm font-semibold text-white hover:bg-white/20 cursor-pointer"
              >
                <Network className="h-4 w-4 text-[#12D9FF]" />
                Open 14-Department Digital Twin
              </button>
            </div>
          </div>
        )}

        {currentSlide.id === 'journey' && (
          <div className="rounded-2xl bg-white p-4 text-slate-900 shadow-2xl sm:p-6">
            <InteractiveHospitalJourney
              onNavigate={session ? (route) => navigate(route) : undefined}
            />
          </div>
        )}

        {currentSlide.id === 'twin' && (
          <div className="rounded-2xl bg-white p-4 text-slate-900 shadow-2xl sm:p-6">
            <DigitalHospitalTwin
              onNavigate={session ? (route) => navigate(route) : undefined}
            />
          </div>
        )}

        {currentSlide.id === 'contact' && (
          <div className="grid grid-cols-1 items-center gap-8 rounded-2xl border border-white/15 bg-white/5 p-6 sm:p-10 lg:grid-cols-12">
            <div className="space-y-5 lg:col-span-8">
              <div className="inline-flex items-center gap-2 rounded-lg border border-[#12D9FF]/40 bg-[#12D9FF]/10 px-3 py-1 text-xs font-semibold text-[#12D9FF]">
                <ShieldCheck className="h-3.5 w-3.5" />
                Book a Live Hospital Walkthrough
              </div>
              <h2 className="text-3xl font-extrabold text-white sm:text-4xl">
                Connect with <span className="text-[#12D9FF]">TAQVION HMS</span>
              </h2>
              <p className="max-w-xl text-sm text-slate-300">
                Speak with our product specialists for multi-branch hospital setup, staff onboarding
                in English, Hindi &amp; Gujarati, and live workflow demos.
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <a
                  href={EXHIBITION_CONTACT_INFO.websiteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-3 rounded-xl border border-white/15 bg-[#0F1D4A] p-4 hover:border-[#12D9FF]"
                >
                  <Globe className="h-5 w-5 shrink-0 text-[#12D9FF]" />
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Website
                    </div>
                    <div className="text-sm font-bold text-white">
                      {EXHIBITION_CONTACT_INFO.website}
                    </div>
                  </div>
                </a>

                <a
                  href={EXHIBITION_CONTACT_INFO.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-3 rounded-xl border border-white/15 bg-[#0F1D4A] p-4 hover:border-[#12D9FF]"
                >
                  <MessageCircle className="h-5 w-5 shrink-0 text-[#12D9FF]" />
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      WhatsApp
                    </div>
                    <div className="text-sm font-bold text-white">
                      {EXHIBITION_CONTACT_INFO.whatsapp}
                    </div>
                  </div>
                </a>

                <a
                  href={EXHIBITION_CONTACT_INFO.callHref}
                  className="flex items-center gap-3 rounded-xl border border-white/15 bg-[#0F1D4A] p-4 hover:border-[#12D9FF]"
                >
                  <Phone className="h-5 w-5 shrink-0 text-[#12D9FF]" />
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Call
                    </div>
                    <div className="text-sm font-bold text-white">
                      {EXHIBITION_CONTACT_INFO.call}
                    </div>
                  </div>
                </a>

                <a
                  href={EXHIBITION_CONTACT_INFO.emailHref}
                  className="flex items-center gap-3 rounded-xl border border-white/15 bg-[#0F1D4A] p-4 hover:border-[#12D9FF]"
                >
                  <Mail className="h-5 w-5 shrink-0 text-[#12D9FF]" />
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Email
                    </div>
                    <div className="text-sm font-bold text-white">
                      {EXHIBITION_CONTACT_INFO.email}
                    </div>
                  </div>
                </a>
              </div>
            </div>

            <div className="flex flex-col items-center justify-center rounded-2xl bg-white p-6 text-center text-[#020B2D] lg:col-span-4">
              {websiteQrUrl ? (
                <img
                  src={websiteQrUrl}
                  alt="Scan to visit taqvionhms.site"
                  className="h-44 w-44 rounded-lg border border-slate-200"
                />
              ) : (
                <div className="flex h-44 w-44 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-500">
                  Loading QR...
                </div>
              )}
              <div className="mt-3 text-sm font-bold text-[#020B2D]">
                Scan to Visit Website
              </div>
              <div className="text-xs font-medium text-slate-600">
                {EXHIBITION_CONTACT_INFO.website}
              </div>
            </div>
          </div>
        )}

        {/* Prev / Next slide controls */}
        <div className="mt-6 flex items-center justify-between">
          <button
            type="button"
            onClick={goPrev}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/15 cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" />
            Previous Slide
          </button>

          <div className="text-xs text-slate-400">
            Slide {activeSlideIndex + 1} of {SLIDES.length}
          </div>

          <button
            type="button"
            onClick={goNext}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/15 cursor-pointer"
          >
            Next Slide
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </main>

      {/* Persistent Official Contact Strip */}
      <footer className="border-t border-white/10 bg-[#01071E] px-4 py-3 text-xs text-slate-300 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
            <a
              href={EXHIBITION_CONTACT_INFO.websiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-[#12D9FF]"
            >
              <Globe className="h-3.5 w-3.5 text-[#12D9FF]" />
              <span>{EXHIBITION_CONTACT_INFO.website}</span>
            </a>
            <a
              href={EXHIBITION_CONTACT_INFO.whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-[#12D9FF]"
            >
              <MessageCircle className="h-3.5 w-3.5 text-[#12D9FF]" />
              <span>WhatsApp: {EXHIBITION_CONTACT_INFO.whatsapp}</span>
            </a>
            <a
              href={EXHIBITION_CONTACT_INFO.callHref}
              className="inline-flex items-center gap-1.5 hover:text-[#12D9FF]"
            >
              <Phone className="h-3.5 w-3.5 text-[#12D9FF]" />
              <span>Call: {EXHIBITION_CONTACT_INFO.call}</span>
            </a>
            <a
              href={EXHIBITION_CONTACT_INFO.emailHref}
              className="inline-flex items-center gap-1.5 hover:text-[#12D9FF]"
            >
              <Mail className="h-3.5 w-3.5 text-[#12D9FF]" />
              <span>{EXHIBITION_CONTACT_INFO.email}</span>
            </a>
          </div>
          <span className="text-[11px] text-slate-500">
            All showcase metrics use synthetic demo data.
          </span>
        </div>
      </footer>
    </div>
  );
}
