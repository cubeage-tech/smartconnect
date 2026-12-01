# Security exception: temporary unverified sign-up

| | |
|---|---|
| **Status** | **OPEN — acknowledged temporary P1 security risk.** Not resolved while unverified sign-up is enabled. |
| **Approved** | Product owner, 2026-12-01 ("Option C": keep unverified sign-up for now; no e-mail-code verification and no `emailVerified` migration in this change). |
| **Code markers** | `TODO(SECURITY EXCEPTION — temporary unverified sign-up)` in `backend/modules/auth/auth.routes.ts` (the `/signup` route) and `backend/modules/auth/auth.service.ts` (`signup`). Safeguard: `answerableInApp` in `backend/modules/invitations/invitations.service.ts`. |
| **Tests** | `backend/tests/unverified-signup-safeguards.test.ts` |

## 1. Temporary policy

`POST /api/auth/signup` (the sign-up form, `AuthForm.tsx`) creates an active, signed-in account for any e-mail address **without proving that the person owns it**. The verified path (`/signup-request` + `/verify-otp`, an e-mailed code) exists and works, but it is not the active path. Unverified sign-up was turned on because production e-mail delivery was unreliable. It stays on for now by product-owner decision.

**Until this exception is removed, the e-mail address on an account is a claim, not a verified identity.** No code may grant access, privileges or trust on the strength of an account's e-mail address alone.

## 2. The exact risk

