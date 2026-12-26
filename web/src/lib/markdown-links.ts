import { conceptPath } from './okf-pages.ts';
import { directoryOf, joinRelative } from './wikilinks.ts';

/** Relative file links and `#headings`, not web URLs or CoWiki internals. */
export function isInternalPageHref(href: string | undefined): href is string {
  return !!href && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#cowiki-)/i.test(href);
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Resolve a Markdown href against the page that contains it. */
export function resolveMarkdownLink(href: string, fromPath: string): { path: string; fragment: string } | null {
  if (!isInternalPageHref(href)) return null;
  // Split before decoding: `C%23.md` names a file, not a heading.
  const hash = href.indexOf('#');
  const file = decode(hash < 0 ? href : href.slice(0, hash));
  return {
    path: file ? conceptPath(joinRelative(file.startsWith('/') ? '' : directoryOf(fromPath), file)) : fromPath,
    fragment: hash < 0 ? '' : decode(href.slice(hash + 1)),
  };
}
