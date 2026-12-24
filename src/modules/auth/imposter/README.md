# Imposter for team support

Release the API first, then Team, then Admin. Keep the grants below unassigned until the checks pass. Use a MongoDB deployment that supports transactions. Profile edits and their audit entries commit together.

See [Team actions and authorization](./ACCESS.md) for blocked actions, passive browsing behavior and the reasoning behind the API policy.

## Launch from Admin

Open **Teams**, search by team name or exact email, then choose **Imposter** beside **Manage**. You can also launch from the team's detail page. Both buttons require launch access and an active team. Unclaimed teams work without adding a member. Each launch opens a new tab and leaves the directory filters in place.

## Configure the portals

Build both portals with the same `NEXT_PUBLIC_API_ORIGIN` (origin only). The Admin build uses `NEXT_PUBLIC_TEAM_URL`, then `TEAMS_APP_URL`. Its defaults are `http://localhost:3001` for local Admin and `https://team.thefreeagentportal.com` elsewhere. Set the Team origin explicitly for staging.

The Admin login must have been issued after the API update. Sign in with a personal password. Older sessions and master-password sessions cannot start Imposter or read its history.

### Local development

When Admin uses the local API on port 5000, run the Auth app on port 3003 against that API as well. In `freeagentmono/apps/admin/.env.development.local`, set `NEXT_PUBLIC_AUTH_URL=http://localhost:3003/auth/login`. Restart Admin, sign out and sign in again through local Auth. A hosted login can return an older token that lacks login verification even when the password was correct.

The local API can connect to a remote database. Check its target before provisioning any owner permissions.

## Provision access

Use the existing Admin profile for each person. Do not add their user ID to the team. No role or wildcard grants either permission automatically.

- Give a verified platform owner with Admin access `imposter.teams` to launch sessions and `imposter.teams.history` to review them.
- For a support agent, use the `support` role with `teams.read` and `imposter.teams.history`. The support view is limited to the team directory and history. Leave launch access off.

The first owner needs an explicit grant from a trusted database operator. Verify the target database, Admin profile ID and linked auth user ID independently before applying the following in mongosh. It updates a single existing profile and preserves other permissions.

```js
const owner = {
  _id: ObjectId("<verified admin profile ID>"),
  user: ObjectId("<verified auth user ID>"),
  roles: { $in: ["admin", "developer"] }
}
db.admins.findOne(owner, { user: 1, roles: 1, permissions: 1 })
```

After confirming the identity, grant the two permissions and verify that exactly one profile matched.

```js
db.admins.updateOne(owner, {
  $addToSet: { permissions: { $each: ["imposter.teams", "imposter.teams.history"] } }
})
```

After bootstrap, an owner with the launch grant and ordinary Admin profile management access (for example, `users.roles`) can assign the explicit permissions under **Imposter Access** in the Admin profile editor. Refresh the Admin session after changes.

## Check before release

1. Use two active sample teams. Leave one without members. Launch one from a filtered directory and one from its team page. Verify the directory keeps the search and both banners survive refresh. Confirm the original Admin tab and an ordinary Team login remain unchanged.
2. Open unread messages, new interests, reports and athlete profiles. Confirm the original read states and profile views remain unchanged. Send a test message and edit one biography. Confirm the intended team is the sender and only that biography changes.
3. Review **Imposter History** on the selected team. Verify session times, actor, outcome and changed field names. Check the message content is absent. Verify a history-only account cannot launch a session and a normal team member cannot read the audit route.
4. Confirm the warning at 55 minutes. Extend one session and let the other expire. Exit the extended session. Neither ended session should accept requests or reconnect. Closing a tab alone leaves the session to expire at its deadline.

## Revoke or roll back

Remove `imposter.teams` from the relevant Admin profiles to stop launches. Removing it through Admin also revokes open sessions and pending codes. Direct database changes are checked on subsequent requests and socket revalidation. For rollback, revoke all active sessions and pending codes before restoring older builds. Preserve the audit collections and keep ordinary sign-in available. Master password retirement is a separate change.
