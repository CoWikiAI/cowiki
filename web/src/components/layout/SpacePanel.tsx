import { useEffect, useState, useMemo, useRef } from 'react';
import {
  ChevronRight, FileText, Folder, Copy, Files,
  MoreHorizontal, Plus, FolderPlus, Settings, House, GitPullRequest, Users, History,
  FileCode, Pencil, Trash2, Search,
  PanelLeft, CalendarDays,
} from 'lucide-react';
import type { Workspace, PageMeta, SourceItem } from '../../api';
import { SearchModal } from '../SearchModal';
import { useDragAutoScroll } from '@/hooks/use-drag-auto-scroll';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { APP_HEADER_HEIGHT, C, colorForSpaceId, shadows } from '@/lib/design';
import { modifierKey } from '@/lib/platform';
import { conceptIdFromPath, visiblePageTree } from '@/lib/okf-pages';
import { canMovePath, dropFolderForRow, TREE_DRAG_TYPE } from '@/lib/sidebar-tree';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/I18nContext';
import type { PluginAction, PluginView } from '@/plugins/host';
import { spaceAvatarGlyph } from '@/lib/space-avatar';

const FOLDER_HOVER_DELAY_MS = 500;

/** 'home' is the Space's start page; 'wiki' means a page or Source is open. */
export type NavTab = 'home' | 'wiki' | PluginView['tab'] | 'reviews' | 'members' | 'history' | 'links' | `plugin:${string}`;

interface SpacePanelProps {
  workspace: Workspace | null;
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  pages: PageMeta[];
  sources: SourceItem[];
  activePage: string | null;
  activeSource: string | null;
  reviewCount: number;
  isPersonal: boolean;
  showReviews?: boolean;
  isOwner: boolean;
  onSelectPage: (slug: string, path?: string) => void;
  onSelectSource: (filename: string) => void;
  onNewPage: () => void;
  onNewFolder: () => void;
  onAddPageInFolder: (folderPath: string) => void;
  onAddFolderInFolder: (parentPath: string) => void;
  /** path is the stable bundle-relative path. */
  onRenamePath: (path: string, isFolder: boolean, title: string) => void;
  onDeletePath: (path: string, isFolder: boolean, title: string) => void;
  onDuplicatePath?: (path: string, isFolder: boolean, title: string) => void;
  onCopyPath?: (path: string) => void;
  /** Move a page or folder into `targetFolder` (`''` is the Space root). */
  onMovePath?: (from: string, targetFolder: string) => void;
  onShowIngest: () => void;
  /** Open Settings on this Space's group (the gear at the foot of the sidebar). */
  onSettings?: () => void;
  onRenameSpace?: () => void;
  onRemoveSpace?: () => void;
  removeSpaceLabel?: string;
  onCollapse: () => void;
  /** Cloud main uses the same panel and tree without local mutation controls. */
  readOnly?: boolean;
  showHistory?: boolean;
  pluginViews?: PluginView[];
  pluginActions?: PluginAction[];
  onPluginAction?: (id: string) => void;
}

