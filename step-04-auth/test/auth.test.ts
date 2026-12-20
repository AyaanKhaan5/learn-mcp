import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

const ORIGIN = "http://localhost:8787";
const REDIRECT = "http://localhost:6274/callback";
const worker = (exports as unknown as { default: Fetcher }).default;

beforeAll(async () => {
  await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
});

let nextIp = 1;
function browser() {
  const jar = new Map<string, string>();
  const ip = `203.0.113.${nextIp++}`; // separate rate-limit bucket per person
  return async (path: string, body?: unknown) => {
    const res = await worker.fetch(new URL(path, ORIGIN).href, {
      method: body === undefined ? "GET" : "POST",
      redirect: "manual",
      headers: {
        origin: ORIGIN,
        "cf-connecting-ip": ip,
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair!.indexOf("=");
      jar.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return res;
  };
}
type Browser = ReturnType<typeof browser>;

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function nextUrl(res: Response): Promise<URL> {
  const location = res.headers.get("location");
  if (location) return new URL(location, ORIGIN);
  const data = (await res.json()) as { url?: string; redirect_uri?: string };
  const url = data.url ?? data.redirect_uri;
  if (!url) throw new Error(`No redirect (${res.status}): ${JSON.stringify(data)}`);
  return new URL(url, ORIGIN);
}

/** What an MCP client does: register, authorize with PKCE, exchange the code. */
async function connect(go: Browser, email: string, opts: { signUp?: boolean; company?: string } = {}) {
  const registration = await go("/api/auth/oauth2/register", {
    client_name: "Test client",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
    application_type: "native",
  });
  const { client_id } = (await registration.json()) as { client_id: string };
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const query = new URLSearchParams({
    response_type: "code", client_id, redirect_uri: REDIRECT, state: "s", scope: "openid offline_access",
    code_challenge: challenge, code_challenge_method: "S256", resource: `${ORIGIN}/mcp`,
  });
  let url = await nextUrl(await go(`/api/auth/oauth2/authorize?${query}`));
  if (url.pathname === "/login") {
    const credentials = { email, password: "correct horse battery", oauth_query: url.search.slice(1) };
    url = await nextUrl(
      opts.signUp === false
        ? await go("/api/auth/sign-in/email", credentials)
        : await go("/api/auth/sign-up/email", { ...credentials, name: email }),
    );
  }
  if (url.pathname === "/select-company") {
    await go("/api/auth/organization/set-active", { organizationId: opts.company });
    url = await nextUrl(await go("/api/auth/oauth2/continue", { postLogin: true, oauth_query: url.search.slice(1) }));
  }
  if (url.pathname === "/consent") {
    url = await nextUrl(await go("/api/auth/oauth2/consent", { accept: true, oauth_query: url.search.slice(1) }));
  }
  const exchange = async (fields: Record<string, string>) => {
    const res = await worker.fetch(`${ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": `198.51.100.${nextIp++}` },
      body: new URLSearchParams({ client_id, resource: `${ORIGIN}/mcp`, ...fields }),
    });
    return (await res.json()) as { access_token: string; refresh_token: string };
  };
  const tokens = await exchange({
    grant_type: "authorization_code", code: url.searchParams.get("code")!, redirect_uri: REDIRECT, code_verifier: verifier,
  });
  expect(tokens.access_token).toBeTruthy();
  return { ...tokens, refresh: () => exchange({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }) };
}

const rpc = (token: string | undefined, name: string, args: object = {}) =>
  worker.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });

async function call(token: string, name: string, args: object = {}) {
  const res = await rpc(token, name, args);
  const raw = await res.text();
  expect(res.status, raw).toBe(200);
  const json = raw.startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data:"))!.slice(5);
  const { result } = JSON.parse(json) as { result: { content: { text: string }[]; isError?: boolean } };
  return { text: result.content[0]!.text, isError: !!result.isError };
}

describe("discovery", () => {
  it("answers 401 pointing at the protected-resource metadata", async () => {
    const res = await rpc(undefined, "list_notes");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    expect((await rpc("not-a-token", "list_notes")).status).toBe(401);
  });

  it("refuses a foreign Origin on /mcp", async () => {
    const res = await worker.fetch(`${ORIGIN}/mcp`, { method: "POST", headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
  });

  it("publishes resource and authorization server metadata", async () => {
    const resource = await (await worker.fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(resource).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [`${ORIGIN}/api/auth`] });
    const server = await (await worker.fetch(`${ORIGIN}/.well-known/oauth-authorization-server/api/auth`)).json();
    expect(server).toMatchObject({
      issuer: `${ORIGIN}/api/auth`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("serves the browser pages unframeable, and blocks the non-OAuth token route", async () => {
    for (const path of ["/login", "/select-company", "/consent"]) {
      const res = await worker.fetch(ORIGIN + path);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-frame-options")).toBe("DENY");
    }
    expect((await worker.fetch(`${ORIGIN}/api/auth/token`)).status).toBe(404);
  });
});

describe("tenancy and roles", () => {
  it("keeps notes private, enforces roles, and honours the chosen company", async () => {
    const alice = browser();
    const bob = browser();
    const a = await connect(alice, "alice@example.com");
    const b = await connect(bob, "bob@example.com");

    const created = await call(a.access_token, "create_note", { title: "Secret", body: "Alice only" });
    const id = /ID: ([0-9a-f-]{36})/.exec(created.text)![1]!;
    expect((await call(a.access_token, "get_note", { id })).text).toContain("Alice only");
    expect((await call(b.access_token, "get_note", { id })).isError).toBe(true);
    expect((await call(b.access_token, "delete_note", { id })).isError).toBe(true);
    expect((await call(b.access_token, "list_notes")).text).toBe("No matching notes.");
    const { keys } = await env.NOTES.list();
    expect(keys[0]!.name).toMatch(new RegExp(`^org:[^:]+:user:[^:]+:note:${id}$`));

    // Alice (admin) invites Bob into her company as a member.
    const [org] = (await (await alice("/api/auth/organization/list")).json()) as { id: string }[];
    const invitation = (await (
      await alice("/api/auth/organization/invite-member", { email: "bob@example.com", role: "member" })
    ).json()) as { id: string };
    expect((await bob("/api/auth/organization/accept-invitation", { invitationId: invitation.id })).status).toBe(200);

    const member = await connect(bob, "bob@example.com", { signUp: false, company: org!.id });
    const denied = await call(member.access_token, "list_company_members");
    expect(denied).toMatchObject({ isError: true });
    expect(denied.text).toContain("403");
    expect((await call(member.access_token, "get_note", { id })).isError).toBe(true);
    expect((await call(a.access_token, "list_company_members")).text).toContain("bob@example.com");
    // Bob's earlier token still points at his personal company, where he is admin.
    expect((await call(b.access_token, "list_company_members")).text).not.toContain("alice@example.com");

    // A refreshed token keeps the company; removal takes effect immediately.
    const refreshed = await member.refresh();
    expect((await call(refreshed.access_token, "list_company_members")).text).toContain("403");
    await alice("/api/auth/organization/remove-member", { memberIdOrEmail: "bob@example.com" });
    expect((await rpc(refreshed.access_token, "list_notes")).status).toBe(403);
  });
});
