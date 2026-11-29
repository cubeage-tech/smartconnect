import { useNavigate, useSearchParams } from 'react-router-dom';
import { ActivityView } from '../../components/layout/ActivityView';
import { InvitationNotifications } from '../../components/layout/InvitationNotifications';
import { WorkActivityView } from '../../components/tasks/WorkActivityView';
import { Tabs } from '../../components/ui/Tabs';
import { useApiQuery } from '../../hooks/useApiQuery';
import { useSocketEvent } from '../../hooks/useSocketEvent';
import { invitationsApi } from '../../lib/api';
import type { InvitationNotification } from '../../lib/api';
import { requestMessageFocusAfterNavigation } from '../../lib/messageFocus';
import { useWorkspace } from './WorkspaceContext';

type ActivityTab = 'messages' | 'tasks' | 'invitations';
const TABS: ActivityTab[] = ['messages', 'tasks', 'invitations'];

/**
 * Activity, the notification centre: chat mentions and replies (Messages),
 * task activity (Tasks, T.33) and this account's workspace invitations
 * (Invitations) — account-wide, so they show in every workspace, including
 * invitations to workspaces this account is not in yet. The Invitations tab
 * counts the ones waiting for an answer, live in every open tab.
 */
export const ActivityPage = () => {
  const { workspaceId, socket } = useWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab') as ActivityTab | null;
  const tab: ActivityTab = requested && TABS.includes(requested) ? requested : 'messages';

  const invitations = useApiQuery(() => invitationsApi.listInvitationNotifications(), []);
  const items: InvitationNotification[] | null = Array.isArray(invitations.data) ? invitations.data : null;
  const reloadInvitations = () => {
    invitations.reload({ silent: true }).catch(() => undefined);
  };
  useSocketEvent(socket, 'invitations:changed', reloadInvitations);
  const waiting = items?.filter((entry) => entry.actionable).length ?? 0;

  return (
    <div className="flex h-full flex-1 flex-col bg-surface">
      <Tabs
        label="Activity type"
        idPrefix="activity"
        tabs={[
          { id: 'messages', label: 'Messages' },
          { id: 'tasks', label: 'Tasks' },
          { id: 'invitations', label: 'Invitations', count: waiting },
        ]}
        value={tab}
        onChange={(id) => setParams(id === 'messages' ? {} : { tab: id }, { replace: true })}
        className="shrink-0 border-b border-line px-4 pt-2"
      />
      {tab === 'invitations' ? (
        <InvitationNotifications items={items} error={invitations.error?.message ?? null} loading={invitations.loading} onRetry={reloadInvitations} onAnswered={reloadInvitations} />
      ) : tab === 'tasks' ? (
        <WorkActivityView />
      ) : (
        <ActivityView
          onOpen={(target) => {
            requestMessageFocusAfterNavigation(target);
            navigate(`/${workspaceId}/c/${target.channelId}`);
          }}
        />
      )}
    </div>
  );
};
