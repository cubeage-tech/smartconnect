import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { errorMessage, invitationsApi } from '../../lib/api';
import { useWorkspaces } from '../../pages/workspace/WorkspacesProvider';

type Answerable = { id: string; workspace: { id: string; name: string } };

/**
 * Accept / Decline a workspace invitation — one implementation for every place
 * that offers them (the rail's Workspace invitations list and Activity →
 * Invitations), always through the existing endpoints, where the server does
 * every check (this account's invitation, still pending, unexpired) and joins
 * exactly once. Accepting refreshes the workspace list and opens the
 * workspace; Decline joins nothing. One answer at a time (`busyId`), so a
 * double click cannot send two.
 */
export const useInvitationResponse = () => {
  const { refresh } = useWorkspaces();
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);

  const accept = async (invitation: Answerable) => {
    if (busyId) return false;
    setBusyId(invitation.id);
    try {
      const joined = await invitationsApi.acceptReceivedInvitation(invitation.id);
      await refresh().catch(() => undefined);
      toast.success(`You joined ${invitation.workspace.name}.`);
      navigate(`/${joined.workspaceId}/c/${joined.generalChannelId}`);
      return true;
    } catch (err) {
      toast.error(errorMessage(err, 'Could not accept the invitation.'));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const decline = async (invitation: Answerable) => {
    if (busyId) return false;
    setBusyId(invitation.id);
    try {
      await invitationsApi.declineReceivedInvitation(invitation.id);
      toast.success(`Invitation to ${invitation.workspace.name} declined.`);
      return true;
    } catch (err) {
      toast.error(errorMessage(err, 'Could not decline the invitation.'));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  return { accept, decline, busyId };
};
