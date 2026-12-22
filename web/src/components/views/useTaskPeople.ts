import { useEffect, useMemo, useState } from 'react';
import { taskHandle } from '@/lib/tasks';
import type { CommentMember, PageCommentStore } from '@/lib/page-comment-store';

export type TaskDirectory = Pick<PageCommentStore, 'currentUserId' | 'listMembers'>;

export interface TaskMember {
  handle: string;
  name: string;
}

/** Space member directory for task assignment; active only for Cloud-linked Spaces. */
export function useTaskPeople(directory?: TaskDirectory) {
  const [cloud, setCloud] = useState<{ directory: TaskDirectory; viewer: string | null; members: TaskMember[] } | null>(null);

  useEffect(() => {
    if (!directory) return;
    let active = true;
    directory.listMembers().then((list: CommentMember[]) => {
      if (!active) return;
      const viewer = list.find((member) => member.id === directory.currentUserId);
      const seen = new Set<string>();
      const members: TaskMember[] = [];
      for (const member of list) {
        const handle = taskHandle(member.mention);
        if (!handle || seen.has(handle)) continue;
        seen.add(handle);
        members.push({ handle, name: member.name || handle });
      }
      setCloud({ directory, viewer: taskHandle(viewer?.mention ?? null), members });
    }).catch(() => {
      if (active) setCloud(null);
    });
    return () => { active = false; };
  }, [directory]);

  const current = directory && cloud?.directory === directory ? cloud : null;
  const linked = Boolean(current?.viewer);
  const me = linked ? current!.viewer : null;
  const members = useMemo(() => (linked ? current!.members : []), [linked, current]);
  return { me, members, linked };
}

export type TaskPeople = ReturnType<typeof useTaskPeople>;
