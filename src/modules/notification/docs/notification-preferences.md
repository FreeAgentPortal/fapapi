# Player notification preferences

The portal bell and device push are independent. Choices apply to new events for the signed-in account. Topic changes preserve bell history, device registrations and account-wide consent. Device delivery still requires a registered device, permission, a valid player profile and an enabled push service.

## Event inventory and defaults

All supported topic switches default to on for new and existing accounts. Each saved opt-out takes precedence for that topic and channel. No migration is needed.

| Category | Topic | Event types | Bell | Device |
| --- | --- | --- | --- | --- |
| Conversations | Messages | `message` | On, including unread reminders | On for new eligible messages |
| Conversations | Support replies | `support` | On | On |
| Your posts | Comments | `post.comment` | On | On |
| Your posts | Reactions | `post.reaction` | On | On |
| Your career | Scouting | `scout_review`, `scout_report` | On | On for feedback and approved reports |
| Your career | Views | `profile.view.recorded`, `athlete.view.recorded`, `athlete.contact.viewed` | On | On |
| Your career | Representation | `agent.representation.invited`, `agent.athlete-profile.updated`, `agent.athlete-resume.updated` | On | On |
| Your career | Profile | `profile.completion`, `athlete.profilePopulated`, `athlete.espnImportFailed` | On | On |
| Portal | Announcements | `system.alert` | On | On |
| Required | Payments and cancellation | `payment`, `billing` | Always | Failed payments use the mandatory `account` push |
| Required | Password changes | `user.passwordUpdated` | Always | Unavailable |

Feed notifications cover new comments and new reactions on public athlete posts. Editing a reaction, interacting with your own post and support impersonation do not generate these alerts. Feed links use the activity ID.

Other audiences have separate events. Admin registrations and claims (`user_registered`, `claim.created`), team interest (`athlete.interest.expressed`), saved searches (`search.report`) and generic membership confirmations (`system`) stay outside the player controls. Billing, verification, password recovery and security messages remain outside the optional topic controls.

## Optional email and SMS

Both channels support three topics. Other topics omit the contact fields.

| Topic | Existing delivery |
| --- | --- |
| `messages` | New conversations and scheduled unread reminders |
| `views` | Profile view milestones |
| `profile` | Profile completion reminders and successful ESPN imports |

Existing sends continue by default where the account permits them. Email respects both `email` and `accountNotificationEmail`. SMS requires affirmative consent. An explicit false in `sms`, `accountNotificationSMS` or `smsNotifications` blocks optional texts. Only the existing import flow accepts standalone `sms: true` without `accountNotificationSMS: true`. Topic switches never grant account consent. No per-message or per-view contact alerts are introduced.

Call `deliverContacts(user, topic, { email, sms })` with lazy provider callbacks and await the independent promises. Jobs managing their own reservations can call `contactDelivery` before sending. Recheck eligibility before committing a milestone delivery. Keep provider throttles and recipient checks in place.

## Click destinations

[The player path builder](../utils/playerNotificationPath.ts) supplies the authenticated player inbox and device push. Supply the conversation ID alongside a message ID. Comments and support replies use a deduplication key containing the occurrence ID. A page-scoped lookup resolves existing incoming messages for the signed-in athlete. Missing IDs fall back to the parent page. Bell announcements open their owned notification record. Device announcements open their own signed-in receipt.

## API and delivery

- Authenticated `GET /api/v1/notification/preferences` returns the ordered topic list with resolved channel values. Each topic has separate boolean values for the bell and registered devices. Supported contact topics also include `contactLabel`, `email` and `sms`.
- `PATCH /api/v1/notification/preferences` accepts an array of changes, for example `[{"topic":"reactions","channel":"bell","enabled":true}]`. The server validates the full batch and updates only those fields. The bearer identity determines the owner. Required events are absent from the writable catalog.
- The preferences document uses the user ID as its primary key. No existing accounts need backfilling. Only overrides are stored. Device preferences apply across that user's registered player devices.
- Muted message and profile-completion reminders keep a read, content-free timestamp for existing daily and weekly email/SMS checks. Bell queries exclude these records before pagination. Normal notification expiry applies.
- Device tests are explicit actions and ignore topic choices. The [push setup guide](web-push.md) covers registration and staging checks.

## Adding a player notification

Use `deliverNotification` from [NotificationDelivery.service.ts](../services/NotificationDelivery.service.ts) for a trusted event. The handler resolves the intended recipient and the specific occurrence. The service handles both channels independently, including when a user mutes their bell.

```ts
await deliverNotification({
  type: 'profile.view.recorded',
  userId: event.subjectOwnerUserId,
  athleteId: event.subjectProfileId,
  entityId: event.viewId,
  message: 'Someone viewed your profile.',
});
```

1. Map the event to a topic in [NotificationPreferences.service.ts](../services/NotificationPreferences.service.ts). Reuse a topic when the event fits an existing choice.
2. Add a generic lock-screen message and scope in [WebPush.service.ts](../services/WebPush.service.ts). TypeScript checks template coverage. Keep personal text in the signed-in experience. Add the destination to the player path builder and allowlist it in both `public/sw.js` and `notificationDestination.ts`.
3. Call the service with the authenticated account ID of the recipient. Athlete events also need the source athlete ID. Resume ownership is verified against the currently linked athlete. Supply a stable `eventId` for repeated activity on the same entity, such as the reply ID for a support ticket. Otherwise the service uses the bell deduplication key or entity ID. Contact views without a source event ID get a fresh occurrence per view.
4. Test device-only, bell-only, both and neither. Check replays, another profile and a removed device. Keep raw CRUD, test sends, team or staff inboxes and scheduled unread reminders separate from trusted player dispatch.

Announcements use a generic push and an authenticated detail link. The delivery receipt holds a copy for seven days, independent of the bell choice. The API checks the signed-in user, current player profile and expiry before returning the title and message. A device-only announcement never adds a bell item.
