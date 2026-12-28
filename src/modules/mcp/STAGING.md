# First agent connection on staging

**First check** — let a test athlete ask Codex how many team interests remain. A successful run shows the quota, creates a read record in Activity, and stops working as soon as the athlete revokes access. No agent write permissions are needed.

## Rehearse the connection locally

From `fapapi` with Node 22, the lockfile dependencies including dev dependencies, MongoDB Memory Server and the Codex CLI installed, run the following.

```powershell
npm.cmd run build
$env:FAP_CODEX_BIN = (Get-Command codex.exe).Source
npm.cmd run mcp:smoke
```

The test creates a temporary replica set, synthetic owner, feature, plan, athlete, application and connection. It points a temporary Codex configuration at a loopback-only API, exercises the consent form and callback over HTTP, checks tool discovery and an audited quota read, then revokes and retries. It uses the Codex app server as a protocol client without starting a model turn. It does not change your normal Codex configuration. The test uses local port 14557 for OAuth. On systems without a cached MongoDB binary, set `MONGOMS_SYSTEM_BINARY` to a local mongod executable or allow MongoDB Memory Server to obtain one.

## Provision the pilot

Use separate HTTPS hosts for the API, auth, athlete and admin apps. The existing main deployments include production slots and production API defaults, even in the athlete workflow that targets a dev slot. **Do not use those deployments as the staging pilot.** Build and deploy separate artifacts from the pilot revision. Keep settings and secrets specific to staging if using slots.

1. Use an isolated MongoDB replica set or cluster with a staging-only database user. Restrict access to synthetic records. Verify the indexes in [the module guide](README.md). Use a unique staging JWT secret shared only by services that need it. Do not copy production secrets, user sessions, billing data or client credentials. Route mail, push, storage, webhooks and other external integrations to test services or disable them at the environment boundary. The pilot skips the server's scheduled cron jobs. It still runs the normal API and delivers events for committed actions.
2. Bootstrap with MCP off. Create a verified staging admin with the admin role, a verified test athlete with an active billing account, an active integration feature called **AI Agent Access** and a pilot plan containing it. Give the plan a known monthly team interest allowance. Use a separate account for each person. Record the two **user** IDs and the **feature** ID.
3. Set the API environment below. Replace the example hosts and placeholders. Pilot hosts must include a distinct `pilot`, `stage`, `staging` or `test` label separated by dots or hyphens. Use a similarly marked database name. Hostname checks guard against configuration mistakes. Verify the actual resources behind DNS separately.

```dotenv
FAP_MCP_ENABLED=true
FAP_MCP_PILOT=true
FAP_MCP_PILOT_USERS=<admin-user-id>,<athlete-user-id>
FAP_MCP_PILOT_TOOLS=athlete.quota
FAP_MCP_OWNERS=<admin-user-id>
FAP_MCP_ATHLETE_PREVIEW_USER=<athlete-user-id>
FAP_MCP_FEATURE_ID=<feature-id>
FAP_MCP_PILOT_DB=fap_pilot
MONGO_DBNAME=fap_pilot
FAP_MCP_URL=https://api.pilot.example.test/api/v1/mcp
FAP_MCP_HOSTS=api.pilot.example.test
FAP_MCP_PLAYER_ORIGIN=https://player.pilot.example.test
FAP_MCP_ADMIN_ORIGIN=https://admin.pilot.example.test
FAP_MCP_ORIGINS=https://player.pilot.example.test,https://admin.pilot.example.test
FAP_BROWSER_GUARD=false
```

During the temporary athlete preview, use a test account with both an athlete and an admin profile. One dual-profile account can serve both roles. Include its user ID in the staging allowlist.

Supply `CLUSTER_STRING`, `MONGO_USER`, `MONGO_PASS` and `JWT_SECRET` through the staging secret manager. Leave Stripe unset or use test credentials. In the API release environment run `npm ci`, `npm run build` and `npm run mcp:preflight -- --config-only`. The preflight reads exported process variables. It does not load a local .env or log credentials. This mode checks configuration without contacting the database. Use `npm start` for the compiled API. Preserve the public Host header and forward the two discovery routes, the full MCP prefix and existing API routes. Disable caching and sensitive request logging at ingress.

4. In a clean `freeagentmono` checkout install with `pnpm install --frozen-lockfile --prod=false`. Build the auth, player and admin apps together with the same test origins. The helper sets the public MCP flag and overrides the API and sign-in defaults. It only builds artifacts.

