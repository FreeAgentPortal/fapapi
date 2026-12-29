# FreeAgentPortal AI Agents

## Temporary single-account athlete preview

The player portal hides AI Agents unless the authenticated account has both `profileRefs.admin` and `profileRefs.athlete` and the API selects it for preview. Set `FAP_MCP_ATHLETE_PREVIEW_USER` on the API to your **user ID**. If omitted, a single ID in `FAP_MCP_OWNERS` is used. Multiple owners without an explicit tester leave the athlete preview closed. The preview ID is server-only. The admin portal continues to use its existing permissions.

Use the normal API settings below with the actual API and portal origins. Keep `FAP_MCP_PILOT` off and leave `FAP_MCP_PILOT_*` settings unset on production. That separate staging mode disables scheduled jobs and requires an isolated database. Pass `NEXT_PUBLIC_MCP_ENABLED=true` at player build time. The same flag enables the admin management screens at admin build time. Refresh the signed-in session after deploying the API and player changes. The owner still needs an eligible plan to connect an agent. Start with just **View outreach allowance**. Actions run against the environment you connect to.

When testing ends, revoke the test connection and set `FAP_MCP_ATHLETE_PREVIEW_USER=disabled` on all API workers to close the athlete preview. Removing the variable restores the single-owner fallback. There is no automatic public rollout.

For an isolated Codex connection, use the [staging pilot checklist](STAGING.md).

This module exposes Streamable HTTP MCP on the API host. Athlete and administrator connections are separate. A connection has one owner, one registered application and one profile. A verified scout role can add specific scouting operations to an admin connection. An application sharing credentials between assistants appears as one agent in history. Create a separate connection per independently managed agent.

## Annual agent authorization

Each athlete or administrator connection expires one calendar year after creation or explicit reauthorization. Dates use UTC, with February 29 moving to February 28. Existing connections without an expiry use their original creation date. No migration or new environment setting is required. Using an agent, refreshing a token, changing permissions or reactivating a suspended connection never extends the term.

After expiry, open **AI Agents → Connections → Reauthorize**. The owner must still meet all access requirements. This starts a new year with the saved permissions and invalidates old credentials and pending proposals. Interactive apps must reconnect with the existing connection ID. Machine clients receive a new secret. An expired subscription, lost role or revoked grant can stop access earlier.

## Asking in chat

The application handles the conversation and any native confirmation prompts. No browser pairing, device storage or card-specific configuration is required. After deploying, refresh tool discovery on connected clients. Refresh again after changing permissions. Update the API before the portals.

- **Blocked** omits the tool. Only registered tools with a live grant are callable. No agent tool can change an account, subscription, agent permissions or its own authorization, approve historical portal requests, or bypass moderation.
- **Ask me first** requires the agent to show the precise action, destination and content and obtain permission from its human in the current conversation. The write schema requires `agentConfirmed: true`. Missing or false confirmation fails. The server trusts this declaration and records it separately from a verified reviewer. An agent can misreport it. If the agent cannot ask, it must stop.
- **Always ask** applies to public posts by athletes or admins, team interest, replies and scouting submissions. These tools can be blocked. An automatic setting is normalized to ask, including on existing grants.
- **Allow** executes other delegated work subject to the same eligibility, profile, role, input and usage checks. Profile and résumé edits stay configurable per connection. Legacy `review` permissions are treated as `ask`. Old dashboard proposals stay pending until resolved or expired.
- **Admin profile edits** use a revision check. With automatic completion, an edit touching only blanks runs immediately. A replacement, or any edit set to ask, returns `confirmation_required` with no write to the profile. The agent shows the proposed edit, waits for approval and resends the same operation with `confirmedRevision`. The platform checks the exact payload, connection and affected fields. A conflicting edit requires fresh confirmation. The revision expires after at most 24 hours. Mixed edits stay together.

## General configuration

