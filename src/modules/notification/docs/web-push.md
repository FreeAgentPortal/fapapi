# Player Web Push (v1)
The server feature flag defaults to off. Once enabled, registered player devices receive all eligible topics unless the user turns them off.

## Configure
Set these on the **API** only after a reviewed staging test:
- `WEB_PUSH_ENABLED=false` initially; set true only after validating the release.
- `WEB_PUSH_PUBLIC_KEY` and `WEB_PUSH_PRIVATE_KEY`: one stable VAPID key pair per environment. Generate locally using `npx web-push generate-vapid-keys` from this checkout; store the private key in an Azure secret/app setting, never frontend or source control.
- `WEB_PUSH_SUBJECT=mailto:support@freeagentportal.com` (use a valid monitored contact).

The public key is returned by the authenticated config endpoint. No frontend key/env is required. Feature activation explicitly creates unique indexes on the new PushDevice and PushDeliveryReceipt collections, not on existing collections. A mismatched/invalid key pair or missing settings leaves the capability disabled. Use separate test credentials and database; do not generate replacement production keys casually (existing subscriptions require re-enrolment).

## Routes
The [notification preferences and event inventory](notification-preferences.md) cover all nine player topics. Each supported channel defaults to on unless the user has saved an opt-out.

All paths under authenticated `/api/v1/notification`. Bearer-authenticated account owner only; no support impersonation or internal API key.
- GET `/push/config`: { enabled, publicKey, profileId }; v1 only active verified athlete-profile owners, excluding test athlete records.
- GET `/push/announcements/:id` returns the recipient’s announcement for a valid, unexpired delivery receipt.
- POST `/push/receipts/:id/opened` marks the exact linked bell item read for the signed-in user and athlete profile. Returns 204 for repeat taps, missing rows, expired receipts or an owner mismatch. Receipts expire after seven days. Device-only alerts, reminder markers and test pushes omit the acknowledgement ID.
- GET `/subscriptions`: current user's sanitized devices (id, installationId, bound profileId, display name, registration dates), no endpoint/key disclosure.
- POST `/subscriptions`: { installationId: UUIDv4, deviceName, subscription: PushSubscription JSON }. Idempotent upsert by owner, portal and installation; 12 atomic slots/account and globally unique endpoint; no silent endpoint ownership transfer.
- DELETE `/subscriptions/:id` or DELETE `/subscriptions` with { endpoint }: removes only the authenticated user's device, idempotent.
- POST `/test`: { deviceId }; one selected owned device, at most once/minute/device, plus per-account write limit. Accepted means provider acceptance, not proof it appeared on the device.

Failed payments remain mandatory. Generic lock-screen copy and allowlisted player paths. Devices belong to the authenticated user and a portal, with a server-resolved profile context. They are never owned by a profile. Profile-scoped player events additionally verify the current athlete owner/profile link; future Team fanout must resolve currently authorized members and their scopes before selecting Team-portal devices. Account events target only their auth user. Each event/device receives one atomic dedupe receipt (7-day TTL); transient errors are not automatically replayed. Expired endpoints (404/410) are removed. Remaining channels remain authoritative. Push service HTTPS destinations are restricted to known browser push-provider hosts, no redirects. Never log subscription URLs, keys, private VAPID key or provider response text.

## Staging acceptance
Use synthetic athlete and team identities in an isolated environment, not real athlete conversations. A synthetic test profile must be a normal privately seeded athlete account in staging (test-flagged athletes/teams are excluded from real alert delivery). Test push to a controlled subscribed device only, Android Chrome, iOS 16.4+ installed app, desktop Chrome/Edge, permission denied, device removal, explicit logout/account switch, invalid/expired endpoint, duplicate event, mismatched ownership, and account notification alongside existing channels. Verify test notification on screen. Do not enable in production until approved.

## Team expansion (design only; not enabled in v1)
- Auth account event → exact user → opted-in device(s) appropriate to its portal. Profile event → profile + event kind → currently authorized account recipients → scope-matching devices. Never guess whether a Notification.userTo ObjectId is a profile or a user.
- TeamModel.linkedUsers contains user and admin/member; invitation UI job titles are not granular backend permissions. Team recruiting inbox, interest and search-category alerts may go to active authorized linked members once policy is agreed; billing and staff management should remain admin-only. Reject test teams, inactive teams, disabled team alerts, inactive/pending-removal users, stale links and support/impersonation sessions. Resolve both current linkedUsers membership AND matching profileRefs.team, and verify event-category permission at send, never at registration only. A team-wide alert policy is not an individual's push consent.
- Device ownership stays with User. Add explicit Team-scoped grants per user/portal/context to support multiple memberships; a member chooses their own device and categories. On detach/demotion/switch, stop dispatch immediately even if a device record remains. Never register or revoke real employee subscriptions from support mode. Keep account and profile notification routing distinct, use a dedicated Team enable switch and the Team inbox route `/opportunities_hub/messages`.
- Current Conversation.handler.findMessageRecipients and TeamUnreadMessageAlertService include a linkedUsers OR profileRefs union; do not reuse that union for push authorization. SearchReportEvent.handler receives team profile ID as event.userId for Team searches. InterestEvents currently fans out linked users and checks alertsEnabled but needs active/test checks for push. TeamsEvents.handler invites a particular auth user, not whole-team fanout. Review existing notification CRUD/read authorization separately; push click must still authorize the actual page.
- Acceptance: 2 staff × 2 devices, mixed athlete/team origins for one login, member/admin category separation, revoked membership, stale profileRef, test team, disabled alerts, support-mode denial, duplicate event and role-specific safe deep links. Do not send reminders in addition to immediate push unless explicitly designed.
