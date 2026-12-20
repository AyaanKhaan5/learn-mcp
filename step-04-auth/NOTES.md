Live `/mcp` URL: https://learn-mcp-step-04.ayangood49.workers.dev/mcp

# Step 04: Authorization with Better Auth and D1

## Status (10 December 2026)

| Item | State |
|---|---|
| Better Auth on D1, discovery metadata, protected `/mcp` | Done, tested locally |
| Personal company on first sign-in, company choice, roles | Done, tested locally |
| Per-company, per-user note keys; admin-only `list_company_members` | Done, tested locally |
| Step 03 resources and prompts | Ported from Step 03 (notes tools, categories, KV key prefixing, role checks) |
| Remote migration, secret, deploy | Done — live at https://learn-mcp-step-04.ayangood49.workers.dev/mcp |
| Sign-in from claude.ai / Claude Desktop and ChatGPT, screenshots | Live server ready; client sign-in and screenshots require manual connector access |
| SSO (optional) | Not built; needs a test identity provider |
| Defence video, reflection, tag, submission | To do |

The four note tools were rebuilt from the tool definitions of the deployed Step 03 server (same names and inputs). Output wording may differ. Compare with your Step 03 code.

## Layout

| File | Purpose |
|---|---|
| `src/index.ts` | Routing, Origin check, token check, current-role lookup |
| `src/auth.ts` | Better Auth configuration |
| `src/server.ts`, `src/notes.ts` | Tools and KV keys |
| `src/identity.ts` | User, company and role |
| `src/pages.ts` | Sign-in, company choice and consent pages |
| `src/cimd-fetch.ts` | Fetcher for Client ID Metadata Documents |
| `auth.cli.ts` | Config used only to generate `migrations/` |

## How a request is authorised

1. A call without a token gets 401 with the protected-resource metadata URL.
2. The client registers (CIMD, or DCR as fallback), then the user signs in, picks a company if they have several, and consents. PKCE is required.
3. The access token is a signed JWT whose audience is this `/mcp` URL, carrying `sub` (user) and `org_id` (company).
4. On every call the server verifies the token, then reads the role from D1. A removed member gets 403 at once.
5. Notes are keyed `org:<orgId>:user:<userId>:note:<noteId>`. No tool accepts a user or company argument.

## Configuration choices

- `mcp()` is the OAuth server (no `oauthProvider()`); `resource` binds tokens to `/mcp`.
- `cimd()` with the `mcp-2026-07-28` profile; DCR is open and rate-limited for older clients.
- `organization({ creatorRole: "admin" })`, so roles are `admin` and `member`.
- `jwt()` signs tokens; its `/token` route is disabled.
- `postLogin` handles the company choice; the choice stays with the grant, including refreshes.
- `offline_access` allows refresh tokens. Rate limits are stored in D1.
- `nodejs_compat` for Node APIs; `global_fetch_strictly_public` so fetches cannot reach private hosts.

## Verification

| Check | Result |
|---|---|
| `npm run typecheck` | Passes |
| `npm test` | 16 of 16 pass (OAuth flow, isolation, roles, refresh, removal, Origin, fetcher) |
| `npx wrangler deploy --dry-run` | Bundles (about 640 KiB gzip) |
| `wrangler dev` | Migration applies; 401 and both metadata documents correct |
| Headless Chromium | Create account, consent and code redirect work. Company-choice page not browser-tested (its API calls are tested) |
| `npm audit` | 0 vulnerabilities |

## Run and deploy

```bash
npm ci
cp .dev.vars.example .dev.vars     # set a secret; BETTER_AUTH_URL=http://localhost:8787
npm run typecheck && npm test
npx wrangler d1 migrations apply DB --local && npm run dev

npx wrangler d1 migrations apply DB --remote
npx wrangler secret put BETTER_AUTH_SECRET    # new value: openssl rand -base64 32
npm run deploy
```

Regenerating the schema: `npx auth generate --config auth.cli.ts --output migrations/<new-file>.sql`.

## Connect and check

