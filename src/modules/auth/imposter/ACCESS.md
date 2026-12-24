# Team Imposter access

An Imposter tab acts for one active team. The administrator remains the signed-in person. Opening the tab never adds a team member or signs in as an existing member. **Changes are real.** The API and database selected by the running apps determine where they land.

## What you cannot do in the Team tab

| Area | Unavailable actions | What still works |
| --- | --- | --- |
| Personal account | Open Edit Account Settings, change a person's name, email, phone, avatar or password, update personal preferences, accept policies for a member, or switch logins in the tab. | Edit the team's own contact details, images, biography and benefits in **Team Profile**. Exit ends this Imposter session only. |
| Account tools | List, issue or revoke API keys. Open the Support page, create a ticket, read its thread or send a ticket reply. | Team conversations with athletes and representatives follow the normal messaging rules. |
| Payments | View receipts or billing data, change a payment method or subscription, or perform payment operations with the session. | Use the ordinary Admin billing tools with their own permissions. |
| Administration | Change Admin roles or grants, view Imposter History, start another session from this tab, manage other teams, or act as an athlete, agent or individual team member. | Launch another team from Admin in a separate tab. The current tab can extend in its last five minutes or exit. |
| Team lifecycle | Create, claim, delete, activate or deactivate a team, change its test status, replace its member list through a profile save, or change claim tokens. | **Team Profile → User Management** can invite and remove members. An invite can send email. Removing a member can revoke their access. |
| Recruiting | Act on another team's private inbox, searches, reports, jobs, applicants, events or registrations. Apply or withdraw as a candidate, register or cancel as an attendee, or permanently delete a job with the Team session. | Review athletes, public scout reports and favorites. Manage team jobs, archive jobs, handle applicants and notes, manage events and update registrant status. |
| Reports and scheduling | Rewrite generated report contents, create a report directly or run the global scheduler. | Edit the team's saved searches, trigger one saved search, manually mark a report viewed or unviewed, or delete it. |
| Feed | Edit or delete a post or activity owned by a different profile. Edit or delete another member's comment even when they posted for this team. | Read shared content, publish team posts, comment, react, share and flag comments where the feature permits it. |

**Existing test-team restrictions still apply.** Test teams cannot use messaging or create events. Their Interest Inbox is read-only, so dismissal and starting conversations are unavailable. These checks live in the features and also affect ordinary test-team sessions.

## What browsing changes

| Action | Result |
| --- | --- |
| Open a conversation, a new interest or a search report | The Team UI skips the usual read or viewed update. The API also ignores message receipts and interest view calls. Reports retain a separate manual viewed toggle. |
| View an athlete, professional, job or feed post | The usual profile, job or post view tracking is suppressed. Sponsor impression and click telemetry is outside the allowed API set. |
| Connect to the portal | The support connection does not advertise team presence. It cannot join arbitrary socket rooms or use the legacy socket message relay. Sending a message through the normal Team conversation API is available. |
| Browse the notification list | Listing notifications does not open them. **Clicking an item can mark it read.** Mark all Read updates unread notifications addressed to this team. |
| Send a message, dismiss interest, change a favorite, upload a file or save edits | The normal action takes effect and can have external consequences. The session is not a preview. |

The feed has mixed attribution. [Reactions and shares](../../feed/services/PostInteraction.service.ts) use the signed-in administrator's user ID. [Comment edits and deletions](../../feed/handlers/CommentInteraction.handler.ts) also require the original user's ID. Do not assume an interaction represents an individual member or that the administrator can edit everything a member authored.

[Admin history](./sessions.ts) shows sessions, extensions, outcomes and recorded write actions. It is separate from team-facing activity. Ordinary reads, suppressed tracking calls and requests rejected before dispatch do not create action entries. Profile edits commit with their audit entry. Other accepted writes record intent before dispatch and finalize the outcome when the response closes.

## How the API decides

