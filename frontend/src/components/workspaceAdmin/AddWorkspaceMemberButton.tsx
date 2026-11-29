import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useHierarchy } from '../../hooks/useHierarchy';
import type { MemberProvisionResult } from '../../lib/api/teamManagement';
import { Button } from '../ui';
import { AddMembersDialog } from './AddMembersDialog';
import { MemberCredentialsModal } from './MemberCredentialsModal';

/**
 * T.36 — "Add members" on a workspace's People page: the central place to add
 * people, opening the one Add members dialog (AddMembersDialog — the same as
 * Workspace settings → Members and "Invite your team") on Existing users:
 *  - Existing users: select registered people, who each get an invitation;
 *  - Invite new people: e-mail addresses — for a Team Lead who manages the
 *    workspace, new people get a Member account (activation e-mail with a
 *    temporary password when e-mail can be sent, one-time details to share
 *    otherwise); for any other manager, an e-mail invitation. Existing
 *    accounts always get a workspace invitation they accept themselves.
 * Shown only to people who may add members; the server enforces every rule.
 */
export const AddWorkspaceMemberButton = ({
  workspaceId,
  workspaceName,
  canManageInvitations,
  onChanged,
}: {
  workspaceId: string;
  workspaceName: string;
  canManageInvitations: boolean;
  onChanged: () => void;
}) => {
  const hierarchy = useHierarchy();
  const canProvision = canManageInvitations && hierarchy?.canProvisionMembers === true;
  const [open, setOpen] = useState(false);
  const [provisioned, setProvisioned] = useState<MemberProvisionResult | null>(null);
  if (!canManageInvitations) return null;

  return (
    <>
      <Button icon={<UserPlus size={15} aria-hidden="true" />} onClick={() => setOpen(true)}>
        Add members
      </Button>
      {open && (
        <AddMembersDialog
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          canProvision={canProvision}
          initialTab="existing"
          onClose={() => setOpen(false)}
          onCreated={(result) => {
            setOpen(false);
            setProvisioned(result);
          }}
          onChanged={onChanged}
        />
      )}
      {provisioned && <MemberCredentialsModal result={provisioned} workspaceName={workspaceName} onClose={() => setProvisioned(null)} />}
    </>
  );
};
