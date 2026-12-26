import { useEffect, useState } from 'react';
import { Copy, Globe2, LockKeyhole, Users } from 'lucide-react';
import { AvatarBadge } from '../components/ui/avatar-badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';
import { C } from '../lib/design';
import { roleLabel } from '../lib/i18n-labels';
import { useI18n } from '../lib/I18nContext';
import type { CloudClient, CloudMember, CloudSpace } from './client';
import { CloudNotice } from './CloudHome';
import {
  canManageMembers,
  canManageTarget,
  type CloudRole,
  type CloudVisibility,
} from './session';

const editableRoles: Array<Exclude<CloudRole, 'owner'>> = ['manager', 'editor', 'viewer'];

export function CloudMembersView({
  client,
  space,
  currentUserId,
}: {
  client: CloudClient;
  space: CloudSpace;
  currentUserId: string;
}) {
  const { t } = useI18n();
  const [members, setMembers] = useState<CloudMember[] | null>(null);
  const [pending, setPending] = useState('');
  const [visibility, setVisibility] = useState<CloudVisibility>(space.visibility);
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [inviteUrl, setInviteUrl] = useState('');
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; message: string } | null>(null);
  const canManageRoles = canManageMembers(space.role);

  useEffect(() => setVisibility(space.visibility), [space.visibility]);

  const loadMembers = async () => {
    try {
      setMembers(await client.listMembers(space.id));
    } catch (cause) {
      setNotice({
        tone: 'error',
        message: cause instanceof Error ? cause.message : t('Could not load members.'),
      });
    }
  };

  useEffect(() => {
    let active = true;
    void client.listMembers(space.id)
      .then((value) => { if (active) setMembers(value); })
      .catch((cause) => {
        if (active) {
          setNotice({
            tone: 'error',
            message: cause instanceof Error ? cause.message : t('Could not load members.'),
          });
        }
      });
    return () => { active = false; };
  }, [client, space.id, t]);

  const changeRole = async (member: CloudMember, role: Exclude<CloudRole, 'owner'>) => {
    setPending(member.userId);
    setNotice(null);
    try {
      await client.setMember(space.id, member.handle, role);
      setNotice({ tone: 'success', message: t('{name} is now {role}.', { name: member.displayName, role: roleLabel(role, t) }) });
    } catch (cause) {
      setNotice({
        tone: 'error',
        message: cause instanceof Error ? cause.message : t('Could not update this role.'),
      });
    } finally {
      await loadMembers();
      setPending('');
    }
  };

  const changeVisibility = async (next: CloudVisibility) => {
    setPending('visibility');
    setNotice(null);
    try {
      const updated = await client.updateSpaceVisibility(space.id, next);
      setVisibility(updated.visibility);
      setNotice({
        tone: 'success',
        message: next === 'public'
          ? t('This Space is now readable by anyone with its link.')
          : t('This Space is now visible only to members.'),
      });
    } catch (cause) {
      setNotice({
        tone: 'error',
        message: cause instanceof Error ? cause.message : t('Could not update visibility.'),
      });
    } finally {
      setPending('');
    }
  };

  const createInvite = async () => {
    setCreatingInvite(true);
    setNotice(null);
    try {
      const invitation = await client.createInvitation(space.id, inviteRole, 168);
      setInviteUrl(invitation.inviteUrl || '');
      setNotice({ tone: 'success', message: t('Invite link created. It expires in 7 days.') });
    } catch (cause) {
      setNotice({
        tone: 'error',
        message: cause instanceof Error ? cause.message : t('Could not create an invitation.'),
      });
    } finally {
      setCreatingInvite(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div style={{ padding: '36px 56px 56px' }}>
        <div className="mb-6 flex min-h-8 items-center">
          <h1 className="view-title">{t('Members')}{members && <span className="ml-2 font-normal text-text-faint">{members.length}</span>}</h1>
        </div>

        {notice && <CloudNotice tone={notice.tone}>{notice.message}</CloudNotice>}

        <section className="mb-6 grid gap-4 rounded-xl border bg-panel p-4 md:grid-cols-2">
          <div>
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-text">
              {visibility === 'public' ? <Globe2 size={16} /> : <LockKeyhole size={16} />}
              {t('Visibility')}
            </div>
            {canManageRoles ? (
              <Select
                value={visibility}
                disabled={pending === 'visibility'}
                onValueChange={(value) => void changeVisibility(value as CloudVisibility)}
              >
                <SelectTrigger aria-label={t('Space visibility')} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="private">{t('Private — members only')}</SelectItem>
                  <SelectItem value="public">{t('Public — anyone can read')}</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <p className="text-sm text-text-tertiary">{visibility === 'public' ? t('Public — anyone can read') : t('Private — members only')}</p>
            )}
            {visibility === 'public' && (
              <a
                className="mt-2 block truncate text-xs text-accent hover:underline"
                href={space.publicUrl}
                rel="noreferrer"
                target="_blank"
              >
                {space.publicUrl}
              </a>
            )}
          </div>

          <div>
            <div className="mb-2 text-sm font-semibold text-text">{t('Invite link')}</div>
            {canManageRoles ? (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <Select
                    value={inviteRole}
                    onValueChange={(value) => setInviteRole(value as 'editor' | 'viewer')}
                  >
                    <SelectTrigger aria-label={t('Invitation role')} className="min-w-28 flex-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="editor">{t('Editor — submit PRs')}</SelectItem>
                      <SelectItem value="viewer">{t('Viewer — read only')}</SelectItem>
                    </SelectContent>
                  </Select>
                  <button
                    className="rounded-md bg-accent px-3 text-xs font-semibold text-on-accent disabled:opacity-50"
                    disabled={creatingInvite}
                    type="button"
                    onClick={() => void createInvite()}
                  >
                    {creatingInvite ? t('Creating…') : t('Create')}
                  </button>
                </div>
                {inviteUrl && (
                  <div className="flex items-center gap-2 rounded-md bg-secondary px-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-xs text-text-secondary">{inviteUrl}</span>
                    <button
                      aria-label={t('Copy invite link')}
                      className="text-text-tertiary hover:text-text"
                      type="button"
                      onClick={() => void navigator.clipboard.writeText(inviteUrl)}
                    >
                      <Copy size={14} />
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-text-tertiary">{t('Ask an Owner or Manager for an invitation.')}</p>
            )}
          </div>
        </section>

        {members == null ? (
          <p className="py-4 text-sm text-text-tertiary">{t('Loading members…')}</p>
        ) : members.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-16 text-sm text-text-tertiary">
            <Users size={30} /> {t('No members found.')}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-panel">
            <div
              className="grid gap-3 border-b px-4 py-2 text-meta text-text-tertiary"
              style={{ gridTemplateColumns: 'minmax(0, 1fr) 150px' }}
            >
              <span>{t('Member')}</span>
              <span>{t('Role')}</span>
            </div>

            {members.map((member, index) => {
              const editable = canManageRoles && canManageTarget(space.role, member.role);
              return (
                <div
                  key={member.userId}
                  className="grid min-h-16 items-center gap-3 px-4 py-2.5"
                  style={{
                    gridTemplateColumns: 'minmax(0, 1fr) 150px',
                    borderBottom: index === members.length - 1 ? 'none' : `1px solid ${C.line}`,
                  }}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <AvatarBadge name={member.displayName} size={36} />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-text">
                        {member.displayName}
                        {member.userId === currentUserId && (
                          <span className="ml-2 text-xs font-normal text-text-tertiary">{t('You')}</span>
                        )}
                      </div>
                      <div className="truncate text-xs text-text-tertiary">@{member.handle}</div>
                    </div>
                  </div>

                  {editable ? (
                    <Select
                      value={member.role}
                      disabled={pending === member.userId}
                      onValueChange={(value) => void changeRole(
                        member,
                        value as Exclude<CloudRole, 'owner'>,
                      )}
                    >
                      <SelectTrigger className="h-8 w-32 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {editableRoles.map((role) => (
                          <SelectItem key={role} value={role}>{roleLabel(role, t)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <span className="text-xs text-text-tertiary">{roleLabel(member.role, t)}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
