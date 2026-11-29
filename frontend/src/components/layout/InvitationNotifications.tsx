import { formatDistanceToNow } from 'date-fns';
import { Mail } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { InvitationNotification, InvitationNotificationState } from '../../lib/api';
import { Badge, Button, EmptyState, ErrorState, LoadingState } from '../ui';
import type { BadgeTone } from '../ui/Badge';
import { useInvitationResponse } from '../sidebar/useInvitationResponse';

const STATE_LABEL: Record<InvitationNotificationState, string> = {
  pending: 'Pending',
  accepted: 'Accepted',
  declined: 'Declined',
  revoked: 'Cancelled',
  expired: 'Expired',
  unavailable: 'No longer valid',
};
const STATE_TONE: Record<InvitationNotificationState, BadgeTone> = {
  pending: 'brand',
  accepted: 'success',
  declined: 'neutral',
  revoked: 'neutral',
  expired: 'neutral',
  unavailable: 'warning',
};
/** What a finished invitation says instead of the Accept / Decline buttons. */
const STATE_NOTE: Partial<Record<InvitationNotificationState, string>> = {
  revoked: 'The invitation was cancelled.',
  expired: 'This invitation has expired.',
  unavailable: 'This invitation can no longer be accepted.',
};

/**
 * Activity → Invitations: this account's workspace invitations in the
 * notification centre, newest first, each in its current state (from the
 * server, which reads the invitation itself — never a stale "pending"). A
 * pending one offers Accept invitation / Decline invitation, through the same
 * code (and endpoints) as the rail's Workspace invitations list; once answered,
 * cancelled or expired it says so and offers nothing more. The parent keeps
 * the list live ('invitations:changed', for every open tab).
 */
export const InvitationNotifications = ({
  items,
  error,
  loading,
  onRetry,
  onAnswered,
}: {
  items: InvitationNotification[] | null;
  error: string | null;
  loading: boolean;
  onRetry: () => void;
  /** After an answer (or a failed one): reload the list. */
  onAnswered: () => void;
}) => {
  const navigate = useNavigate();
  const respond = useInvitationResponse();

  const answer = async (entry: InvitationNotification, how: 'accept' | 'decline') => {
    await (how === 'accept' ? respond.accept(entry) : respond.decline(entry));
    onAnswered();
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6">
      <div className="mx-auto max-w-3xl">
        {error && !items ? (
          <ErrorState message={error} onRetry={onRetry} />
        ) : loading && !items ? (
          <LoadingState label="Loading invitations" />
        ) : !items || items.length === 0 ? (
          <EmptyState icon={<Mail size={24} aria-hidden="true" />} title="No workspace invitations" description="When someone invites you to a workspace, the invitation appears here until you answer it." />
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line" aria-label="Workspace invitations">
            {items.map((entry) => {
              const inviter = entry.inviter.displayName || entry.inviter.username;
              const busy = respond.busyId === entry.id;
              return (
                <li key={entry.id} className={`flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center ${entry.actionable ? 'bg-brand-soft/40' : ''}`}>
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand" aria-hidden="true">
                      <Mail size={16} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-subtle">
                        <span className="font-semibold uppercase tracking-wide">Workspace invitation</span>
                        <span aria-hidden="true">·</span>
                        <time dateTime={entry.createdAt}>{formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}</time>
                        <Badge tone={STATE_TONE[entry.state]}>{STATE_LABEL[entry.state]}</Badge>
                      </div>
                      <p className="mt-0.5 text-sm text-fg [overflow-wrap:anywhere]">
                        <span className="font-semibold">{inviter}</span> invited you to join <span className="font-semibold">{entry.workspace.name}</span>.
                      </p>
                      {STATE_NOTE[entry.state] && <p className="mt-0.5 text-xs text-fg-muted">{STATE_NOTE[entry.state]}</p>}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2 sm:justify-end">
                    {entry.actionable ? (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void answer(entry, 'decline')}
                          disabled={respond.busyId !== null}
                          aria-label={`Decline invitation to ${entry.workspace.name}`}
                        >
                          Decline invitation
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => void answer(entry, 'accept')}
                          loading={busy}
                          disabled={respond.busyId !== null}
                          aria-label={`Accept invitation to ${entry.workspace.name}`}
                        >
                          Accept invitation
                        </Button>
                      </>
                    ) : entry.state === 'accepted' && entry.isMember ? (
                      <Button size="sm" variant="secondary" onClick={() => navigate(`/${entry.workspace.id}`)} aria-label={`Open ${entry.workspace.name}`}>
                        Open workspace
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};
