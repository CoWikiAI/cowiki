import { useEffect, useMemo, useState } from 'react';
import { AtSign, Bell, CheckCheck, CheckSquare, MessageSquare } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { SpaceRail } from '../components/layout/SpaceRail';
import { TooltipProvider } from '../components/ui/tooltip';
import { useI18n } from '../lib/I18nContext';
import { timeAgo } from '../lib/time';
import type { CloudClient, CloudNotification, CloudSpace } from './client';
import { cloudSpaceRoute } from './routes';
import type { CloudSession } from './session';

function NotificationIcon({ kind }: { kind: CloudNotification['kind'] | undefined }) {
  if (kind === 'task_assigned') return <CheckSquare size={15} />;
  if (kind === 'page_mention') return <AtSign size={15} />;
  return <MessageSquare size={15} />;
}

export function CloudNotificationsPage({
  client,
  session,
  onSignOut,
  embedded = false,
  onUnreadChange,
  onOpenNotification,
}: {
  client: CloudClient;
  session: CloudSession;
  onSignOut: () => void;
  embedded?: boolean;
  onUnreadChange?: (count: number) => void;
  onOpenNotification?: (notification: CloudNotification) => void;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [spaces, setSpaces] = useState<CloudSpace[]>([]);
  const [notifications, setNotifications] = useState<CloudNotification[] | null>(null);
  const [error, setError] = useState('');
  const unread = useMemo(
    () => notifications?.filter((notification) => !notification.read).length ?? 0,
    [notifications],
  );

  useEffect(() => {
    if (notifications !== null) onUnreadChange?.(unread);
  }, [notifications, onUnreadChange, unread]);

  const reload = () => {
    void client.listNotifications()
      .then(setNotifications)
      .catch((cause) => setError(cause instanceof Error ? cause.message : t('Could not load notifications.')));
  };

  useEffect(() => {
    reload();
    void client.listSpaces().then(setSpaces).catch(() => undefined);
    // client identity is stable for the signed-in session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const open = async (notification: CloudNotification) => {
    if (!notification.read) {
      setNotifications((current) => current?.map((item) => (
        item.id === notification.id ? { ...item, read: true } : item
      )) ?? null);
      await client.setNotificationRead(notification.id, true).catch(reload);
    }
    if (onOpenNotification) {
      onOpenNotification(notification);
      return;
    }
    navigate(cloudSpaceRoute(notification.spaceId, 'wiki', notification.pagePath));
  };

  const markAll = async () => {
    setNotifications((current) => current?.map((item) => ({ ...item, read: true })) ?? null);
    await client.markAllNotificationsRead().catch(reload);
  };

  const summaryOf = (notification: CloudNotification) => {
    if (notification.kind === 'task_assigned') {
      return (
        <>
          <strong>@{notification.actorHandle}</strong> {t('assigned you a task in {space}', { space: notification.spaceName })}
        </>
      );
    }
    return (
      <>
        <strong>@{notification.actorHandle}</strong> {t('mentioned you in {space}', { space: notification.spaceName })}
      </>
    );
  };

  return (
    <TooltipProvider>
      <div className={embedded ? 'text-text' : 'flex h-screen overflow-hidden bg-bg text-text'}>
        {!embedded && <SpaceRail
          workspaces={spaces}
          activeWorkspaceId={null}
          userName={session.userName}
          onSelectWorkspace={(space) => navigate(cloudSpaceRoute(space.id))}
          onCreateWorkspace={() => navigate('/cloud?action=create')}
          onSettings={() => undefined}
          onDiscover={() => undefined}
          onLogout={onSignOut}
          onConnectCloud={() => undefined}
          notifUnread={unread}
          onShowNotifications={() => undefined}
          showBell
          showCloudActions
          showSettings={false}
          showDiscover={false}
          titlebarInset={false}
          createLabel="New shared Space"
        />}
        <main className={embedded ? 'min-w-0' : 'min-w-0 flex-1 overflow-auto p-10'}>
          <div className="mx-auto max-w-3xl">
            <div className="mb-6 flex items-center justify-between gap-4">
              <div>
                <h1 className="view-title">{t('Notifications')}</h1>
                <p className="mt-1 text-small text-text-tertiary">{t('Mentions and task assignments from Cloud Spaces.')}</p>
              </div>
              <button
                type="button"
                disabled={unread === 0}
                onClick={() => void markAll()}
                className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-small text-text-secondary disabled:opacity-40"
              >
                <CheckCheck size={15} /> {t('Mark all read')}
              </button>
            </div>
            {error ? (
              <p className="text-small text-red">{error}</p>
            ) : notifications == null ? (
              <p className="text-small text-text-tertiary">{t('Loading…')}</p>
            ) : notifications.length === 0 ? (
              <div className="rounded-xl border bg-panel px-6 py-12 text-center">
                <Bell className="mx-auto mb-3 text-text-tertiary" size={22} />
                <p className="text-small text-text-secondary">{t('No notifications yet.')}</p>
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border bg-panel">
                {notifications.map((notification) => (
                  <button
                    key={notification.id}
                    type="button"
                    onClick={() => void open(notification)}
                    className="flex w-full items-start gap-3 border-b px-4 py-4 text-left last:border-b-0 hover:bg-bg-hover"
                  >
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
                      <NotificationIcon kind={notification.kind} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-small text-text">
                        {summaryOf(notification)}
                      </span>
                      <span className="mt-1 block truncate text-small text-text-secondary">{notification.commentBody}</span>
                      <span className="mt-1 block text-meta text-text-tertiary">{notification.pagePath} · {timeAgo(notification.createdAt, locale)}</span>
                    </span>
                    {!notification.read && <span className="mt-2 size-2 rounded-full bg-accent" aria-label={t('Unread')} />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </main>
      </div>
    </TooltipProvider>
  );
}
