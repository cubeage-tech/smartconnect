import { AddMembersDialog } from './AddMembersDialog';

/**
 * Add members, opened on "Existing users": invite people registered in
 * SmartConnect (they accept the invitation themselves). The unified dialog —
 * see AddMembersDialog; this only picks the tab it opens on.
 */
export const AddMembersModal = ({
  workspaceId,
  workspaceName,
  canProvision = false,
  onClose,
  onInvited,
}: {
  workspaceId: string;
  workspaceName: string;
  /** A Team Lead who manages the workspace (the "Invite new people" tab then creates accounts). */
  canProvision?: boolean;
  onClose: () => void;
  onInvited: () => void;
}) => (
  <AddMembersDialog
    workspaceId={workspaceId}
    workspaceName={workspaceName}
    canProvision={canProvision}
    initialTab="existing"
    onClose={onClose}
    onChanged={onInvited}
    onCreated={onClose}
  />
);