1. Use an isolated MongoDB replica set with transactions, majority writes and the indexes declared in `model/` and `handlers/McpRateLimit.handler.ts`. If automatic indexing is disabled, create these indexes through the normal database release process before enabling requests. Check unique indexes for credentials, machine connections, grant plus operation ID, and delivery keys. Start with a test payment environment.
2. In the existing feature catalog create an active integration named **AI Agent Access**. Copy its Mongo ID. Add that feature to a pilot athlete plan. The current plan takes precedence over a subscriber's saved feature snapshot. An existing subscriber qualifies as soon as the feature is added.
3. Configure every API worker with the same values. Replace the example domains and IDs. Use the application's normal JWT and MongoDB configuration. The existing Stripe integration is optional for local history.

```dotenv
FAP_MCP_ENABLED=true
FAP_MCP_URL=https://api.example.test/api/v1/mcp
FAP_MCP_HOSTS=api.example.test
FAP_MCP_ORIGINS=https://player.example.test,https://admin.example.test
FAP_MCP_PLAYER_ORIGIN=https://player.example.test
FAP_MCP_ADMIN_ORIGIN=https://admin.example.test
FAP_MCP_OWNERS=REPLACE_WITH_USER_ID
FAP_MCP_FEATURE_ID=REPLACE_WITH_FEATURE_ID
FAP_BROWSER_GUARD=false
```

4. Terminate TLS at the trusted edge, preserve the host including any nonstandard port, and route both discovery paths and the entire resource prefix to this API. Exclude request bodies, authorization headers, cookies, callback queries and OAuth credentials from proxy logs. Check the ingress address visible as Express `req.ip` before piloting. Shared proxy addresses can pool rate limits. Use exact HTTPS origins without trailing slashes for both portals and any approved web clients that send Origin. Keep the API host dedicated to trusted content.
5. In `freeagentmono`, build player and admin with `NEXT_PUBLIC_MCP_ENABLED=true` and `NEXT_PUBLIC_API_ORIGIN=https://api.example.test`. Set `FAP_BROWSER_GUARD` separately in each running Next server and in the API. Keep it off until the pilot below. The MCP API and browser guard default to disabled.
6. Under **Account details → AI Agents → Administration**, a user in `FAP_MCP_OWNERS` with the admin role can register applications and set delegation limits. This setting accepts comma-separated user IDs, distinct from admin profile IDs. Set limits per admin, including the platform owners themselves. No grant is automatic. Verify the publisher and exact callbacks before approving an integration request.

## Connect an application

- The owner signs in personally with a verified account, opens **AI Agents**, chooses an approved application, names the connection and sets each tool to blocked, allowed or, for writes, ask first. Copy the connection ID. The management API at `POST /api/v1/mcp/portal` accepts a personal portal JWT and `X-MCP-Portal` set to `athlete` or `admin`. The server checks ownership and live permissions independently.
- Give the application the resource URL above and its preregistered client ID. Discover protected resource metadata at `/.well-known/oauth-protected-resource/api/v1/mcp` and authorization metadata at `/.well-known/oauth-authorization-server`. Public clients need authorization code with S256 PKCE, a state value, an exact registered callback, scope `agent` and the canonical `resource` on authorization and token requests. HTTPS callbacks and HTTP loopback callbacks are supported. Dynamic client registration is disabled.
- The owner enters their connection ID and personal credentials on FreeAgentPortal's consent page. Never give the assistant a portal password or JWT. Codes last up to five minutes and access tokens up to 15 minutes. Newly issued rotating refresh tokens expire at the fixed connection deadline. Previously issued tokens keep their stored deadline until refreshed. Store the replacement refresh token atomically. Reusing a consumed refresh token revokes the family. The resource's `/oauth/revoke` endpoint accepts token revocation.
- For a private service, allow machine credentials for one admin, register a dedicated machine client for that user with no callbacks and let that admin create its connection. Store the one-time secret in the service's secret manager. POST form-encoded `grant_type=client_credentials`, client credentials, `scope=agent` and the same `resource` to `/api/v1/mcp/oauth/token`. Request another access token when needed. Rotating the secret invalidates sessions and outstanding approvals.
- Use MCP `tools/list` to see the connection's available tools and schemas. Agents choose when to poll, summarize and notify their owner. The platform does not run external agents on a schedule.

