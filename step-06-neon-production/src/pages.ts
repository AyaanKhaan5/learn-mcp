// The three browser pages of the OAuth flow. All values from the server are
// written with textContent, and the pages cannot be framed (clickjacking).
type Path = "/login" | "/select-company" | "/consent";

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
<button name="mode" value="in">Sign in</button> <button name="mode" value="up">Create account</button></form>`,
    script: `document.getElementById("f").onsubmit = async (e) => {
  e.preventDefault();
  const { name, email, password } = Object.fromEntries(new FormData(e.target));
  const up = e.submitter && e.submitter.value === "up";
  const body = up ? { name: name || email, email, password } : { email, password };
  if (query.includes("sig=")) body.oauth_query = query;
  go(await api(up ? "/sign-up/email" : "/sign-in/email", body));
};`,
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