```powershell
$env:NEXT_PUBLIC_API_ORIGIN = 'https://api.pilot.example.test'
$env:FAP_MCP_AUTH_ORIGIN = 'https://auth.pilot.example.test'
$env:FAP_MCP_PLAYER_ORIGIN = 'https://player.pilot.example.test'
$env:FAP_MCP_ADMIN_ORIGIN = 'https://admin.pilot.example.test'
pnpm.cmd build:mcp-pilot
```

Deploy each app's standalone output with its public and static assets to its corresponding staging hostname. Check sign-in and the browser network destination for all three apps. Enable `FAP_BROWSER_GUARD` separately on API, player and admin after the normal login baseline is recorded.

## Register Codex and connect the athlete

1. Sign in to the staging admin portal with a personal password. Open **Account details → AI Agents → Administration → Application registry → Register Codex for the pilot**. Approve the public client `fap-codex-pilot` with the exact callback `http://127.0.0.1:14557/callback/freeagentportal`. The callback is on the operator's computer. This client has no client secret.
2. From `fapapi` run `npm run mcp:preflight` with the three public variables `FAP_MCP_URL`, `FAP_MCP_PLAYER_ORIGIN` and `FAP_MCP_ADMIN_ORIGIN`. This checks the HTTPS challenge, discovery metadata, PKCE, both portal preflights and the registered client consent page. It creates a short-lived unused consent intent. It sends no credentials.
3. Sign in with the test athlete. Under **Account details → AI Agents → New connection**, choose **Codex pilot**, name it, allow **View outreach allowance** and save. Copy the connection ID. Open **Connect Codex** for configuration generated from the API's canonical resource URL.
4. Merge the provided snippet into a test Codex configuration. Place the global port setting before all TOML sections. Avoid duplicate keys. Do not add `oauth_resource` to this configuration. The tested client already sends the resource from discovery. A second value fails validation. The tested format is shown below.

```toml
mcp_oauth_callback_port = 14557

[mcp_servers.fap_pilot]
url = "https://api.pilot.example.test/api/v1/mcp"
scopes = ["agent"]

[mcp_servers.fap_pilot.oauth]
client_id = "fap-codex-pilot"
callback_url = "http://127.0.0.1:14557/callback/freeagentportal"
```

5. Restart Codex after editing. Run `codex mcp login fap_pilot --scopes agent` on the machine with the browser. Verify the consent page hostname matches the pilot API. Enter the athlete connection ID and personal credentials only on that page. Approve, then start a fresh Codex session with the same configuration. A model session also needs its own normal Codex sign-in. Check `/mcp` for the connection.

**First prompt**

> Use the fap_pilot MCP server to check how many team interests I have left and when they reset. Do not make any changes.

A registered application alone cannot make that call. The owner must approve its named grant. This setup was exercised with Codex CLI 0.180.0-alpha.5.1. Other clients need a separate preregistered ID, exact callback, support for PKCE and the resource parameter. Verify each application before promising compatibility.

## Acceptance and rollback

| Check | Expected result |
| --- | --- |
| Compare Codex with the athlete portal | Matching usage, quota and reset. Only `athlete.quota` is visible |
| Inspect Activity | One read for the correct owner, connection and athlete role |
| Try an account outside the pilot | Access denied |
| Remove AI Agent Access from the plan and restore it | Calls stop. The old connection stays suspended until manual reactivation and new OAuth login |
| Revoke the connection and retry | No new successful read. A denial appears in history |
| Try a normal browser, then a declared bot with the guard on | Normal sign-in works. The declared bot receives 403 |

Record the environment, revision, UTC time, client version, tool list and audit outcome. Exclude passwords, codes, tokens and cookies. Stop if any test reaches a live system or any additional tool is visible.

After the athlete test, add the second admin's **user ID** to the pilot, add only `admin.activity` to the tool ceiling alongside `athlete.quota`, restart all API workers and delegate only that permission. Use a separate Codex configuration per tester. Verify one admin cannot see another admin's history. Then test one reviewed team correction with a synthetic team and the corresponding underlying and delegated permissions. Do not expand to payments, publishing or real outreach during this first check.

Pause or revoke individual grants to stop access. Disable the application for a client-wide stop. For a complete shutdown turn off `FAP_MCP_ENABLED` on every API worker, keep the pilot isolation settings in place and remove the feature from the portal builds. Disabling MCP alone preserves existing grants. Never promote the pilot database or credentials to production.
