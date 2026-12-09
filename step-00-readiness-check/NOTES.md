# Step 00 — Readiness Check Notes

| | |
| --- | --- |
| **Bootcamp** | CCDV-F Bootcamp (Panaversity) |
| **Repository** | `learn-mcp` |
| **My fork** | `https://github.com/<your-github-username>/learn-mcp` |
| **Tag** | `step-00-done` |
| **Date** | `<YYYY-MM-DD>` |

---

## 1. Tool Versions

| Tool | Command | Version | Status |
| --- | --- | --- | --- |
| Node.js | `node --version` | `v24.11.1` | PASS (24 or later required) |
| npm | `npm --version` | `11.19.1` | PASS |
| Git | `git --version` | `git version 2.44.0.windows.1` | PASS |
| Wrangler | `npx wrangler --version` | `4.172.1` | PASS |

---

## 2. Readiness Checks — Summary

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | ☐ Yes ☐ No | Not needed, or: 15.1, 15.2 |
| 2. The terminal | ☐ Yes ☐ No | Not needed, or: 12.2, 12.7, 13.1, 13.2, 14.7, F0 |
| 3. Reading TypeScript | ☐ Yes ☐ No | Not needed, or: 13.1, 13.3, 13.6, 14.2, 14.4, 14.5, 14.8, 14.9 |
| 4. HTTP, JSON and APIs | ☐ Yes ☐ No | Not needed, or: 14.7 |
| 5. SQL basics | ☐ Yes ☐ No | Not needed, or: 19.2, 19.3 |
| 6. Keeping secrets safe | ☐ Yes ☐ No | Not needed, or: 14.7, 17.8, F0, F1, F6 |
| 7. Working with Claude in a Claude project | ☐ Yes ☐ No | Not needed, or: 12.1, 12.3, 12.6, 12.8, 16.1 |

---

## 3. Check Details

### Check 1 — Git and GitHub
- Forked `learn-mcp` and cloned my fork with GitHub Desktop.
- `git remote -v` verified: `origin` = my fork, `upstream` = Panaversity original repo.
- `git status` verified clean before and after the commit.
- Read the diff of `NOTES.md` in the **Changes** tab. Diff summary: `<one sentence>`
- Committed to `main` with the summary `step-00: readiness check`.
- Created the tag `step-00-done` from the **History** tab and clicked **Push origin**.
- Verified on GitHub: commit is in the history and the tag is under **Tags**.

### Check 2 — The terminal
- All four version commands printed a version (Section 1).
- Set `STOCKROOM_ENV=dev` and read it back: printed `dev`.
- A new terminal window prints nothing, because the variable exists only in the session where it was set and new windows do not inherit it.

### Check 3 — Reading TypeScript
1. `checkStock({ sku: "A-1", quantity: 2.5 }, url)` returns `{ ok: false, message: "sku and a positive whole quantity are required" }`, because `.int()` rejects 2.5 before any request is sent.
2. `await` is used because `fetch` returns a promise, and the next line needs the response.
3. A 404 returns `{ ok: false, message: "Stock service answered 404" }`, because `res.ok` is false outside 200–299.

### Check 4 — HTTP, JSON and APIs
- Command: `curl -i https://api.github.com/repos/panaversity/learn-mcp` (`curl.exe` on Windows)
- Status: `200 OK`
- `content-type`: `application/json; charset=utf-8`
- `"default_branch"`: `"main"`
- A non-existent repo returns `404 Not Found`.
- `Authorization: Bearer` header carries an API key or token to identify the caller.

### Check 5 — SQL basics
- Query result: one row, `Karachi Foods | 500`.
- `WHERE` removes order 12 (total 50) before grouping, so Lahore Traders disappears; Karachi Foods = 300 + 200.
- `customers.id` is the primary key; `orders.customer_id` is a foreign key to it.

### Check 6 — Keeping secrets safe
- `.gitignore` lines that ignore `.dev.vars`: `<paste lines>`
- Locally, `NEON_URL` is read from `.dev.vars` (git-ignored); `.dev.vars.example` with placeholders is committed instead.
- In production it is set with `wrangler secret put NEON_URL`.
- If a real key is pushed to a public fork, rotate it first (new key, revoke old); deleting the commit is not enough.

### Check 7 — Working with Claude in a Claude project
- Claude project created with my local `learn-mcp` folder and my GitHub fork.
- Project instructions say: never commit or push.
- Bootcamp skills available: `build-mcp-server`, `build-mcp-app`, `build-mcpb`.
- In a new thread, Claude proposed a plan first, and I approved or refused each command.
- Started `build-mcp-server` myself; it answered that a server reached over the internet is a remote server over HTTP, with no files edited.
- Asked Claude which permissions, folders and accounts it can use; the answer matched my settings.
- GitHub Desktop shows no commit that I did not make myself.

---

## 4. Gaps and Follow-up

| Check | What was missing | What I did | Retake result |
| --- | --- | --- | --- |
| — | — | — | — |

---

## 5. Submission Checklist

- [ ] Fork cloned with GitHub Desktop and added, with my GitHub fork, to a Claude project that says never to commit or push
- [ ] `node` (24 or later), `npm`, `git` and `npx wrangler` all print a version
- [ ] All seven checks passed (or re-passed after reading the lessons)
- [ ] `NOTES.md` committed and pushed with the tag `step-00-done`

## Final Status

Step 00 readiness check completed. Ready to proceed to **Step 01 — Hello World: A Minimal Remote MCP Server on Cloudflare**.