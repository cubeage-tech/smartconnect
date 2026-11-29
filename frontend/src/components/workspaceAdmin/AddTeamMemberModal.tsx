import type { MemberProvisionResult } from '../../lib/api/teamManagement';
import { AddMembersDialog } from './AddMembersDialog';

/**
 * Stage 3 (T.22) — a Team Lead adds members to one of their workspaces by
 * e-mail: Add members, opened on "Invite new people" with account creation
 * (new addresses get a Member account; existing accounts get an invitation to
 * accept). The unified dialog — see AddMembersDialog and useNewPeopleInvites;
 * this only picks the tab it opens on.
 */
export const AddTeamMemberModal = ({
  workspaceId,
  workspaceName,
  onClose,
  onCreated,
  onChanged,
}: {
  workspaceId: string;
  workspaceName: string;
  onClose: () => void;
  /** A single new account: the caller shows its one-time credentials. */
  onCreated: (result: MemberProvisionResult) => void;
  /** Accounts or invitations were created (refresh lists). */
  onChanged: () => void;
}) => (
  <AddMembersDialog
    workspaceId={workspaceId}
    workspaceName={workspaceName}
    canProvision
    initialTab="new"
    onClose={onClose}
    onChanged={onChanged}
    onCreated={onCreated}
  />
);
