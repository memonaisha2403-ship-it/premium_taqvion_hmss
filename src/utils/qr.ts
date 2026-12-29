import QRCode from 'qrcode';

export async function generateQrDataUrl(text: string, width = 140): Promise<string> {
  return QRCode.toDataURL(text, {
    width,
    margin: 1,
    color: {
      dark: '#020B2D',
      light: '#FFFFFF',
    },
  });
}

export function buildVerificationUrl(token: string): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/verify/rx/${token}`;
  }
  return `https://taqvion.hms/verify/rx/${token}`;
}

export function buildLabVerificationUrl(token: string): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/verify/lab/${token}`;
  }
  return `https://taqvion.hms/verify/lab/${token}`;
}

export function computeSignatureDigest(parts: string[]): string {
  const input = parts.join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0').toUpperCase();
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0').toUpperCase();
  return `TQ-${hex1}-${hex2}`;
}