- Anyone can register an e-mail address they do not own, for example `ceo@customer.com`, and use the app as that address.
- **Impersonation and identity confusion.** Other people see an account whose e-mail address suggests a person it does not belong to. That includes managers searching for people to invite.
- **Invitation takeover.** Workspace invitations are addressed to an e-mail address. An account whose (unverified) address matches an invitation can accept it in the app, which grants workspace membership (MEMBER, plus the workspace's General channel). An attacker who controls a matching account can therefore join a workspace meant for someone else.
- **Squatting.** Registering an address first blocks its real owner from signing up with it. The owner then needs an administrator's help.
- **Consequence:** unauthorized workspace access (messages, files and members visible to a MEMBER), and confusion about who someone is.

**Severity: P1 (high), acknowledged and temporary.** It is not P0: no privilege above MEMBER is granted by an e-mail match, and the safeguards below close the most direct variant. It must not be treated as resolved.

## 3. Affected workflows

| Workflow | Where | How the e-mail claim is used |
|---|---|---|
| Public sign-up | `auth.routes.ts` `/signup` → `auth.service.ts` `signup` | Creates the claim. Nothing is verified. |
| Workspace invitation by e-mail, or Add members for an existing account | `invitations.service.ts` `createInvitationForAddress` (+ `members.service.ts`) | The invitation is addressed to the e-mail or login. An existing account with that address is told about it in the app (`existingAccount: true` to the inviter). |
| In-app invitations (Activity → Invitations, the pending list) | `listReceivedInvitations`, `listInvitationNotifications`, `acceptReceivedInvitation`, `declineReceivedInvitation` | Matched to the account **by e-mail only** (no token). |
| Invitation link | `acceptInvitation` (`/api/invitations/accept/:token`), `declineInvitationByToken`, sign-up with `inviteToken` (`acceptInvitationForNewAccount`) | Needs the link's token **and** a matching e-mail. |
| Promote an existing account to Team Lead | `TeamManagement.tsx` → team-lead promotion (Company Admin only) | The admin types an address. The matching existing account is offered for promotion. |
| People and member discovery | `users.service.ts`, member discovery | Accounts are shown under the names their owners chose. Other accounts' e-mail addresses are not exposed. |

## 4. Protections that already existed (inspected in the code)

- Invitations are bound to one address. Matching is exact and case-insensitive. A wrong account gets 403 or 404, and ids reveal nothing about other people's invitations.
- Invitation tokens are random, single-use (an atomic status flip), expire after their lifetime, can be revoked, and are never listed to invitees. The link goes only to the inviter, and to the invited address when e-mail delivery is configured.
- The inviter must still be allowed to invite when the invitation is accepted.
- Acceptance grants **MEMBER only** (+ General). Sign-up ignores any role, tier or status in the request.
- One account per e-mail address (a case-insensitive unique index). Per-address sign-up lock. Per-IP sign-up rate limit.
- Addresses never change on an existing account: there is no e-mail-change endpoint, so an account's creation time is when its address was claimed.
- Team Lead promotion is restricted to the Company Admin, who is shown the existing account's name before promoting it.

## 5. Safeguards implemented now (no migration, sign-up unchanged)

1. **Invitations sent before an account existed cannot be claimed in the app.** (`answerableInApp` in `invitations.service.ts`.) If someone registers an invited address *after* the invitation went out, that account:
   - does not see the invitation in the pending list or in Activity → Invitations;
   - cannot accept or decline it by id (404; nothing is confirmed);
   - **can** still accept it with the invitation link, or by signing up through the link. The link's token proves the invitation was delivered to, or shared with, that person.

   *Assumption:* `User.createdAt` and `Invitation.createdAt` are written consistently, in UTC. That is how the application (Prisma) writes them, and no application code or migration inserts users with raw SQL. A row inserted by hand with the column default in a non-UTC database session would look hours newer than it is, and would hide invitations sent in those hours. The E2E helper writes UTC for this reason. Verify `SHOW timezone` on production (expected: UTC/GMT) before relying on hand-inserted accounts.

   This closes the most direct takeover: an attacker who has not received the link can no longer race the real recipient by registering the address. **Legitimate workflows are unchanged.** Accounts that already existed when they were invited (the inviter was told "already has an account") still answer in the app. New people still join through the link. The only change: someone who ignores the link and signs up separately afterwards accepts through the link instead of the in-app list. The inviter's link notice now says so.
2. **Inviters are told that e-mail addresses are unverified.** When an invited address already has an account, the link notice and confirmation say: *"SmartConnect does not verify e-mail addresses at sign-up yet, so make sure this account really belongs to the person you mean (for example, ask them) before they join."* The same caution appears in the Add members dialog and in the Company Admin's "make this existing account a Team Lead" step. (`InvitationLinkNotice.tsx` `UNVERIFIED_EMAIL_CAUTION`, `InviteMemberModal.tsx`, `InvitationsPanel.tsx`, `useNewPeopleInvites.tsx`, `TeamManagement.tsx`.)
3. **The audit trail distinguishes identity claims.** (`lib/auditLog.ts`; details never contain the e-mail address.)
   - `SIGNUP_UNVERIFIED_EMAIL`: an account created by the direct sign-up ("e-mail address NOT verified (temporary policy)").
   - `SIGNUP_VERIFIED_EMAIL`: an account created through the e-mailed-code path.
   - `ACCEPT_INVITATION`: how an invitation was accepted, either "through its invitation link" (proof of possession) or "in the app (account e-mail match; the account existed when it was invited)".

## 6. Remaining exposure (not fixed)

- **Pre-registration squatting.** Someone who registers an address *before* it is invited has an account that "already existed". If a manager then invites that address, the squatter sees the invitation in the app and can accept it. The only defence is the inviter's caution text and the account name shown to the inviter. Closing this needs a per-account verification state (see §8).
- **Impersonation by name and address** in people lists and conversations is unchanged.
- **Privileged grants to existing accounts**, such as making an account a workspace admin or a Team Lead or transferring channel ownership, are not gated on e-mail ownership. They are protected only by the acting manager's judgement and the shown account name.
- **Blocking the real owner.** A squatted address prevents its owner from signing up. An administrator has to remove or rename the squatting account.
- Accounts created before 2026-12-01 have no identity-claim audit record. The audit trail is evidence, not an authorization source.

## 7. Safeguards investigated but not implemented (would need a migration, verification infrastructure, or would break workflows)

| Idea | Finding |
|---|---|
| Require the invitation token for **every** in-app acceptance | This would break the designed flows: Add members for existing accounts, servers without e-mail delivery, and logins that are not e-mail addresses. The token is required only where the account post-dates the invitation (§5.1). |
| Block unverified accounts from claiming any e-mail-addressed invitation | There is no reliable per-account "verified" state without a column. Treating every account as unverified would block every existing user. |
| Extra verification for sensitive ownership or privilege changes | This needs a way to verify the *target's* e-mail (an e-mailed code, so dependent on e-mail delivery) or a stored verified flag. Re-authenticating the acting admin does not prove the target's identity. |
| "Unverified" badge on each account | Same issue: no stored state. Only the audit trail exists, and only from 2026-12-01. |

## 8. Recommended permanent solution

1. Make sure production e-mail delivery is reliable (Brevo, already integrated).
2. Make the verified path the sign-up: `/signup-request` + `/verify-otp` (already implemented and tested), or require verification before an account can accept anything.
3. Add `User.emailVerifiedAt` (a reviewed migration). Set it on verified sign-up, on completed password resets (the link went to the address), and on acceptance through an invitation link.
4. With that flag in place:
   - in-app invitation acceptance requires a verified address (otherwise, use the link);
   - privileged grants (workspace or organization admin, Team Lead, channel ownership transfer) require a verified target;
   - accounts show "e-mail not verified" to managers and admins;
   - existing unverified accounts verify on their next sign-in, or by password reset.
5. Keep `answerableInApp` (§5.1) as defence in depth.

## 9. Condition for removing this exception

Remove this exception (and the `TODO(SECURITY EXCEPTION …)` markers) only when **all** of the following hold:

- no public path creates an account without proving ownership of its e-mail address. `/signup` is removed, or requires a verified code;
- existing unverified accounts are either verified or excluded from e-mail-based trust (invitations, privileged grants);
- `backend/tests/unverified-signup-safeguards.test.ts` is updated to assert the verified behaviour.

Until then, the e-mail ownership risk is **open**.
