// Curated editorial dark-mode palette (harmonious luminance & saturation)
const PALETTE = [
  '#6366f1', // electric indigo
  '#06b6d4', // cyan glow
  '#10b981', // emerald mint
  '#f59e0b', // warm amber
  '#f43f5e', // coral rose
  '#8b5cf6', // iris violet
  '#3b82f6', // cobalt blue
  '#ec4899', // magenta pink
  '#14b8a6', // teal
  '#f97316', // tangerine
  '#84cc16', // lime
  '#a855f7', // orchid
  '#0ea5e9', // cerulean
  '#eab308', // gold
  '#ef4444', // crimson
];

export function getAuthorColor(index: number): string {
  return PALETTE[index % PALETTE.length];
}

export function getInitials(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return '?';
  if (/[\u4e00-\u9fa5]/.test(cleaned)) {
    return cleaned.slice(0, 2);
  }
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

export function hexToRgba(hex: string, alpha: number): string {
  const normalized = hex.replace('#', '');
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function lightenHex(hex: string, amount = 0.25): string {
  const normalized = hex.replace('#', '');
  const r = Math.min(255, Math.round(parseInt(normalized.slice(0, 2), 16) + 255 * amount));
  const g = Math.min(255, Math.round(parseInt(normalized.slice(2, 4), 16) + 255 * amount));
  const b = Math.min(255, Math.round(parseInt(normalized.slice(4, 6), 16) + 255 * amount));
  return `rgb(${r}, ${g}, ${b})`;
}
