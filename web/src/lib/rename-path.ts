import { pageFileName } from './page-names.ts';

const HTML_FILE = /\.html?$/i;

/** True when the rename dialog still shows the name the user already sees. */
export function renameValueUnchanged(originalTitle: string, value: string): boolean {
  return value.trim() === originalTitle.trim();
}

/** Bundle-relative destination for a sidebar rename. */
export function renameDestination(options: {
  path: string;
  isFolder: boolean;
  value: string;
  local: boolean;
}): string {
  const slugified = (options.local
    ? pageFileName(options.value)
    : options.value
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')) || `item-${crypto.randomUUID().slice(0, 8)}`;
  const separator = options.path.lastIndexOf('/');
  const parent = separator === -1 ? '' : options.path.slice(0, separator);
  const renamed = options.isFolder
    ? slugified
    : htmlDestinationName(options.path, slugified);
  return parent ? `${parent}/${renamed}` : renamed;
}

function htmlDestinationName(path: string, slugified: string): string {
  const current = path.split('/').pop() ?? path;
  const html = current.match(HTML_FILE);
  if (!html) {
    return slugified.toLowerCase().endsWith('.md') ? slugified : `${slugified}.md`;
  }
  const extension = html[0];
  const stem = slugified.replace(HTML_FILE, '').replace(/\.md$/i, '');
  return `${stem}${extension}`;
}
