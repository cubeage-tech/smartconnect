import { useEffect, useId, useRef, useState } from 'react';
import type { MemberProvisionResult } from '../../lib/api/teamManagement';
import { Modal, TabPanel, Tabs, useConfirm } from '../ui';
import { useExistingUsersInvites } from './useExistingUsersInvites';
import { useNewPeopleInvites } from './useNewPeopleInvites';

export type AddMembersTab = 'existing' | 'new';

const TABS: { id: AddMembersTab; label: string }[] = [
  { id: 'existing', label: 'Existing users' },
  { id: 'new', label: 'Invite new people' },
];

/**
 * "Add members" — the one dialog for adding people to a workspace, opened from
 * People → Add members, Workspace settings → Members (Add people / Add team
 * member) and "Invite your team" right after creating a workspace; each may
 * open it on a different tab, the logic is the same:
 *  - Existing users: browse or search the people registered in SmartConnect,
 *    select several, confirm, and each gets a workspace invitation they accept
 *    (useExistingUsersInvites);
 *  - Invite new people: e-mail addresses — new accounts for a Team Lead who
 *    manages the workspace, e-mail invitations for any other manager; existing
 *    accounts always get an invitation instead (useNewPeopleInvites).
 * Both tabs keep their state while switching between them, and both confirm
 * before anything is sent. It is shown only to people who may manage the
 * workspace's invitations; the server enforces every rule again.
 */
export const AddMembersDialog = ({
  workspaceId,
  workspaceName,
  canProvision,
  initialTab = 'existing',
  onClose,
  onChanged,
  onCreated,
}: {
  workspaceId: string;
  workspaceName: string;
  /** A Team Lead who manages this workspace: new addresses get a Member account (otherwise an e-mail invitation). */
  canProvision: boolean;
  initialTab?: AddMembersTab;
  onClose: () => void;
  /** Invitations or accounts were created: refresh lists. */
  onChanged: () => void;
  /** A single new account was created: the caller shows its one-time credentials (and closes this dialog). */
  onCreated: (result: MemberProvisionResult) => void;
}) => {
  const [tab, setTab] = useState<AddMembersTab>(initialTab);
  const idPrefix = `add-members-${useId().replace(/:/g, '')}`;
  const { confirm, dialog } = useConfirm();
  // Only the tab the dialog opens on takes the cursor; switching tabs keeps focus on the tabs.
  const opening = useRef(true);
  useEffect(() => {
    opening.current = false;
  }, []);

  const existing = useExistingUsersInvites({
    workspaceId,
    workspaceName,
    active: tab === 'existing',
    autoFocus: opening.current && initialTab === 'existing',
    confirm,
    onClose,
    onInvited: onChanged,
  });
  const fresh = useNewPeopleInvites({
    workspaceId,
    workspaceName,
    canProvision,
    autoFocus: opening.current && initialTab === 'new',
    confirm,
    onClose,
    onCreated,
    onChanged,
  });
  const current = tab === 'existing' ? existing : fresh;

  return (
    <Modal title="Add members" subtitle={current.subtitle} onClose={onClose} footer={current.footer}>
      <Tabs label="Add members from" tabs={TABS} value={tab} onChange={(id) => setTab(id as AddMembersTab)} idPrefix={idPrefix} className="mb-4" />
      <TabPanel idPrefix={idPrefix} id={tab}>
        {current.body}
      </TabPanel>
      {dialog}
    </Modal>
  );
};
