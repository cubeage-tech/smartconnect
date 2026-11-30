import { Check, Search, Send, Users } from 'lucide-react';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { errorMessage, workspacesApi } from '../../lib/api';
import type { BulkInvitationResult, MemberCandidate } from '../../lib/api/workspaces';
import { Badge, Button, EmptyState, ErrorState, Spinner, TextInput } from '../ui';
import { Avatar } from '../ui/Avatar';
import type { ConfirmOptions } from '../ui/ConfirmDialog';

type Outcome = BulkInvitationResult['results'][number];

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One line for the manager after sending: what went out, what was already pending, what failed. */
const summaryText = ({ summary }: BulkInvitationResult) =>
  [
    summary.invited ? `${plural(summary.invited, 'invitation', 'invitations')} sent.` : null,
    summary.pending ? `${plural(summary.pending, 'person was', 'people were')} already invited.` : null,
    summary.member ? `${plural(summary.member, 'person is', 'people are')} already a member.` : null,
    summary.failed ? `${plural(summary.failed, 'invitation', 'invitations')} could not be sent — see below.` : null,
  ]
    .filter(Boolean)
    .join(' ');

/** At most this many names in the confirmation; the rest are counted. */
const CONFIRM_NAMES = 6;

/**
 * Add members → Existing users: a workspace manager browses or searches the
 * people registered in SmartConnect, ticks the ones to invite, confirms, and
 * the invitations go out in one request (POST /members { userIds }). Nobody
 * joins behind their back: each accepts (or declines) in SmartConnect and only
 * then becomes a MEMBER of this workspace.
 *
 * The list marks who is already a member and who already has a pending
 * invitation (neither can be selected). Each person gets their own outcome;
 * one failing never stops the others, and failures stay selected to retry.
 * The server re-checks the manager's rights and every rule (active accounts,
 * no duplicates, nobody twice).
 *
 * The list loads the first time the tab is shown.
 */
