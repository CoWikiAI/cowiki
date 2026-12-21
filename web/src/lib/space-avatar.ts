export const SPACE_EMOJI_PRESETS = [
  '📚', '📖', '📝', '🧠', '💡', '🔬',
  '🧪', '💻', '🛠️', '🚀', '🎯', '🧭',
  '🗂️', '📁', '🌱', '✨', '🏗️', '🎨',
  '📊', '🔒', '🌐', '⚡', '🔖', '🧩',
] as const;

const PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u;

export function firstGrapheme(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const first = segmenter.segment(trimmed)[Symbol.iterator]().next().value;
    if (first?.segment) return first.segment;
  }
  return Array.from(trimmed)[0] ?? '';
}

export function normalizeSpaceIcon(icon?: string | null): string | null {
  if (!icon) return null;
  const glyph = firstGrapheme(icon);
  return glyph || null;
}

export interface SpaceAvatarGlyph {
  text: string;
  isEmoji: boolean;
}

export function spaceAvatarGlyph(name: string, icon?: string | null): SpaceAvatarGlyph {
  const explicit = normalizeSpaceIcon(icon);
  if (explicit) {
    return { text: explicit, isEmoji: true };
  }
  const first = firstGrapheme(name);
  if (!first) {
    return { text: 'S', isEmoji: false };
  }
  if (PICTOGRAPHIC_RE.test(first)) {
    return { text: first, isEmoji: true };
  }
  return { text: first.toUpperCase(), isEmoji: false };
}
