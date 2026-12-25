import { MessageSquare } from 'lucide-react';
import {
  INVALID_WHATSAPP_NUMBER_MESSAGE,
  buildWhatsAppShareUrl,
  normalizeWhatsAppDigits,
} from '../../utils/whatsappLink';
import { useToastStore } from '../../store/useToastStore';

interface WhatsAppShareButtonProps {
  phone?: string | null;
  countryCode?: string;
  message: string;
  label?: string;
  variant?: 'primary' | 'outline' | 'icon';
  size?: 'sm' | 'md';
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
  onShareOpened?: () => void;
}

/**
 * Reusable zero-API Click-to-WhatsApp link button.
 * Uses a real <a href="https://wa.me/..."> anchor (works in iframes, desktop Web/Desktop, and mobile apps).
 */
export function WhatsAppShareButton({
  phone,
  countryCode = '91',
  message,
  label = 'Send Appointment on WhatsApp',
  variant = 'primary',
  size = 'sm',
  disabled = false,
  disabledReason,
  className = '',
  onShareOpened,
}: WhatsAppShareButtonProps) {
  const pushToast = useToastStore((s) => s.push);
  const digits = normalizeWhatsAppDigits(phone, countryCode);
  const isBlocked = disabled || !digits;
  const href = digits ? buildWhatsAppShareUrl(digits, message, countryCode) : '#';

  const baseClasses =
    variant === 'primary'
      ? `inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#25D366] hover:bg-[#1fb858] text-white font-bold transition-colors ${
          size === 'md' ? 'px-4 py-2.5 text-xs' : 'px-3.5 py-2 text-xs'
        }`
      : variant === 'icon'
        ? 'inline-flex items-center justify-center rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 p-1.5 transition-colors'
        : `inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-600 bg-white hover:bg-emerald-50 text-emerald-800 font-semibold transition-colors ${
            size === 'md' ? 'px-4 py-2.5 text-xs' : 'px-3 py-1.5 text-xs'
          }`;

  if (isBlocked) {
    return (
      <button
        type="button"
        onClick={() =>
          pushToast({
            variant: 'error',
            title: disabled ? 'Consultation link not ready' : 'Invalid WhatsApp number',
            message: disabled
              ? disabledReason || 'Please retry room creation before sharing the consultation link.'
              : INVALID_WHATSAPP_NUMBER_MESSAGE,
          })
        }
        title={disabled ? disabledReason || 'Consultation link not ready' : INVALID_WHATSAPP_NUMBER_MESSAGE}
        className={`${baseClasses} opacity-55 cursor-not-allowed ${className}`}
      >
        <MessageSquare className={variant === 'icon' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
        {variant !== 'icon' && <span>{label}</span>}
      </button>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      onClick={() => onShareOpened?.()}
      className={`${baseClasses} cursor-pointer ${className}`}
    >
      <MessageSquare className={variant === 'icon' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      {variant !== 'icon' && <span>{label}</span>}
    </a>
  );
}