export function SpacePanel({
  workspace,
  activeTab,
  onTabChange,
  pages,
  sources,
  activePage,
  activeSource,
  reviewCount,
  isPersonal,
  showReviews = !isPersonal,
  onSelectPage,
  onSelectSource,
  onNewPage,
  onNewFolder,
  onAddPageInFolder,
  onAddFolderInFolder,
  onRenamePath,
  onDeletePath,
  onDuplicatePath,
  onCopyPath,
  onMovePath,
  onShowIngest,
  onSettings,
  pluginViews = [],
  pluginActions = [],
  onPluginAction,
  onRenameSpace,
  onRemoveSpace,
  removeSpaceLabel = 'Remove Space',
  onCollapse,
  readOnly = false,
  showHistory = true,
}: SpacePanelProps) {
  const { t, tl } = useI18n();
  const [searchOpen, setSearchOpen] = useState(false);
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const treeScrollRef = useDragAutoScroll<HTMLDivElement>(draggingPath !== null);
  const hasWorkspace = !!workspace;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && hasWorkspace) {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasWorkspace]);

  if (!workspace) {
    return (
      <aside style={panelStyle}>
        <div style={{
          padding: '0 10px 0 16px', color: C.muted, fontSize: 13,
          display: 'flex', alignItems: 'center',
          borderBottom: `1px solid ${C.line}`,
          height: APP_HEADER_HEIGHT, minHeight: APP_HEADER_HEIGHT,
        }}>
          <span style={{ flex: 1 }}>{t('Select a space')}</span>
          <CollapseButton onClick={onCollapse} />
        </div>
      </aside>
    );
  }

  const navItems: { tab: NavTab; icon: React.ReactNode; label: string; badge?: number; hide?: boolean; action?: string; indicator?: string }[] = [
    { tab: 'home', icon: <House size={16} />, label: 'Home' },
    ...pluginViews.map(({ tab, icon: Icon, label, indicator }) => ({ tab, icon: <Icon size={16} />, label, indicator })),
    ...pluginActions.map((action) => ({ tab: `plugin:${action.id}` as const, action: action.id,
      icon: action.icon === 'calendar' ? <CalendarDays size={16} /> : <FileText size={16} />, label: action.label })),
    { tab: 'reviews', icon: <GitPullRequest size={16} />, label: 'Reviews', badge: reviewCount || undefined, hide: !showReviews },
    { tab: 'members', icon: <Users size={16} />, label: 'Members & roles', hide: isPersonal },
    { tab: 'history', icon: <History size={16} />, label: 'History', hide: !showHistory },
  ];

  const wikiActive = activeTab === 'wiki';
  const spaceColor = colorForSpaceId(workspace.id || workspace.slug);

  // Browsers hide drag data until drop, so prefer the path recorded at dragstart.
  const draggedPath = (event: React.DragEvent) => draggingPath
    || event.dataTransfer.getData(TREE_DRAG_TYPE)
    || event.dataTransfer.getData('text/plain');

  const treeDrag: TreeDrag | undefined = !readOnly && onMovePath ? {
    draggingPath,
    dropFolder,
    start: (event, path) => {
      event.dataTransfer.setData(TREE_DRAG_TYPE, path);
      event.dataTransfer.setData('text/plain', path);
      event.dataTransfer.effectAllowed = 'move';
      setDraggingPath(path);
    },
    end: () => {
      setDraggingPath(null);
      setDropFolder(null);
    },
    over: (event, targetFolder) => {
      // The innermost row decides; outer drop zones must not override it.
      event.stopPropagation();
      const from = draggedPath(event);
      if (!from || !canMovePath(from, targetFolder)) {
        setDropFolder(null);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setDropFolder(targetFolder);
    },
    leave: (event, targetFolder) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDropFolder((current) => (current === targetFolder ? null : current));
    },
    drop: (event, targetFolder) => {
      event.preventDefault();
      event.stopPropagation();
      const from = draggedPath(event);
      setDropFolder(null);
      setDraggingPath(null);
      if (from && canMovePath(from, targetFolder)) onMovePath(from, targetFolder);
    },
  } : undefined;

  return (
    <aside style={panelStyle}>
      {/* Space name header */}
      {/* A plain title; Settings live behind the gear at the foot. */}
      <div data-tauri-drag-region="deep" style={{
        padding: '0 10px 0 10px', display: 'flex', alignItems: 'center', gap: 4,
        borderBottom: `1px solid ${C.line}`,
        height: APP_HEADER_HEIGHT, minHeight: APP_HEADER_HEIGHT, userSelect: 'none',
      }}>
        <h2 data-space-title className="m-0 flex h-8 min-w-0 flex-1 items-center gap-2 px-1.5" title={workspace.name}>
          <SpaceTile name={workspace.name} color={spaceColor} icon={workspace.icon} />
          <span className="min-w-0 truncate text-body font-semibold text-text">{workspace.name}</span>
        </h2>
        {!readOnly && (onRenameSpace || onRemoveSpace) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('Space actions')}
                title={t('Space actions')}
                style={{
                  width: 28, height: 28, padding: 0, border: 'none', borderRadius: 6,
                  background: 'transparent', color: C.faint, cursor: 'pointer', flexShrink: 0,
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                }}
                onMouseEnter={(event) => { event.currentTarget.style.background = C.rail; event.currentTarget.style.color = C.ink2; }}
                onMouseLeave={(event) => { event.currentTarget.style.background = 'transparent'; event.currentTarget.style.color = C.faint; }}
              >
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {onRenameSpace && (
                <DropdownMenuItem onClick={onRenameSpace}>
                  <Pencil size={14} className="mr-2" /> {t('Rename')}
                </DropdownMenuItem>
              )}
              {onRemoveSpace && (
                <DropdownMenuItem onClick={onRemoveSpace} className="text-red focus:text-red">
                  <Trash2 size={14} className="mr-2" /> {tl(removeSpaceLabel)}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <CollapseButton onClick={onCollapse} />
      </div>

      {/* Nav items */}
      {/* The open one is a quiet grey row, like the page tree. */}
      <div style={{ padding: '8px 0 4px' }}>
        {navItems.filter((n) => !n.hide).map((n) => {
          const active = activeTab === n.tab;
          return (
            <button
              key={n.tab}
              aria-current={active ? 'page' : undefined}
              onClick={() => n.action ? onPluginAction?.(n.action) : onTabChange(n.tab)}
              className={cn(
                'mx-2 my-px flex w-[calc(100%-16px)] items-center gap-2.5 rounded-md px-2.5 py-[5px] text-left text-body transition-colors',
                active ? 'bg-bg-active/70 font-medium text-text' : 'text-text-nav hover:bg-bg-hover hover:text-text',
              )}
            >
              <span className={cn('flex shrink-0', active ? 'text-accent' : 'text-text-tertiary')}>{n.icon}</span>
              <span style={{ flex: 1 }}>{tl(n.label)}</span>
              {n.indicator && <span className="size-2 rounded-full bg-accent" title={n.indicator} aria-hidden />}
              {n.badge != null && n.badge > 0 && (
                <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-bg-active px-1.5 text-caption font-semibold tabular-nums text-text-secondary">
                  {n.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Search stays fixed while the content tree scrolls below it. */}
      {!readOnly && (
        <div style={{ padding: '10px 10px 0', flexShrink: 0 }}>
          <button
            onClick={() => setSearchOpen(true)}
            style={{
              display: 'flex', alignItems: 'center', gap: 7, width: '100%',
              padding: '7px 10px',
              background: C.rail, borderRadius: 8, border: `1px solid ${C.lineSoft}`,
              cursor: 'pointer', color: C.faint, fontSize: 13, textAlign: 'left',
            }}
          >
            <Search size={13} style={{ flexShrink: 0 }} />
            <span style={{ flex: 1 }}>{t('Search…')}</span>
            <span style={{ fontSize: 12, color: C.faint, opacity: 0.75, letterSpacing: '0.04em' }}>
              {modifierKey()}K
            </span>
          </button>
        </div>
      )}

      {/* Tree content — always visible regardless of active tab */}
      <div ref={treeScrollRef} className="flex min-h-0 flex-col [&>*]:shrink-0" style={{ flex: 1, overflowY: 'scroll', scrollbarGutter: 'stable', padding: '4px 8px' }}>

        {/* Section 1: Sources */}
        {!readOnly && (
          <ContentSection
            title={t('Sources')}
            items={sources}
            emptyText={t('No sources yet')}
            renderItem={(s) => (
              <SourceEntry
                key={s.filename}
                source={s}
                active={activeSource === s.filename}
                onSelect={() => onSelectSource(s.filename)}
              />
            )}
            menuItems={
              <button
                type="button"
                aria-label={t('Add Source')}
                title={t('Add Source')}
                onClick={onShowIngest}
                style={{
                  background: 'none', border: 'none', cursor: 'pointer', padding: 2,
                  borderRadius: 4, color: C.faint, display: 'flex',
                }}
              >
                <Plus size={13} />
              </button>
            }
          />
        )}

        {/* OKF concepts form one arbitrary bundle-relative hierarchy. */}
        <ContentSection
          title={t('Knowledge')}
          defaultExpanded
          items={visiblePageTree(pages)}
          emptyText={t('No pages yet')}
          dropActive={dropFolder === ''}
          onDragOver={treeDrag && ((event) => { treeDrag.over(event, ''); })}
          onDragLeave={treeDrag && ((event) => treeDrag.leave(event, ''))}
          onDrop={treeDrag && ((event) => treeDrag.drop(event, ''))}
          renderItem={(p) => (
            <PageTreeItem
              key={`${p.kind}:${p.path}`}
              page={p}
              activePage={wikiActive ? activePage : null}
              depth={0}
              onSelectPage={onSelectPage}
              onAddPageInFolder={onAddPageInFolder}
              onAddFolderInFolder={onAddFolderInFolder}
              onRenamePath={onRenamePath}
              onDeletePath={onDeletePath}
              onDuplicatePath={onDuplicatePath}
              onCopyPath={onCopyPath}
              drag={treeDrag}
              readOnly={readOnly}
            />
          )}
          menuItems={!readOnly ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={t('Add page or folder')} title={t('Add page or folder')} style={{
                  background: 'none', border: 'none', cursor: 'pointer', padding: 2, borderRadius: 4,
                  color: C.faint, display: 'flex',
                }} onClick={(e) => e.stopPropagation()}>
                  <Plus size={14} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                <DropdownMenuItem onClick={onNewPage}><FileText size={14} className="mr-2" /> {t('New Page')}</DropdownMenuItem>
                <DropdownMenuItem onClick={onNewFolder}><FolderPlus size={14} className="mr-2" /> {t('New Folder')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : undefined}
        />
      </div>

      {onSettings && !readOnly && (
        <div style={{ padding: '6px 8px 10px', borderTop: `1px solid ${C.lineSoft}` }}>
          <button
            type="button"
            onClick={onSettings}
            className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-[5px] text-left text-body text-text-nav transition-colors hover:bg-bg-hover hover:text-text"
          >
            <span className="flex shrink-0 text-text-tertiary"><Settings size={16} /></span>
            {t('Settings')}
          </button>
        </div>
      )}

      {!readOnly && (
        <SearchModal
          workspaceSlug={workspace.slug}
          workspaceName={workspace.name}
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          onSelectPage={onSelectPage}
        />
      )}

    </aside>
  );
}

/* ── Helpers ── */

/** Sort pages: folders first, then A→Z within each group */
function sortPages(pages: PageMeta[]): PageMeta[] {
  return [...pages].sort((a, b) => {
    const aFolder = a.kind === 'folder' ? 0 : 1;
    const bFolder = b.kind === 'folder' ? 0 : 1;
    if (aFolder !== bFolder) return aFolder - bFolder;
    const aName = (a.title || a.slug).toLowerCase();
    const bName = (b.title || b.slug).toLowerCase();
    return aName.localeCompare(bName);
  });
}

/* ── Section header component ── */

interface SectionHeaderProps {
  title: string;
  expanded: boolean;
  onToggle: () => void;
  menuItems?: React.ReactNode;
}

function SectionHeader({ title, expanded, onToggle, menuItems }: SectionHeaderProps) {
  const droppedOnHeader = useRef(false);
  return (
    <div
      style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px',
        borderRadius: 6, cursor: 'pointer', userSelect: 'none',
        fontSize: 14, color: C.nav,
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = C.rail; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
    >
      <span
        // A release click after a drop must not collapse the tree. A fresh
        // press can toggle it immediately, without a timing threshold.
        onDrop={() => { droppedOnHeader.current = true; }}
        onMouseDown={() => { droppedOnHeader.current = false; }}
        onClick={(event) => {
          if (!droppedOnHeader.current || event.detail === 0) onToggle();
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1 }}
      >
        <ChevronRight size={12} style={{ transform: expanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }} />
        <Folder size={14} />
        <span>{title}</span>
      </span>
      {menuItems}
    </div>
  );
}

/* ── Unified collapsible section ── */

interface ContentSectionProps<T> {
  title: string;
  defaultExpanded?: boolean;
  items: T[];
  emptyText: string;
  renderItem: (item: T) => React.ReactNode;
  menuItems?: React.ReactNode;
  dropActive?: boolean;
  onDragOver?: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave?: (event: React.DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
}

function ContentSection<T>({
  title, defaultExpanded = false, items, emptyText, renderItem, menuItems,
  dropActive = false, onDragOver, onDragLeave, onDrop,
}: ContentSectionProps<T>) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  // The Knowledge header and the space below the last row both target the root.
  // Individual rows stop propagation to choose their own destination.
  return (
    <div
      style={{
        flexGrow: onDrop ? 1 : 0,
        paddingBottom: onDrop ? 24 : 0,
        borderRadius: 6,
        background: dropActive ? `color-mix(in srgb, ${C.ink} 6%, transparent)` : undefined,
      }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <SectionHeader
        title={title}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        menuItems={menuItems}
      />
      {expanded && (
        <div style={{ paddingLeft: 16 }}>
          {items.length === 0 ? (
            <div style={{ padding: '4px 8px', fontSize: 12, color: C.faint, fontStyle: 'italic' }}>{emptyText}</div>
          ) : (
            items.map(renderItem)
          )}
        </div>
      )}
    </div>
  );
}

/* ── Source entry (custom view showing compilation status) ── */

function SourceEntry({
  source, active, onSelect,
}: {
  source: SourceItem;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <div>
      <button
        onClick={onSelect}
        style={{
          display: 'flex', alignItems: 'center', gap: 8, width: '100%',
          padding: '6px 10px', borderRadius: 6, border: 'none', cursor: 'pointer',
          background: active ? `color-mix(in srgb, ${C.ink} 5%, transparent)` : 'transparent',
          color: active ? C.ink : C.nav,
          fontSize: 14, fontWeight: active ? 550 : 400,
          textAlign: 'left',
        }}
        onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = C.rail; }}
        onMouseLeave={(e) => { if (!active) e.currentTarget.style.background = 'transparent'; }}
      >
        <FileCode size={14} />
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {source.title || source.filename}
        </span>
      </button>
    </div>
  );
}

function TreeMenuItems({
  path, title, isFolder,
  onAddPageInFolder, onAddFolderInFolder, onRenamePath, onDeletePath, onDuplicatePath, onCopyPath,
}: {
  path: string;
  title: string;
  isFolder: boolean;
  onAddPageInFolder: (folderPath: string) => void;
  onAddFolderInFolder: (parentPath: string) => void;
  onRenamePath: (path: string, isFolder: boolean, title: string) => void;
  onDeletePath: (path: string, isFolder: boolean, title: string) => void;
  onDuplicatePath?: (path: string, isFolder: boolean, title: string) => void;
  onCopyPath?: (path: string) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {isFolder && (
        <>
          <ContextMenuItem onClick={() => onAddPageInFolder(path)}><FileText size={14} className="mr-2" /> {t('New Page')}</ContextMenuItem>
          <ContextMenuItem onClick={() => onAddFolderInFolder(path)}><FolderPlus size={14} className="mr-2" /> {t('New Folder')}</ContextMenuItem>
        </>
      )}
      {onDuplicatePath && (
        <ContextMenuItem onClick={() => onDuplicatePath(path, isFolder, title)}><Files size={14} className="mr-2" /> {t('Create copy')}</ContextMenuItem>
      )}
      {onCopyPath && (
        <ContextMenuItem onClick={() => onCopyPath(path)}><Copy size={14} className="mr-2" /> {t('Copy path')}</ContextMenuItem>
      )}
      <ContextMenuItem onClick={() => onRenamePath(path, isFolder, title)}><Pencil size={14} className="mr-2" /> {t('Rename')}</ContextMenuItem>
      <ContextMenuItem onClick={() => onDeletePath(path, isFolder, title)} className="text-red focus:text-red">
        <Trash2 size={14} className="mr-2" /> {isFolder ? t('Delete folder') : t('Delete')}
      </ContextMenuItem>
    </>
  );
}

function openRowMenu(target: HTMLElement) {
  const rect = target.getBoundingClientRect();
  target.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: rect.left + 12,
    clientY: rect.top + rect.height / 2,
  }));
}

/** Drag-to-move state and handlers shared by every Knowledge drop zone. */
interface TreeDrag {
  draggingPath: string | null;
  /** Folder currently highlighted as the drop target (`''` is the Space root). */
  dropFolder: string | null;
  start: (event: React.DragEvent, path: string) => void;
  end: () => void;
  over: (event: React.DragEvent, targetFolder: string) => void;
  leave: (event: React.DragEvent, targetFolder: string) => void;
  drop: (event: React.DragEvent, targetFolder: string) => void;
}

/* ── Page tree item ── */
function PageTreeItem({
  page,
  activePage,
  depth,
  onSelectPage,
  onAddPageInFolder,
  onAddFolderInFolder,
  onRenamePath,
  onDeletePath,
  onDuplicatePath,
  onCopyPath,
  drag,
  readOnly,
}: {
  page: PageMeta;
  activePage: string | null;
  depth: number;
  onSelectPage: (slug: string, path?: string) => void;
  onAddPageInFolder: (folderPath: string) => void;
  onAddFolderInFolder: (parentPath: string) => void;
  onRenamePath: (path: string, isFolder: boolean, title: string) => void;
  onDeletePath: (path: string, isFolder: boolean, title: string) => void;
  onDuplicatePath?: (path: string, isFolder: boolean, title: string) => void;
  onCopyPath?: (path: string) => void;
  /** Absent when the tree is read-only or moving is unsupported. */
  drag?: TreeDrag;
  readOnly: boolean;
}) {
  const [open, setOpen] = useState(false);
  const pl = depth * 14;
  const isActive = activePage === conceptIdFromPath(page.path);
  const title = page.title || page.slug;
  const path = page.path;
  const isFolder = page.kind === 'folder';
  const hoveringClosedFolder = isFolder && !open && drag?.dropFolder === path;
  useEffect(() => {
    if (!hoveringClosedFolder) return;
    const timer = window.setTimeout(() => setOpen(true), FOLDER_HOVER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [hoveringClosedFolder]);

  // Hook must be at top level — not inside a conditional
  const sortedChildren = useMemo(() => {
    if (page.kind !== 'folder' || !page.children || page.children.length === 0) return [];
    return sortPages(page.children);
  }, [page.kind, page.children]);

  const menuProps = {
    path, title, isFolder,
    onAddPageInFolder, onAddFolderInFolder, onRenamePath, onDeletePath, onDuplicatePath, onCopyPath,
  };

  const activate = () => {
    if (isFolder) setOpen(!open);
    else onSelectPage(conceptIdFromPath(path), path);
  };

  const dropTarget = dropFolderForRow(path, isFolder);

  const row = (
    <div
      role="treeitem"
      tabIndex={0}
      aria-label={title}
      aria-expanded={isFolder ? open : undefined}
      aria-selected={!isFolder && isActive}
      className={cn((isFolder || !isActive) && 'hover:bg-bg-hover data-[state=open]:bg-bg-hover')}
      draggable={!!drag}
      onDragStart={drag && ((event) => drag.start(event, path))}
      onDragEnd={drag?.end}
      onDragOver={drag && ((event) => drag.over(event, dropTarget))}
      onDragLeave={drag && ((event) => drag.leave(event, dropTarget))}
      onDrop={drag && ((event) => drag.drop(event, dropTarget))}
      onKeyDown={(event) => {
        if (!readOnly && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
          event.preventDefault();
          openRowMenu(event.currentTarget);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate();
        }
      }}
      style={{
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '6px 10px', paddingLeft: 10 + pl, borderRadius: 6,
        cursor: 'pointer', fontSize: 14, position: 'relative',
        background: isFolder && drag?.dropFolder === path
          ? `color-mix(in srgb, ${C.ink} 8%, transparent)`
          : !isFolder && isActive
            ? `color-mix(in srgb, ${C.ink} 5%, transparent)`
            : undefined,
        color: !isFolder && isActive ? C.ink : C.nav,
        fontWeight: !isFolder && isActive ? 550 : 400,
        boxShadow: !isFolder && isActive ? shadows.tick : 'none',
        opacity: drag?.draggingPath === path ? 0.55 : 1,
      }}
    >
      {isFolder ? (
        <span onClick={() => setOpen(!open)} style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, userSelect: 'none', minWidth: 0 }}>
          <ChevronRight size={12} style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s', flexShrink: 0 }} />
          <Folder size={14} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
        </span>
      ) : (
        <span onClick={() => onSelectPage(conceptIdFromPath(path), path)} style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
          <FileText size={14} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
        </span>
      )}
    </div>
  );

  return (
    <>
      {!readOnly ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            {row}
          </ContextMenuTrigger>
          <ContextMenuContent className="w-44">
            <TreeMenuItems {...menuProps} />
          </ContextMenuContent>
        </ContextMenu>
      ) : row}
      {isFolder && open && sortedChildren.map((child) => (
        <PageTreeItem
          key={`${child.kind}:${child.path}`}
          page={child}
          activePage={activePage}
          depth={depth + 1}
          onSelectPage={onSelectPage}
          onAddPageInFolder={onAddPageInFolder}
          onAddFolderInFolder={onAddFolderInFolder}
          onRenamePath={onRenamePath}
          onDeletePath={onDeletePath}
          onDuplicatePath={onDuplicatePath}
          onCopyPath={onCopyPath}
          drag={drag}
          readOnly={readOnly}
        />
      ))}
    </>
  );
}

const panelStyle: React.CSSProperties = {
  width: '100%', minWidth: 0, height: '100vh',
  background: C.sidebar, borderRight: `1px solid ${C.line}`,
  display: 'flex', flexDirection: 'column',
  position: 'sticky', top: 0, zIndex: 15,
  overflow: 'hidden',
};

function SpaceTile({ name, color, icon }: { name: string; color: string; icon?: string | null }) {
  const glyph = spaceAvatarGlyph(name, icon);
  return (
    <span aria-hidden style={glyph.isEmoji
      ? {
          width: 22, height: 22, borderRadius: 6, background: C.panel, border: `1px solid ${C.line}`, flexShrink: 0,
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, lineHeight: 1,
        }
      : {
          width: 22, height: 22, borderRadius: 6, background: color, color: C.onAccent, flexShrink: 0,
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700,
        }}>
      {glyph.text}
    </span>
  );
}

function CollapseButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t('Collapse sidebar')}
      title={t('Collapse sidebar')}
      style={{
        width: 28, height: 28, padding: 0, border: 'none', borderRadius: 6,
        background: 'transparent', color: C.faint, cursor: 'pointer', flexShrink: 0,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      }}
      onMouseEnter={(event) => { event.currentTarget.style.background = C.rail; event.currentTarget.style.color = C.ink2; }}
      onMouseLeave={(event) => { event.currentTarget.style.background = 'transparent'; event.currentTarget.style.color = C.faint; }}
    >
      <PanelLeft size={16} />
    </button>
  );
}

export default SpacePanel;
