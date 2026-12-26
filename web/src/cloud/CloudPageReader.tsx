import type { ComponentProps } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ObsidianReaderContext, withObsidianReader } from '../components/ObsidianReader';
import { commentMarkdownComponents } from '../components/PageCommentsLayer';
import { PageReader } from '../components/PageReader';
import { resolveMarkdownLink } from '../lib/markdown-links';
import { lineForAnchor } from '../lib/page-anchors';

const COMPONENTS = withObsidianReader(commentMarkdownComponents);

/** A Cloud page whose Markdown links, including `#headings`, are routes. */
export function CloudPageReader({ path, routeFor, ...props }: ComponentProps<typeof PageReader> & {
  path: string;
  routeFor: (path: string) => string;
}) {
  const navigate = useNavigate();
  const { hash, key } = useLocation();
  const line = lineForAnchor(props.body, resolveMarkdownLink(hash, path)?.fragment);
  return (
    <ObsidianReaderContext.Provider value={{
      onMarkdownLink: (href) => {
        const target = resolveMarkdownLink(href, path);
        if (target) navigate({ pathname: routeFor(target.path), hash: encodeURIComponent(target.fragment) });
      },
    }}>
      <PageReader
        {...props}
        markdownComponents={COMPONENTS}
        targetLine={line === undefined ? undefined : { line: line + 1, seq: key }}
      />
    </ObsidianReaderContext.Provider>
  );
}