export const useExistingUsersInvites = ({
  workspaceId,
  workspaceName,
  active,
  autoFocus,
  confirm,
  onClose,
  onInvited,
}: {
  workspaceId: string;
  workspaceName: string;
  /** This tab is the one shown. */
  active: boolean;
  /** Put the cursor in the search box (only when the dialog opens on this tab). */
  autoFocus: boolean;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  onClose: () => void;
  onInvited: () => void;
}): { subtitle: string; body: ReactNode; footer: ReactNode } => {
  const [started, setStarted] = useState(active);
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<MemberCandidate[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<string, MemberCandidate>>(new Map());
  const [sending, setSending] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [summary, setSummary] = useState<string | null>(null);
  // Bumped by "Try again" to reload the first page after a failure.
  const [attempt, setAttempt] = useState(0);
  const ticket = useRef(0);

  useEffect(() => {
    if (active) setStarted(true);
  }, [active]);

  // The first page: everyone (browse) at once, or the matches 250 ms after typing stops.
  useEffect(() => {
    if (!started) return;
    const q = query.trim();
    const mine = ++ticket.current;
    setLoading(true);
    const timer = setTimeout(
      () => {
        workspacesApi
          .searchMemberCandidates(workspaceId, q)
          .then((res) => {
            if (mine !== ticket.current) return;
            setPeople(Array.isArray(res?.users) ? res.users : []);
            setNextCursor(res?.nextCursor ?? null);
            setError(null);
          })
          .catch((err) => {
            if (mine !== ticket.current) return;
            // Never leave the previous query's results under a search that failed.
            setPeople([]);
            setNextCursor(null);
            setError(errorMessage(err, 'Could not load people.'));
          })
          .finally(() => mine === ticket.current && setLoading(false));
      },
      q ? 250 : 0
    );
    return () => clearTimeout(timer);
  }, [query, workspaceId, started, attempt]);

  const loadMore = async () => {
    if (!nextCursor) return;
    const mine = ticket.current;
    setLoadingMore(true);
    try {
      const res = await workspacesApi.searchMemberCandidates(workspaceId, query.trim(), nextCursor);
      if (mine !== ticket.current) return;
      const more = Array.isArray(res?.users) ? res.users : [];
      setPeople((prev) => [...prev, ...more.filter((u) => !prev.some((p) => p.id === u.id))]);
      setNextCursor(res?.nextCursor ?? null);
    } catch (err) {
      setError(errorMessage(err, 'Could not load more people.'));
    } finally {
      setLoadingMore(false);
    }
  };

  const toggle = (person: MemberCandidate) =>
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(person.id)) next.delete(person.id);
      else next.set(person.id, person);
      return next;
    });

  const count = selected.size;
  const sendLabel = count > 0 ? `Send ${plural(count, 'invitation', 'invitations')}` : 'Send invitations';

  const send = async () => {
    if (count === 0 || sending) return;
    const names = [...selected.values()].map((p) => p.displayName || p.username);
    const confirmed = await confirm({
      title: count === 1 ? `Invite ${names[0]} to ${workspaceName}?` : `Invite ${count} people to ${workspaceName}?`,
      message: (
        <div className="space-y-2">
          <ul aria-label="Invitations to send" className="space-y-0.5">
            {names.slice(0, CONFIRM_NAMES).map((name, i) => (
              <li key={i} className="font-semibold text-fg [overflow-wrap:anywhere]">
                {name}
              </li>
            ))}
            {names.length > CONFIRM_NAMES && <li>and {plural(names.length - CONFIRM_NAMES, 'other', 'others')}</li>}
          </ul>
          <p>Each gets an invitation in SmartConnect and joins as a Member only after accepting it.</p>
        </div>
      ),
      confirmLabel: sendLabel,
    });
    if (!confirmed) return;
    setSending(true);
    setSummary(null);
    setError(null);
    try {
      const result = await workspacesApi.inviteRegisteredUsers(workspaceId, [...selected.keys()]);
      const byId = Object.fromEntries(result.results.map((r) => [r.userId, r]));
      setOutcomes((prev) => ({ ...prev, ...byId }));
      // Invited (or already pending) people are now "Invitation pending"; failures stay selected to retry.
      setPeople((prev) =>
        prev.map((p) =>
          byId[p.id]?.outcome === 'invited' || byId[p.id]?.outcome === 'pending'
            ? { ...p, invitationPending: true }
            : byId[p.id]?.outcome === 'member'
              ? { ...p, isMember: true }
              : p
        )
      );
      setSelected((prev) => new Map([...prev].filter(([id]) => !['invited', 'pending', 'member'].includes(byId[id]?.outcome ?? ''))));
      setSummary(summaryText(result));
      if (result.summary.invited > 0) onInvited();
    } catch (err) {
      setError(errorMessage(err, 'Could not send the invitations.'));
    } finally {
      setSending(false);
    }
  };

  const browsing = !query.trim();

  const body = (
    <div className="space-y-3">
      <label className="relative block">
        <span className="sr-only">Search people</span>
        <Search size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle" />
        <TextInput type="search" autoFocus={autoFocus} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, username or full e-mail" className="pl-9" />
      </label>
      <p className="text-xs text-fg-subtle" aria-live="polite">
        {count > 0 ? `${count} selected` : browsing ? 'People registered in SmartConnect. Tick everyone you want to invite.' : 'Matching people.'}
      </p>
      {summary && (
        <p role="status" className="flex items-start gap-2 rounded-lg bg-success-soft px-3 py-2 text-sm text-fg">
          <Check size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-success" />
          {summary}
        </p>
      )}
      {/* A failed first load is an error with a retry — never "No one found", which would
          wrongly say nobody is registered. A failed "Load more" keeps the list and says so. */}
      {error && people.length > 0 && <p role="alert" className="text-sm text-danger">{error}</p>}
      {loading && people.length === 0 ? (
        <div className="flex justify-center py-6">
          <Spinner label={browsing ? 'Loading people' : 'Searching'} />
        </div>
      ) : error && people.length === 0 ? (
        <ErrorState title="Couldn't load people" message={error} onRetry={() => setAttempt((n) => n + 1)} />
      ) : people.length === 0 ? (
        <EmptyState
          icon={<Users size={24} aria-hidden="true" />}
          title="No one found"
          description={browsing ? 'Nobody else has an active account yet — invite them by e-mail under Invite new people.' : 'Try another name or username, or their full e-mail address.'}
        />
      ) : (
        <ul aria-label="Registered people" aria-busy={loading || undefined} className="divide-y divide-line border border-line rounded-xl overflow-hidden">
          {people.map((person) => {
            const name = person.displayName || person.username;
            const outcome = outcomes[person.id];
            const unavailable = person.isMember || person.invitationPending;
            const failed = outcome && !['invited', 'pending', 'member'].includes(outcome.outcome) ? outcome.message || 'Could not invite this person.' : null;
            return (
              <li key={person.id} className="bg-surface">
                <label className={`flex min-h-14 items-center gap-3 px-3 py-2 ${unavailable ? 'cursor-default' : 'cursor-pointer hover:bg-surface-secondary'}`}>
                  <input
                    type="checkbox"
                    checked={selected.has(person.id)}
                    disabled={unavailable || sending}
                    onChange={() => toggle(person)}
                    aria-label={`Invite ${name} (@${person.username})`}
                    className="h-5 w-5 shrink-0 accent-brand disabled:opacity-40"
                  />
                  {/* QA L8 / L9: the shared avatar (their photo, or initials and colour by person). */}
                  <Avatar name={name} userId={person.id} avatarId={person.avatarId} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-fg">{name}</span>
                    <span className="block truncate text-xs text-fg-subtle">@{person.username}</span>
                    {failed && (
                      <span role="alert" className="mt-0.5 block text-xs text-danger">
                        {failed}
                      </span>
                    )}
                  </span>
                  {person.isMember ? (
                    <Badge>Already a member</Badge>
                  ) : person.invitationPending ? (
                    <Badge tone="warning">{outcome?.outcome === 'invited' ? 'Invitation sent' : 'Invitation pending'}</Badge>
                  ) : null}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {nextCursor && people.length > 0 && (
        <div className="flex justify-center">
          <Button variant="secondary" size="sm" loading={loadingMore} onClick={loadMore}>
            Show more people
          </Button>
        </div>
      )}
    </div>
  );

  const footer = (
    <>
      <Button variant="secondary" onClick={onClose}>
        Close
      </Button>
      <Button onClick={send} disabled={count === 0} loading={sending} icon={<Send size={16} aria-hidden="true" />}>
        {sendLabel}
      </Button>
    </>
  );

  return {
    subtitle: `Invite registered colleagues to ${workspaceName}. They join when they accept the invitation in SmartConnect.`,
    body,
    footer,
  };
};
