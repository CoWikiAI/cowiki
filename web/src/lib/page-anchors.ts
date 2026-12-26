/** Source lines with frontmatter and fenced code blanked, so line numbers hold. */
function proseLines(body: string): string[] {
  let fence = /^---\r?\n[\s\S]*?\n---/.test(body) ? '---' : '';
  return body.split(/\r?\n/).map((line, index) => {
    const marker = /^\s*(`{3,}|~{3,}|-{3,})/.exec(line)?.[1] ?? '';
    if (fence) {
      if (index > 0 && marker.startsWith(fence)) fence = '';
      return '';
    }
    if (!marker || marker.startsWith('-')) return line;
    fence = marker;
    return '';
  });
}

const exact = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
/** Letters and digits only, so `#hello-world` finds `## **Hello** World`. */
const loose = (text: string) => exact(text).replace(/[\s\p{P}\p{S}]+/gu, '');

/** 0-based source line of a `heading`, `parent#heading` or `^block` link fragment. */
export function lineForAnchor(body: string, fragment: string | null | undefined): number | undefined {
  if (!fragment) return undefined;
  const lines = proseLines(body);
  if (fragment.startsWith('^')) {
    const index = lines.findIndex((line) => ` ${line.trimEnd()}`.endsWith(` ${fragment}`));
    return index < 0 ? undefined : index;
  }
  const headings = lines.map((line, index) => (
    /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line)?.[1]
    ?? (/^ {0,3}(?:=+|-+)\s*$/.test(lines[index + 1] ?? '') ? line : '')
  ));
  for (const wanted of [fragment, fragment.split('#').at(-1)!]) {
    for (const key of [exact, loose]) {
      const index = key(wanted) ? headings.findIndex((heading) => key(heading) === key(wanted)) : -1;
      if (index >= 0) return index;
    }
  }
  return undefined;
}
