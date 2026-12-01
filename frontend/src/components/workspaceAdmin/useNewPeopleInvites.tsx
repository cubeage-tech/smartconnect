import { Copy, Send, UserPlus } from 'lucide-react';
import { FormEvent, ReactNode, useState } from 'react';
import { errorMessage, invitationsApi, teamManagementApi, toApiError } from '../../lib/api';
import type { MemberProvisionConflict, MemberProvisionResult } from '../../lib/api/teamManagement';
import { Button, Field, TextArea, TextInput } from '../ui';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import { invitationText } from '../ui/OneTimeCredentialsModal';
import { plural } from './useExistingUsersInvites';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isEmail = (value: string) => EMAIL_PATTERN.test(value);

/** Addresses as typed, split on commas, semicolons, spaces and new lines; repeats (any letter case) dropped. */
const parseAddresses = (raw: string) => {
  const seen = new Set<string>();
  const addresses: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const value = part.trim();
    if (!value || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    addresses.push(value);
  }
  return addresses;
};

type Outcome =
  | { email: string; kind: 'created'; result: MemberProvisionResult }
  | { email: string; kind: 'invited'; emailSent: boolean; duplicate: boolean; existingAccount: boolean; inviteLink?: string }
  | { email: string; kind: 'member' | 'pending' | 'invalid' }
  | { email: string; kind: 'failed'; message: string };

/** At most this many addresses in the confirmation; the rest are counted. */
const CONFIRM_ADDRESSES = 8;

/**
 * Add members → Invite new people: one or several e-mail addresses at once,
 * through the existing endpoints — nothing new on the server:
 *  - a Team Lead who manages the workspace (`canProvision`, Stage 3 / T.22):
 *    a new address gets an ordinary Member account (SUSPENDED until
 *    activation) bound to this workspace, e-mailed its login, temporary
 *    password and activation link when the server can send e-mail, and the
 *    one-time details are returned to share when it could not;
 *  - any other workspace manager: an e-mail invitation (POST /invites, the
 *    same as Settings → Invitations) — a new person signs up for that exact
 *    address from the link, then joins;
 *  - either way, an address that already has an account never gets a second
 *    account or password: it gets a workspace invitation it accepts or
 *    declines itself in SmartConnect. Nobody is added behind their back.
 * Only e-mail (and, for a new account, a display name) is sent — no role of
 * any kind; people join as Members. The manager confirms before anything is
 * sent, and every address gets its own result.
 */
