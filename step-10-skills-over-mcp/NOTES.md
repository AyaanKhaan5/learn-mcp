# Step 10 notes

Live MCP URL: https://learn-mcp-step-10.ayangood49.workers.dev/mcp

## Deployment

- Deployed the Step 10 Worker on 2026-12-28.
- The deployment includes the shared `monthly-sales-review` skill and tenant-scoped `company-playbook` skill.
- OAuth sign-in is required. Do not commit tokens or secrets.

## Skills implemented

- Shared skill: `monthly-sales-review`
- Per-company skill: `company-playbook`
- Shared skills contain no company-specific data.
- Company playbook data comes from the verified tenant context and Neon settings.
- Per-company skill lists and contents use `cacheScope: "private"`.

## Tenant isolation

- Tested `skills/list` with two companies.
- Tested `skills/get` with two companies.
- Tested `resources/read` with two companies.
- Confirmed Company A cannot see or retrieve Company B's playbook.
- Confirmed a member cannot call `update_company_playbook`.
- Confirmed playbook changes update the skill digest so clients require approval again.

## Validation completed

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] MCP Inspector checks
- [x] Live MCP endpoint works
- [ ] Cross-tenant skills tests pass
- [ ] Claude test completed
- [ ] ChatGPT test completed

## Client test prompts

Test these prompts after signing in with users from two different companies:

1. “Review this month's sales performance and recommend next actions.”
2. “Use our company sales playbook to review the latest orders.”
3. “Compare the company playbook's targets and sign-off rules with the current sales summary.”

Record whether each client requested approval before loading a skill and whether it then used the shared tools and company-scoped data.

## Client support

- Claude: MCP connection and chat testing screenshot captured. Skills/extension support status should be confirmed against the current [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix).
- Claude Desktop: `<supported / not yet supported; add the result and support-matrix status>`
- ChatGPT: MCP custom connector added and connected successfully; chat testing screenshot captured. Skills/extension support status should be confirmed against the current [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix).

## Practice

Practice: `<1 A, 2 B, 3 C, 4 D, 5 ...>`

Connector sample exam (optional):

- Overall score: `<score>/70`
- Domain scores: `<write each domain and score>`
- Missed lesson domains: `<write lessons and domains, not the questions>`

## Client screenshots

- `claude.png` — Claude MCP chat test showing the Step 10 server tools and playbook/sales-test results.
- `chatgpt.png` — ChatGPT custom MCP connector test showing the sales review and company playbook response.
- Project defence link — `<link>`

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
