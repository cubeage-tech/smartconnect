import { Mail } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { useApiQuery } from '../../hooks/useApiQuery';
import { useSocketEvent } from '../../hooks/useSocketEvent';
import { formatDate } from '../../lib/adminAccess';
import { invitationsApi } from '../../lib/api';
import type { ReceivedInvitation } from '../../lib/api';
import { useWorkspace } from '../../pages/workspace/WorkspaceContext';
import { Button, Modal } from '../ui';
import { useInvitationResponse } from './useInvitationResponse';

/**
 * In-app workspace invitations for an existing account (GET
 * /api/invitations/received): a button on the workspace rail, shown only
 * while something is pending, opens the list. Accept joins exactly that
 * workspace as a member — every other membership stays — refreshes the
 * workspace list and opens it; Decline joins nothing. The server re-checks
 * everything (the invitation is this account's, pending, unexpired). Live:
 * 'invitations:changed' arrives when someone invites or revokes (and when this
 * account answers one in another tab). A new invitation also shows a toast —
 * "<inviter> invited you to join <workspace>." — whose View opens the list.
 * The count is reported to the layout for the Activity badge.
 */
const inviterName = (invitation: ReceivedInvitation) => invitation.inviter.displayName || invitation.inviter.username;

export const PendingInvitations = () => {
  const { socket, setPendingInvitationCount } = useWorkspace(); // the rail lives inside WorkspaceLayout's context
  const query = useApiQuery(() => invitationsApi.listReceivedInvitations(), []);
  const invitations: ReceivedInvitation[] = Array.isArray(query.data) ? query.data : [];
  const [open, setOpen] = useState(false);
  // The same number on the Activity badge (Activity → Invitations answers them too).
  useEffect(() => {
    setPendingInvitationCount?.(invitations.length);
  }, [invitations.length, setPendingInvitationCount]);

  const reload = () => {
    query.reload({ silent: true }).catch(() => undefined);
  };
  useSocketEvent(socket, 'invitations:changed', reload);

  // A toast for each invitation that arrives while the app is open (not for those already there at load).
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!Array.isArray(query.data)) return;
    const arrived = known.current ? query.data.filter((inv) => !known.current!.has(inv.id)) : [];
    known.current = new Set(query.data.map((inv) => inv.id));
    for (const invitation of arrived) {
      toast.info(
        ({ closeToast }) => (
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1">
              {inviterName(invitation)} invited you to join <strong>{invitation.workspace.name}</strong>.
            </span>
            <button
              type="button"
              onClick={() => {
                closeToast?.();
                setOpen(true);
              }}
              className="shrink-0 rounded-lg px-2.5 py-1 text-sm font-semibold text-brand hover:bg-brand-soft pointer-coarse:min-h-11"
            >
              View
            </button>
          </div>
        ),
        { toastId: `workspace-invitation-${invitation.id}`, autoClose: 10_000 }
      );
    }
  }, [query.data]);
  const remove = (id: string) => query.setData((prev) => (Array.isArray(prev) ? prev.filter((inv) => inv.id !== id) : prev));

  const respond = useInvitationResponse();
  const busyId = respond.busyId;
  const accept = async (invitation: ReceivedInvitation) => {
    if (await respond.accept(invitation)) {
      remove(invitation.id);
      setOpen(false);
    } else reload();
  };
  const decline = async (invitation: ReceivedInvitation) => {
    if (await respond.decline(invitation)) remove(invitation.id);
    else reload();
  };
  if (invitations.length === 0 && !open) return null;
  const count = invitations.length;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Workspace invitations"
        aria-label={`Workspace invitations (${count})`}
        className="relative w-10 h-10 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded-xl flex items-center justify-center transition-colors active:scale-95 shrink-0 bg-white/[0.07] text-sidebar-fg-muted hover:bg-white/[0.13] hover:text-sidebar-fg"
      >
        <Mail size={18} aria-hidden="true" />
        {count > 0 && (
          <span aria-hidden="true" className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-accent-500 text-white text-[10px] font-bold flex items-center justify-center">
            {count}
          </span>
        )}
      </button>
      {open && (
        <Modal title="Workspace invitations" subtitle="Accept to join. Your other workspaces stay as they are." onClose={() => setOpen(false)}>
          {count === 0 ? (
            <p className="text-sm text-fg-muted">No pending invitations.</p>
          ) : (
            <ul aria-label="Pending workspace invitations" className="divide-y divide-line">
              {invitations.map((invitation) => (
                <li key={invitation.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-sm text-fg [overflow-wrap:anywhere]">
                      <span className="font-semibold">{inviterName(invitation)}</span> invited you to join{' '}
                      <span className="font-semibold">{invitation.workspace.name}</span>.
                    </p>
                    <div className="text-xs text-fg-muted">Expires {formatDate(invitation.expiresAt)}</div>
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => decline(invitation)}
                      disabled={busyId !== null}
                      aria-label={`Decline invitation to ${invitation.workspace.name}`}
                    >
                      Decline invitation
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => accept(invitation)}
                      loading={busyId === invitation.id}
                      disabled={busyId !== null}
                      aria-label={`Accept invitation to ${invitation.workspace.name}`}
                    >
                      Accept invitation
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}
    </>
  );
};