export const useNewPeopleInvites = ({
  workspaceId,
  workspaceName,
  canProvision,
  autoFocus,
  confirm,
  onClose,
  onCreated,
  onChanged,
}: {
  workspaceId: string;
  workspaceName: string;
  /** A Team Lead who manages this workspace: new addresses get a Member account. */
  canProvision: boolean;
  /** Put the cursor in the address box (only when the dialog opens on this tab). */
  autoFocus: boolean;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  onClose: () => void;
  /** A single new account: the caller shows its one-time credentials. */
  onCreated: (result: MemberProvisionResult) => void;
  /** Accounts or invitations were created (refresh lists). */
  onChanged: () => void;
}): { subtitle: string; body: ReactNode; footer: ReactNode } => {
  const [raw, setRaw] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Outcome[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const addresses = parseAddresses(raw);
  const single = addresses.length <= 1;
  const submitLabel = canProvision ? 'Add members' : 'Send invitations';

  /** An e-mail invitation to this workspace (existing accounts see it in SmartConnect too). */
  const invite = async (email: string): Promise<Outcome> => {
    try {
      const invitation = await invitationsApi.inviteByEmail(workspaceId, email);
      return {
        email,
        kind: 'invited',
        emailSent: invitation.emailSent,
        duplicate: !!invitation.duplicate,
        existingAccount: canProvision || !!invitation.existingAccount,
        inviteLink: invitation.inviteLink,
      };
    } catch (err) {
      const message = errorMessage(err, 'Could not invite this address.');
      if (/already a member/i.test(message)) return { email, kind: 'member' };
      return { email, kind: 'failed', message };
    }
  };

  const addOne = async (email: string, name?: string): Promise<Outcome> => {
    if (!canProvision) return invite(email);
    try {
      const result = await teamManagementApi.addTeamMember(workspaceId, { email, ...(name ? { displayName: name } : {}) });
      return { email, kind: 'created', result };
    } catch (err) {
      const conflict = toApiError(err).data as MemberProvisionConflict | undefined;
      if (conflict?.alreadyMember) return { email, kind: 'member' };
      if (conflict?.pendingActivation) return { email, kind: 'pending' };
      if (!conflict?.existingAccount) return { email, kind: 'failed', message: errorMessage(err, 'Could not add this address.') };
    }
    // An existing account: a workspace invitation it accepts itself.
    return invite(email);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const valid = addresses.filter(isEmail);
    const invalid = addresses.filter((a) => !isEmail(a));
    if (valid.length === 0) {
      setError('Enter at least one valid e-mail address.');
      return;
    }
    const confirmed = await confirm({
      title: valid.length === 1 ? `${canProvision ? 'Add' : 'Invite'} ${valid[0]} to ${workspaceName}?` : `${canProvision ? 'Add' : 'Invite'} ${valid.length} people to ${workspaceName}?`,
      message: (
        <div className="space-y-2">
          <ul aria-label="Addresses to send" className="space-y-0.5">
            {valid.slice(0, CONFIRM_ADDRESSES).map((address) => (
              <li key={address} className="font-semibold text-fg [overflow-wrap:anywhere]">
                {address}
              </li>
            ))}
            {valid.length > CONFIRM_ADDRESSES && <li>and {plural(valid.length - CONFIRM_ADDRESSES, 'other', 'others')}</li>}
          </ul>
          <p>
            {canProvision
              ? 'New addresses get a Member account and an activation e-mail (or one-time details for you to share). Anyone who already has an account gets an invitation to accept instead.'
              : 'Each gets an invitation to join as a Member. People who already have an account see it in SmartConnect; new people create their account from the link first.'}
          </p>
          {/* SECURITY EXCEPTION — temporary unverified sign-up (docs/SECURITY_TEMPORARY_UNVERIFIED_SIGNUP.md). */}
          <p>E-mail addresses are not verified at sign-up yet: when an address already has an account, make sure it is the person you mean.</p>
          {invalid.length > 0 && (
            <p className="text-danger [overflow-wrap:anywhere]">
              Not valid, so not sent: {invalid.join(', ')}
            </p>
          )}
        </div>
      ),
      confirmLabel: submitLabel,
    });
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    const outcomes: Outcome[] = [];
    for (const email of addresses) {
      if (!isEmail(email)) outcomes.push({ email, kind: 'invalid' });
      else outcomes.push(await addOne(email, single ? displayName.trim() || undefined : undefined));
    }
    setBusy(false);
    // One new account: the familiar one-time credentials dialog.
    if (outcomes.length === 1 && outcomes[0].kind === 'created') {
      onCreated(outcomes[0].result);
      return;
    }
    if (outcomes.some((o) => o.kind === 'created' || (o.kind === 'invited' && !o.duplicate))) onChanged();
    setResults(outcomes);
  };

  /** Back to the form with the addresses that did not go out, to correct or retry. */
  const retry = () => {
    if (!results) return;
    setRaw(results.filter((o) => o.kind === 'failed' || o.kind === 'invalid').map((o) => o.email).join(', '));
    setDisplayName('');
    setResults(null);
    setCopied(null);
  };

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      setCopied(null);
    }
  };

  const describe = (outcome: Outcome) => {
    switch (outcome.kind) {
      case 'created': {
        const delivery = outcome.result.delivery;
        if (delivery?.emailSent) return 'Account created — activation e-mail sent';
        if (delivery?.emailUnavailable) return "Account created — no e-mail was sent (e-mail delivery isn't configured)";
        if (delivery) return 'Account created — the activation e-mail could not be sent';
        return 'Account created — no e-mail was sent';
      }
      case 'invited':
        if (outcome.duplicate)
          return outcome.existingAccount ? `Already has an account — an invitation to ${workspaceName} is already pending` : `An invitation to ${workspaceName} is already pending`;
        if (outcome.existingAccount)
          return outcome.emailSent
            ? 'Already has an account — invitation sent by e-mail and in SmartConnect; they accept it there'
            : 'Already has an account — invitation created; they see it in SmartConnect and accept it there (no e-mail was sent)';
        return outcome.emailSent
          ? 'Invitation e-mailed — they create their account from the link, then join'
          : 'Invitation created — no e-mail was sent; share the invitation link';
      case 'member':
        return `Already a member of ${workspaceName}`;
      case 'pending':
        return 'Already has an account invitation awaiting activation — reissue it under Member activations if it expired';
      case 'invalid':
        return 'Not a valid e-mail address — not sent';
      case 'failed':
        return outcome.message;
    }
  };

  const action = (outcome: Outcome) => {
    if (outcome.kind === 'created' && !outcome.result.delivery?.emailSent) {
      const text = invitationText(outcome.result.credentials, `You've been added to SmartConnect as a member of ${workspaceName}.`);
      return (
        <Button size="sm" variant="secondary" icon={<Copy size={14} aria-hidden="true" />} onClick={() => void copy(outcome.email, text)} aria-label={`Copy activation details for ${outcome.email}`}>
          Copy activation details
        </Button>
      );
    }
    if (outcome.kind === 'invited' && !outcome.emailSent && outcome.inviteLink) {
      const link = outcome.inviteLink;
      return (
        <Button size="sm" variant="secondary" icon={<Copy size={14} aria-hidden="true" />} onClick={() => void copy(outcome.email, link)} aria-label={`Copy invitation link for ${outcome.email}`}>
          Copy invitation link
        </Button>
      );
    }
    return null;
  };

  const retriable = !!results?.some((o) => o.kind === 'failed' || o.kind === 'invalid');

  const body = results ? (
    <ul aria-label="Results" className="divide-y divide-line">
      {results.map((outcome) => (
        <li key={outcome.email} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="font-semibold text-fg break-all">{outcome.email}</div>
            <div className={`text-sm ${outcome.kind === 'invalid' || outcome.kind === 'failed' ? 'text-danger' : 'text-fg-muted'}`}>{describe(outcome)}</div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {action(outcome)}
            {copied === outcome.email && <span className="text-xs font-semibold text-success">Copied.</span>}
          </div>
        </li>
      ))}
    </ul>
  ) : (
    <form id="add-team-member-form" onSubmit={submit} className="space-y-4" noValidate>
      {error && <p role="alert" className="text-sm text-danger bg-danger-soft rounded-lg px-3 py-2">{error}</p>}
      <Field
        label="E-mail addresses"
        hint={canProvision ? "One or more, separated by commas, spaces or new lines. Each address becomes that person's login." : 'One or more, separated by commas, spaces or new lines.'}
      >
        <TextArea
          autoComplete="off"
          autoFocus={autoFocus}
          rows={3}
          value={raw}
          onChange={(e) => {
            setRaw(e.target.value);
            setError(null);
          }}
          placeholder="mia@company.com, sam@company.com"
        />
      </Field>
      {canProvision && single && (
        <Field label="Display name (optional)">
          <TextInput autoComplete="off" maxLength={80} value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Mia Chen" />
        </Field>
      )}
      {/* T.36: shown, never sent — people added or invited here always join as Members. */}
      <Field
        label="Role"
        hint={canProvision ? 'New people join as Members. Workspace admins must be Team Leads, who are created by the Company Admin.' : 'Invited people join as Members.'}
      >
        <TextInput value="Member" readOnly aria-readonly="true" tabIndex={-1} className="bg-surface-secondary text-fg-muted" />
      </Field>
    </form>
  );

  const footer = results ? (
    <>
      {retriable && (
        <Button variant="secondary" onClick={retry}>
          Retry failed addresses
        </Button>
      )}
      <Button onClick={onClose}>Done</Button>
    </>
  ) : (
    <>
      <Button variant="secondary" onClick={onClose}>
        Cancel
      </Button>
      <Button
        type="submit"
        form="add-team-member-form"
        loading={busy}
        disabled={addresses.length === 0}
        icon={canProvision ? <UserPlus size={15} aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
      >
        {submitLabel}
      </Button>
    </>
  );

  const subtitle = results
    ? `Results for ${workspaceName}. Activation details and invitation links are shown only here — copy any you still need to share.`
    : canProvision
      ? `New people get a Member account for ${workspaceName}: a single-use activation link and temporary password, e-mailed to them when this server can send e-mail and shown to you to share. People who already have an account get an invitation to accept.`
      : `Invite people to ${workspaceName} by e-mail. People who already have an account get an invitation in SmartConnect; new people get a link to create their account, then join.`;

  return { subtitle, body, footer };
};
