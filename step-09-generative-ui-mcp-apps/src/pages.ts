// The three browser pages of the OAuth flow. All values from the server are
// written with textContent, and the pages cannot be framed (clickjacking).
type Path =
  | "/login"
  | "/select-company"
  | "/consent"
  | "/accept-invitation"
  | "/company-sso"
  | "/sso/complete";

const COMMON = `
const query = location.search.slice(1);
const out = document.getElementById("msg");
async function api(path, body) {
  const res = await fetch("/api/auth" + path, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { out.textContent = data.message || data.error_description || "Request failed (" + res.status + ")"; throw new Error(); }
  return data;
}
function go(data) {
  const url = data.url || data.redirect_uri;
  if (url) location.assign(url); else out.textContent = "Signed in. You can close this page.";
}
function button(label, onClick) {
  const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.onclick = onClick; return b;
}
`;

const PAGES: Record<Path, { title: string; html: string; script: string }> = {
  "/login": {
    title: "Sign in to Stockroom Notes",
    html: `<form id="f"><label>Name (new accounts only)<input name="name" autocomplete="name"></label>
<label>Email<input name="email" type="email" required autocomplete="email"></label>
<label>Password (12+ characters)<input name="password" type="password" required minlength="12" autocomplete="current-password"></label>
<button name="mode" value="in">Sign in</button> <button name="mode" value="up">Create account</button></form>
<h2>Company single sign-on</h2><form id="sso"><label>Company email<input name="email" type="email" required autocomplete="email"></label>
<button>Sign in with company SSO</button></form>`,
    script: `document.getElementById("f").onsubmit = async (e) => {
  e.preventDefault();
  const { name, email, password } = Object.fromEntries(new FormData(e.target));
  const up = e.submitter && e.submitter.value === "up";
  const body = up ? { name: name || email, email, password } : { email, password };
  if (query.includes("sig=")) body.oauth_query = query;
  go(await api(up ? "/sign-up/email" : "/sign-in/email", body));
};
document.getElementById("sso").onsubmit = async (e) => {
  e.preventDefault();
  const { email } = Object.fromEntries(new FormData(e.target));
  const callbackURL = "/sso/complete?oauth_query=" + encodeURIComponent(query);
  go(await api("/sign-in/sso", { email, callbackURL, errorCallbackURL: "/login" }));
};`,
  },
  "/company-sso": {
    title: "Configure company single sign-on",
    html: `<p>Only a company admin can register an OIDC provider. Choose the company first; the provider will be linked to that active organization.</p>
<label>Company<select id="org" required></select></label>
<form id="provider"><label>Provider ID<input name="providerId" required minlength="3" maxlength="64" pattern="[a-z0-9][a-z0-9._-]{2,63}"></label>
<label>OIDC issuer URL<input name="issuer" type="url" required placeholder="https://idp.example.com"></label>
<label>Staff email domain<input name="domain" required placeholder="example.com"></label>
<label>OIDC client ID<input name="clientId" required></label>
<label>OIDC client secret<input name="clientSecret" type="password" required autocomplete="new-password"></label>
<button>Link OIDC provider</button></form>
<div id="actions"></div>`,
    script: `const orgSelect = document.getElementById("org");
api("/organization/list").then((orgs) => {
  orgs.forEach((org) => {
    const option = document.createElement("option"); option.value = org.id;
    option.textContent = org.name + " (" + org.slug + ")"; orgSelect.append(option);
  });
  if (!orgs.length) out.textContent = "No organizations are available for this account.";
});
document.getElementById("provider").onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const { providerId, issuer, domain, clientId, clientSecret } = Object.fromEntries(new FormData(form));
  await api("/organization/set-active", { organizationId: orgSelect.value });
  const res = await fetch("/api/auth/sso/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ providerId, issuer, domain, clientId, clientSecret })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { out.textContent = data.message || "Provider registration failed (" + res.status + ")."; return; }
  form.reset();
  out.textContent = "Provider linked. Register this callback URI at your identity provider: " + data.redirectURI;
  const record = document.createElement("p");
  record.textContent = "Before staff can sign in, publish a DNS TXT record named _better-auth-token-" +
    providerId + "." + domain + " with this value: " + data.domainVerificationToken;
  document.getElementById("actions").replaceChildren(record, button("Verify domain", async () => {
    await api("/sso/verify-domain", { providerId });
    out.textContent = "The company email domain is verified. Staff can now sign in with SSO.";
  }));
};`,
  },
  "/sso/complete": {
    title: "Continue to Stockroom",
    html: `<p>Finishing company sign-inâ€¦</p>`,
    script: `const oauthQuery = new URLSearchParams(location.search).get("oauth_query");
if (!oauthQuery) out.textContent = "You are signed in. Return to your MCP client to connect.";
else api("/oauth2/continue", { postLogin: true, oauth_query: oauthQuery }).then(go).catch(() => {});`,
  },
  "/select-company": {
    title: "Choose a company",
    html: `<p>This connection will only see data for the company you choose.</p><div id="list"></div>`,
    script: `api("/organization/list").then((orgs) => orgs.forEach((org) => {
  document.getElementById("list").append(button(org.name + " (" + org.slug + ")", async () => {
    await api("/organization/set-active", { organizationId: org.id });
    go(await api("/oauth2/continue", { postLogin: true, oauth_query: query }));
  }));
}));`,
  },
  "/consent": {
    title: "Allow access?",
    html: `<p><strong id="client">An app</strong> wants to read and change your notes.</p><p>It will return you to <strong id="host"></strong>.</p><div id="actions"></div>`,
    script: `const params = new URLSearchParams(query);
api("/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id")))
  .then((c) => { if (c.client_name) document.getElementById("client").textContent = c.client_name; });
try { const u = new URL(params.get("redirect_uri")); document.getElementById("host").textContent = u.host || u.protocol; } catch {}
const answer = (accept) => async () => go(await api("/oauth2/consent", { accept, oauth_query: query }));
document.getElementById("actions").append(button("Allow", answer(true)), " ", button("Deny", answer(false)));`,
  },
  "/accept-invitation": {
    title: "Accept a company invitation",
    html: `<p>Sign in with the verified email address the invitation was created for, then accept it.</p>
<p>If you are not signed in, <a href="/login">sign in first</a>, then reopen the invitation link.</p><div id="actions"></div>`,
    script: `const invitationId = new URLSearchParams(location.search).get("invitationId");
if (!invitationId) { out.textContent = "This invitation link is missing its invitation ID."; }
else {
  document.getElementById("actions").append(button("Accept invitation", async () => {
    const res = await fetch("/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ invitationId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      out.textContent = data.error || "Could not accept this invitation (" + res.status + ").";
      return;
    }
    out.textContent = "Invitation accepted. You can now reconnect and choose this company.";
  }));
}`,
  },
};

export function page(path: Path): Response {
  const { title, html, script } = PAGES[path];
  const nonce = crypto.randomUUID();
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:24rem;margin:3rem auto;padding:0 1rem}
label{display:block;margin:0 0 1rem}input{display:block;box-sizing:border-box;width:100%;font:inherit;padding:.5rem}
button{font:inherit;padding:.5rem 1rem;margin:.25rem 0}</style></head>
<body><h1>${title}</h1>${html}<p id="msg" role="alert"></p>
<script nonce="${nonce}">${COMMON}${script}</script></body></html>`;
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}