### Meta Muse

1. In the admin portal, open **AI Agents → Administration → Application registry → Register Meta Muse**. Approve the public client `fap-muse-pilot` once with the single callback `https://agent.meta.ai/api/hatch/oauth/callback`. No client secret or new environment setting is needed.
2. In the desired athlete or admin portal, open **AI Agents → Connections → New connection**, select **Meta Muse**, choose permissions and save. Keep the connection ID in the portal.
3. Copy the prompt from the [Muse guide](https://thefreeagentportal.com/ai-agents/muse). Muse can read the [plain-text instructions](https://thefreeagentportal.com/ai-agents/muse/setup.txt) without a session. Enter the connection ID and credentials only on the FreeAgentPortal consent screen. Verify the tools returned by `tools/list` before requesting any changes.

The public guide targets the production resource. For the registered Muse client only, the server defaults an omitted `resource` to its configured MCP resource on authorization, code exchange and refresh. An empty or incorrect value fails. The exact scope pair `mcp:read mcp:write` in either order maps to `agent`, subject to the connection's saved permissions and current access. If Muse sends a different callback, stop and verify the new URI before changing the registration.

## Tools and restrictions

| Area | Tools | Boundary |
| --- | --- | --- |
| Athlete profile | `athlete.profile.read`, `athlete.profile.update` | Owner's permitted fields only |
| Résumé | `athlete.resume.read`, `athlete.resume.update` | Experience, education, awards and media links |
| Discovery | `athlete.teams` | Team search and recruiting filters |
| Interest | `athlete.interest` | Existing eligibility, shared monthly quota and cooldown |
| Messages | `athlete.inbox`, `athlete.reply` | Existing conversations, participant and representation checks |
| Social | `athlete.publish` | Public posts as the athlete with text, photos and YouTube videos |
| Allowance | `athlete.quota` | Usage, remaining outreach and reset |
| Support | `admin.tickets`, `admin.conversation`, `admin.requester` | Independent read permissions. Message text can contain personal details |
| Billing | `admin.revenue`, `admin.subscription` | Aggregate reporting and individual subscription detail are separate read permissions |
| Profile audits | `admin.teams`, `admin.athletes`, `admin.professionals` | Selected directory fields |
| Corrections | `admin.teamEdit`, `admin.athleteEdit` | HTTPS source required. Permitted blank fields can be filled automatically. Replacements require confirmation in chat |
| History | `admin.activity`, `admin.adminHistory`, `admin.profileHistory` | Owner, cross-admin including scouting, and cross-athlete visibility are separate |
| Platform publishing | `admin.publish` | FreeAgentPortal posts with text, photos and YouTube videos, with internal owner and agent attribution |
| Scouting | `scout.research`, `scout.draft`, `scout.submit` | Current scout access, standalone reports and independent human moderation. Listing the review queue requires report creation access |

Admin delegation intersects with the underlying permissions in [permissions.ts](service/permissions.ts) and [McpAccess.handler.ts](handlers/McpAccess.handler.ts). Team edits also need `imposter.teams`. No tool grants a team login. Agents supply sources from their own research. FreeAgentPortal does not fetch or verify those sites. Treat ticket content, links, messages and user text as untrusted.

For a first-of-month report, call `admin.revenue` with no arguments for the preceding UTC month or pass `month` as `YYYY-MM`. Historical subscription receipts are USD. The current saved forecast, current activity and pending cancellations are separate. A missing snapshot or unavailable provider is reported explicitly. A failure needs a matching billing account and renewal due date to classify recovery. Older receipts without this key remain unclassified. Check completeness before relying on outstanding amounts. No MCP tool changes billing or responds to support tickets.

### Posting to the social board

Both publish tools require the human to approve the exact caption and all attachments together in chat. Ask again if anything changes. If a photo is unavailable, explain the issue to the owner before changing the post. A post can include text alone, media alone or both.

Example arguments after the owner confirms a photo and highlight video (replace the sample links)

```json
{
  "operationId": "highlights_2026_01",
  "body": "Game day highlights",
  "media": [
    { "kind": "image", "url": "https://images.example.test/game.jpg" },
    { "kind": "video", "url": "https://youtu.be/abcdefghijk" }
  ],
  "agentConfirmed": true
}
```

- Use `media` for direct HTTPS photos, inline photos (`{"kind":"image","base64":"..."}` with raw standard base64), and YouTube watch, Shorts, live, embed or youtu.be links. Video files are unsupported.
- File-aware chat clients can pass the top-level `photos` array using [OpenAI file parameters](https://developers.openai.com/plugins/reference). Each file uses `file_id` and a temporary HTTPS `download_url`, with optional `file_name` and `mime_type`. Never paste a private download link into a caption. The server appends these files after the ordered `media` list.
- The combined limit is 10 attachments. JPG and PNG photos may be up to 10 MiB each and 40 megapixels. Inline images share a 10 MiB decoded limit. Use a direct file link if the agent cannot send a large inline request.
- The API downloads photos from public HTTPS addresses, checks the bytes, removes metadata and saves a copy using the existing Cloudinary user upload settings. The post stores the resulting hosted photos and canonical YouTube embeds. Retries with the original operation ID and same content return the existing post, including when chat file links refresh for the same file IDs.

## Approvals and operations

Give each write a unique `operationId` of 8–96 letters, digits, underscores or hyphens. Only reuse it for the same tool and payload on the same grant. A legacy pending result returns a direct `reviewUrl`. Opening it only displays the proposal. The owner can approve or reject within 24 hours. The server rechecks access and compares affected fields in the write transaction. A new conflicting value requires a new review. Already satisfied fields are skipped. Terminal actions retain retry metadata and discard proposal bodies. The audit log records identities, tools, targets, field names and decisions.

A scheduled cancellation runs through its paid term. Loss of the feature, a disabled plan, ineligible billing or an effective downgrade blocks calls and pending approvals. The previous grant cannot silently resume. Manual reactivation requires current eligibility and fresh credentials. Connections retain their names and settings. Plan identity changes also require reactivation as a conservative safeguard. Use the normal application billing, feature and plan writes. Raw database changes bypass Mongoose version tracking and require separate revocation.

The delivery worker dispatches notifications for committed actions, never deferred agent writes. It retries failures with a two-minute lease and stops after ten attempts. Monitor `fap_mcp_delivery` for exhausted rows. A restart can redeliver an event, so check the referenced post, message or interest before retrying an exhausted delivery. Protect audit storage and apply the platform's retention policy.

## Verification and rollback

Run from `fapapi` with the lockfile installed. MongoDB Memory Server needs an available MongoDB binary. Set `MONGOMS_SYSTEM_BINARY` to a local binary if offline.

```powershell
npm.cmd run build
node node_modules/jest/bin/jest.js --runInBand --runTestsByPath src/modules/mcp/__tests__/mcp.integration.test.ts
node node_modules/jest/bin/jest.js --runInBand 'src/modules/interests|SmartRetries'
```

From `freeagentmono`, run `pnpm build:player` and `pnpm build:admin` with the pilot flags. Before expanding access, test the intended external OAuth client through the actual ingress, a machine service, notification links after login and live reconciliation against test payment data. Start with quota only, then one reviewed team correction. Check each allowed tool and a denied counterpart before adding additional users.

Pilot the browser guard separately. The player and admin page proxies and the regular API reject declared AI agents. Headless signals or more than 40 authenticated non-read requests per minute can require a personal login within the last two minutes. Review `browser_automation_blocked`, `browser_verification_requested` and `browser_verification_passed` events independently of MCP activity. Measure false positives and interrupted sessions. A normal-looking authenticated browser can evade detection. Other portal surfaces and ingress bot controls need separate coverage.

To stop one integration, disable its client. To stop an individual connection, pause or revoke it. To stop the entire service, set `FAP_MCP_ENABLED=false` on all API workers and rebuild both portals with the public flag off. Disable the browser guard independently. Service shutdown preserves state. Revoke affected clients before restart if existing credentials should no longer work. Preserve the collections for audit and reconciliation.
