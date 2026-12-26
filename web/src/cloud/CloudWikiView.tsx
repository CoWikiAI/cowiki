import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageReader } from '../components/PageReader';
import { PageInfoHeaderToggle } from '../components/PageLineage';
import { splitSystemFrontmatter } from '../lib/page-frontmatter';
import type { CloudClient, CloudContent, CloudSpace, CloudTree } from './client';
import { resolveInitialCloudPage } from './cloud-shell-model';
import { CloudNotice } from './CloudHome';
import { CloudQuickSetup } from './CloudQuickSetup';
import { cloudSpaceRoute } from './routes';
import { pageLineage } from '../lib/page-lineage';
import { SourcePreviewDialog } from '../components/SourcePreviewDialog';
import {
  CommentsHeaderToggle,
  CommentsPanel,
  CommentsProvider,
  commentMarkdownComponents,
} from '../components/PageCommentsLayer';
import { cloudPageCommentStore } from '../lib/page-comment-store';
import { useI18n } from '../lib/I18nContext';

export function CloudWikiView({
  client,
  space,
  tree,
  treeError,
  unpublished,
  documentPath,
  currentUserId,
  currentUserName,
}: {
  client: CloudClient;
  space: CloudSpace;
  tree: CloudTree | null;
  treeError: string;
  unpublished: boolean;
  documentPath?: string;
  currentUserId: string;
  currentUserName: string;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [content, setContent] = useState<CloudContent | null>(null);
  const [contentError, setContentError] = useState<{ path: string; message: string } | null>(null);
  const [sourcePath, setSourcePath] = useState('');
  const [sourceContent, setSourceContent] = useState<CloudContent | null>(null);
  const [sourceError, setSourceError] = useState('');
  const pages = useMemo(() => tree?.entries.filter((entry) => entry.kind === 'page') ?? [], [tree]);
  const currentContent = content?.path === documentPath ? content : null;
  const currentError = contentError?.path === documentPath ? contentError?.message ?? '' : '';
  const articleRef = useRef<HTMLElement>(null);
  const commentStore = useMemo(
    () => cloudPageCommentStore(client, space.id, currentUserId, currentUserName),
    [client, currentUserId, currentUserName, space.id],
  );

  useEffect(() => {
    if (!tree || documentPath || unpublished) return;
    const initial = resolveInitialCloudPage(tree.entries);
    if (initial) navigate(cloudSpaceRoute(space.id, 'wiki', initial), { replace: true });
  }, [documentPath, navigate, space.id, tree, unpublished]);

  useEffect(() => {
    if (!documentPath) return;
    let active = true;
    void client.getContent(space.id, documentPath)
      .then((next) => {
        if (!active) return;
        setContent(next);
        setContentError(null);
      })
      .catch((cause) => {
        if (active) {
          setContentError({
            path: documentPath,
            message: cause instanceof Error ? cause.message : t('Could not load this page.'),
          });
        }
      });
    return () => { active = false; };
  }, [client, documentPath, space.id, t]);

  useEffect(() => {
    if (!sourcePath) return;
    let active = true;
    setSourceContent(null);
    setSourceError('');
    void client.getSourceContent(space.id, sourcePath)
      .then((next) => { if (active) setSourceContent(next); })
      .catch((cause) => {
        if (active) setSourceError(cause instanceof Error ? cause.message : t('Could not load this Source.'));
      });
    return () => { active = false; };
  }, [client, sourcePath, space.id, t]);

  return (
    <div className="relative h-full min-h-0">
        {treeError ? (
          <div className="p-8"><CloudNotice tone="error">{treeError}</CloudNotice></div>
        ) : currentError ? (
          <div className="p-8"><CloudNotice tone="error">{currentError}</CloudNotice></div>
        ) : documentPath && !currentContent ? (
          <div className="p-10 text-sm text-text-tertiary">{t('Loading page…')}</div>
        ) : currentContent ? (() => {
          const lineage = pageLineage(currentContent.content, currentContent.provenance);
          return (
          <CommentsProvider
            store={commentStore}
            pageSlug={currentContent.path}
            source={splitSystemFrontmatter(currentContent.content).body}
            articleRef={articleRef}
          >
            <PageReader
              key={space.id + ':' + currentContent.path + ':' + currentContent.oid}
              toolbar={(
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <CommentsHeaderToggle style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6,
                    border: 'none', borderRadius: 8, padding: '6px 9px', cursor: 'pointer',
                  }} />
                  <PageInfoHeaderToggle
                    sourceCount={lineage.sources.length}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      border: 'none', borderRadius: 8, padding: '6px 9px', cursor: 'pointer',
                    }}
                  />
                </div>
              )}
              body={splitSystemFrontmatter(currentContent.content).body}
              lineage={lineage}
              onOpenFile={(path) => {
                if (path.startsWith('.cowiki/sources/')) {
                  setSourcePath(path);
                } else if (/\.md$/i.test(path)) {
                  navigate(cloudSpaceRoute(space.id, 'wiki', path));
                }
              }}
              loadSource={(path) => (
                path.startsWith('.cowiki/sources/')
                  ? client.getSourceContent(space.id, path)
                  : client.getContent(space.id, path).then((doc) => ({ content: doc.content }))
              )}
              onOpenReview={(id) => navigate(cloudSpaceRoute(space.id, 'reviews', id))}
              articleRef={articleRef}
              markdownComponents={commentMarkdownComponents}
              aside={<CommentsPanel />}
            />
          </CommentsProvider>
          );
        })() : tree && pages.length === 0 ? (
          <CloudQuickSetup space={space} canPublish={space.role === 'owner'} />
        ) : null}
      <SourcePreviewDialog
        open={!!sourcePath}
        path={sourcePath}
        content={sourceContent?.path === sourcePath ? sourceContent.content : null}
        error={sourceError}
        onOpenChange={(open) => { if (!open) setSourcePath(''); }}
      />
    </div>
  );
}