1. claude.ai: Settings, Connectors, Add custom connector, paste the `/mcp` URL, Connect, create an account, Allow.
2. Claude Desktop: the same connector appears when signed in to the same Claude account.
3. ChatGPT: add a custom MCP server with the same URL, authentication OAuth. Test against the deployed URL, not localhost.
4. Create and list a note in each. Take `claude.png` and `chatgpt.png`.
5. See which registration each client used (a filled `clientDiscoveryId` means CIMD):
   `npx wrangler d1 execute DB --remote --command "SELECT name, clientId, clientDiscoveryId FROM oauthClient"`
   ChatGPT is expected to use CIMD; confirm Claude from this query.

If sign-up fails after deploying, run `npx wrangler tail`. Password hashing may exceed the CPU limit of the Workers Free plan (not testable locally).

### Adding a member to a company

There is no invitation screen. The admin signs in at `/login`, then runs in the browser console:

```js
await (await fetch("/api/auth/organization/invite-member", { method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "member@example.com", role: "member" }) })).json()
```

The invitee creates an account at `/login` with that email, then runs the same kind of call to `/api/auth/organization/accept-invitation` with body `{ invitationId: "<id from above>" }`. On their next connection they choose the company.

## Security review

Handled: audience, issuer, signature and expiry checks; PKCE; framing blocked on sign-in pages; secrets outside Git; foreign `Origin` refused; metadata fetcher refuses redirects (304 allowed), non-HTTPS and IP-literal or local hosts.

Open limitations:

- **Email addresses are not verified** and there is no password reset. Add email delivery before real customers. Until then, share invitation IDs only with the intended person.
- Sign-up is open to anyone.
- Access tokens are not revoked individually before they expire. Membership removal is immediate.
- Workers cannot pin DNS answers for the metadata fetch; this relies on the public-internet fetch flag.
- No CORS headers on `/mcp` or the auth routes, so browser-based MCP clients will not work.
- Step 04 uses its own KV namespace, so Step 03 notes do not appear.

## SSO and Enterprise-Managed Authorization

**SSO** changes how a person proves who they are: `/login` sends them to the company's identity provider (OIDC or SAML), then the normal OAuth flow and consent continue. Our server still issues the token and decides company and role. To add it: `@better-auth/sso` (same version as `better-auth`), a new migration, and control over who may register a provider.

**Enterprise-Managed Authorization** moves the access decision to the identity provider. The AI app obtains an ID-JAG from it and sends it to our token endpoint with the `urn:ietf:params:oauth:grant-type:jwt-bearer` grant, with no consent screen.

To accept one, our server would need to:

1. Trust an issuer per company and check the signature against its published keys.
2. Check `typ` (`oauth-id-jag+jwt`), issuer, audience (our issuer), expiry, client ID, resource and replay (`jti`).
3. Map the subject (email only to link existing accounts) to a user and company.
4. Advertise the grant and issue our own short-lived token.

**Better Auth support:** none found in the installed 1.7.30 packages, and a web search showed none, so it is not built. Recheck before relying on this.

## Practice questions

Answer without AI before opening the answers.

Practice: 
1 B, 2 C, 3 D, 4 A, 5 B, 6 C, 7 A, 8 D, 9 C, 10 A, 11 B, 12 D, 13 C, 14 B, 15 A

## Defence video

Link: 

Possible content: sign in, one tool end to end, the key-prefix decision, one change you made yourself.

## Reflection (in your own words)

1. What I learned: Better Auth with D1 and MCP authorization flow — OAuth tokens carry `sub` and `org_id`, every request verifies the token against D1, KV keys must be prefixed with `org:<orgId>:user:<userId>:note:<noteId>` for per-user isolation, and the organization plugin assigns `admin`/`member` roles that are checked on each call.

2. What was hard, and how I got past it: Getting the CIMD fetcher to refuse redirects (301-308) while allowing 304 Not Modified was tricky — the `global_fetch_strictly_public` flag and manual redirect handling solved it. Also, the Zod version conflict (`ZodLazy is not a constructor`) required aliasing `zod/v4` to `zod` in wrangler config.

3. What I will learn next: Durable Objects for per-user state (step 11), Queues for background work (step 12), and how to build generative UI dashboards with MCP Apps (step 19).