1. [Session resolution](./sessions.ts) verifies the credential, expiration, actor, current launch grant and active team. [Request middleware](./access.ts) supplies the real user ID, one team profile reference, the team role and `teams.members`. The administrator's ordinary permissions stay in Admin.
2. [Express routing](./policy.ts) dispatches a Team operation to the same endpoint for a support tab and an ordinary client. An Imposter request that falls through the Team router stops with 403 before ordinary-only handlers run. No second list of URLs is involved.
3. Feature services restrict the requested resources. A missing or out-of-scope record can return 404 or 403. Session expiry or revocation returns 401. The Team app also hides personal account pages.
4. [Write auditing](./audit.ts) runs after route guards and before the final handler. It uses the matched route for the audit label and omits submitted values while retaining field names. A failure inside the handler can appear as a failed action. Profile edits use a single transaction for the update and its audit entry. Extension and exit are session events.

## Adding a Team feature

Declare the operation **once**, in its feature router. Use the existing `team` group where available. For a new authenticated feature router, follow this pattern.

```ts
const router = express.Router();
router.use(AuthMiddleware.protect);
const team = teamRoutes(router);

team.get('/:id', service.getResource);
team.patch('/:id', service.validateChanges, service.updateResource);
team.post('/:id/view', passive, service.recordView);

router.delete('/:id', requireAdministrator, service.removeResource);
```

- Mount a new Team-aware child router once with `team.use('/feature', featureRouter)`. Use `team.use` for routing, and the verb methods for actions. Keep personal, billing and Admin-only routers on `router.use`.
- Place common authentication and other shared middleware before `teamRoutes(router)`. It mounts a child router at that position. Middleware added to the parent afterward only runs on fallback. In mixed public/private routers, include authentication on each protected Team route.
- The group controls eligibility for Imposter. Ordinary authentication and feature authorization still apply. A route registered with `router` after the group is unavailable to an Imposter session, even if another verb on the same URL is shared.
- Use the authenticated team context for ownership. For a private record, include both its ID and its team in the database predicate. On creation set ownership on the server. During updates keep ownership fields out of user-editable data. Scope any referenced parent record as well.
- For generic CRUD handlers, [resourceScope](../../../utils/baseCRUD.ts) adds a per-request predicate to lists, detail reads, updates and deletes. Use ObjectIds in aggregation filters. Declare `scopedFilters` for user-selectable display filters. Custom handlers must apply their own predicates. Keep per-request values off shared service instances.
- Put validation and permission guards before the final write handler. Use `passive` for background tracking that should succeed without writing in support mode. Keep the normal write path for intentional actions such as manually changing a report's viewed flag.

### Examples in this codebase

| Feature | Enforcement |
| --- | --- |
| [Team profile](../../profiles/team/service/TeamService.ts) | Both API aliases share the same router. Matching the selected team protects profile reads, edits, invitations and removals. Profile saves exclude membership and lifecycle fields. |
| [Saved searches](../../search-preferences/services/SearchPreference.service.ts) and [report generation](../../search-preferences/services/SchedulerService.ts) | Search owner type and owner ID come from the session. The manual trigger uses the same scope for the preference lookup and the last-run update. |
| [Notifications](../../notification/services/NCRUDService.ts) and [reports](../../search-preferences/services/ReportService.ts) | Restrict recipients or owners and narrow status updates to the permitted opened flag. |
| [Job listings](../../jobs/services/JobPostService.ts) | The team list handler explicitly selects team-owned jobs. Job edits and archives use the existing ownership checks and team-scoped writes. |
| [Event registrations](../../feed/services/EventRegistration.service.ts) | Organizer reads check the parent event. Status changes match the registrant within the selected team's event. |
| [Feed comments](../../feed/services/CommentInteraction.service.ts) | Support comments use the session team ID and name. Editing and removal require the original author, team and post. |

### Verification checklist

Use two test teams and an ordinary member. Check the same feature through member and Imposter sessions, including a new verb available only to ordinary users. Verify other-team records stay inaccessible even with a conflicting list filter. Confirm passive actions leave state untouched, deliberate writes produce one audit entry, and an ended session cannot continue. See the [rollout guide](./README.md) for local setup.
