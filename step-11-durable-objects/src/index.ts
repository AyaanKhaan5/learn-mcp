import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, originValidationResponse } from "@modelcontextprotocol/server";
import * as z from "zod";
import { type Auth, ORG_CLAIM, baseUrl, createAuth, getOrganizationAdapter, mcpResource } from "./auth";
import { resolveTenantContext } from "./tenant";
import { page } from "./pages";
import { createServer } from "./server";

export { UserState } from "./user-state";

let cached: Auth | undefined;

// Only configuration is cached, never a caller's identity. It is stored after
// initialisation so no request awaits I/O started by another one.
async function getAuth(env: Env): Promise<Auth> {
  if (cached) return cached;
  const auth = await createAuth(env);
  await auth.$context;
  return (cached = auth);
}

const InvitationAcceptanceSchema = z.object({
  invitationId: z.string().trim().min(1).max(128),
}).strict();
const CompanySSORegistrationSchema = z.object({
  providerId: z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{2,63}$/),
  issuer: z.url().refine((value) => new URL(value).protocol === "https:", "The OIDC issuer must use HTTPS."),
  domain: z.string().trim().toLowerCase().regex(
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    "Enter one email domain without an @ sign.",
  ),
  clientId: z.string().trim().min(1).max(256),
  clientSecret: z.string().min(1).max(2048),
}).strict();

async function acceptInvitation(request: Request, env: Env, auth: Auth): Promise<Response> {
  const origin = request.headers.get("origin");
  let sameOrigin = false;
  try {
    if (origin) sameOrigin = new URL(origin).origin === new URL(baseUrl(env)).origin;
  } catch {
    sameOrigin = false;
  }
  if (!sameOrigin) {
    return Response.json({ error: "Forbidden: invitation acceptance must come from this server." }, { status: 403 });
  }
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return Response.json({ error: "Expected a JSON request." }, { status: 415 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json({ error: "The invitation request is not valid JSON." }, { status: 400 });
  }
  const parsed = InvitationAcceptanceSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json({ error: "A valid invitation ID is required." }, { status: 400 });
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return Response.json({ error: "Sign in before accepting this invitation." }, { status: 401 });
  }
  if (!session.user.emailVerified) {
    return Response.json({ error: "Verify your email before accepting an invitation." }, { status: 403 });
  }

  const adapter = await getOrganizationAdapter(auth);
  const invitation = await adapter.findOne<{
    email: string;
    status: string;
    expiresAt: Date | string;
  }>({
    model: "invitation",
    where: [{ field: "id", value: parsed.data.invitationId }],
  });
  const expiresAt = invitation ? new Date(invitation.expiresAt).getTime() : Number.NaN;
  if (
    !invitation ||
    invitation.status !== "pending" ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now()
  ) {
    return Response.json({ error: "This invitation is missing, expired, or no longer pending." }, { status: 404 });
  }
  if (invitation.email.trim().toLowerCase() !== session.user.email.trim().toLowerCase()) {
    return Response.json({ error: "Sign in with the verified email address this invitation was sent to." }, { status: 403 });
  }

  try {
    await auth.api.acceptInvitation({
      body: { invitationId: parsed.data.invitationId },
      headers: request.headers,
    });
    return Response.json({ accepted: true });
  } catch {
    console.error("Invitation acceptance failed");
    return Response.json({ error: "The invitation could not be accepted. Check that it is still pending and try again." }, { status: 409 });
  }
}

async function registerCompanySSO(request: Request, env: Env, auth: Auth): Promise<Response> {
  const origin = request.headers.get("origin");
  let sameOrigin = false;
  try {
    if (origin) sameOrigin = new URL(origin).origin === new URL(baseUrl(env)).origin;
  } catch {
    sameOrigin = false;
  }
  if (!sameOrigin) {
    return Response.json({ message: "Forbidden: SSO setup must come from this server." }, { status: 403 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json({ message: "The SSO registration request is not valid JSON." }, { status: 400 });
  }
  const parsed = CompanySSORegistrationSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json({ message: "Provide a valid provider ID, HTTPS issuer, email domain, client ID, and client secret." }, { status: 400 });
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return Response.json({ message: "Sign in as an organization admin before configuring SSO." }, { status: 401 });
  }
  const orgId = session.session.activeOrganizationId;
  if (!orgId) {
    return Response.json({ message: "Choose an organization before configuring its SSO provider." }, { status: 400 });
  }
  const tenant = await resolveTenantContext(env.DB, session.user.id, orgId);
  if (!tenant || tenant.role !== "admin") {
    return Response.json({ message: "403 Forbidden: only a current admin of the selected organization can configure SSO." }, { status: 403 });
  }

  const trustedOrigins = (env.SSO_TRUSTED_IDP_ORIGINS ?? "")
    .split(",")
    .map((trustedOrigin) => trustedOrigin.trim())
    .filter(Boolean);
  const issuerOrigin = new URL(parsed.data.issuer).origin;
  if (!trustedOrigins.includes(issuerOrigin)) {
    return Response.json({
      message: `The issuer origin ${issuerOrigin} is not approved. Add it and any separate discovery, token, or JWKS origins to SSO_TRUSTED_IDP_ORIGINS first.`,
    }, { status: 400 });
  }

  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  const forwardedRequest = new Request(new URL("/api/auth/sso/register", request.url), {
    method: "POST",
    headers,
    body: JSON.stringify({
      providerId: parsed.data.providerId,
      issuer: parsed.data.issuer,
      domain: parsed.data.domain,
      organizationId: tenant.orgId,
      oidcConfig: {
        clientId: parsed.data.clientId,
        clientSecret: parsed.data.clientSecret,
        scopes: ["openid", "email", "profile"],
        pkce: true,
      },
    }),
  });
  return auth.handler(forwardedRequest);
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/auth/sso/register" && request.method === "POST") {
      return registerCompanySSO(request, env, await getAuth(env));
    }
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return (await getAuth(env)).handler(request);
    }
    if (
      pathname === "/login" ||
      pathname === "/select-company" ||
      pathname === "/consent" ||
      pathname === "/company-sso" ||
      pathname === "/sso/complete"
    ) {
      return page(pathname);
    }
    if (pathname === "/accept-invitation" && request.method === "GET") {
      return page(pathname);
    }
    if (pathname === "/invitations/accept" && request.method === "POST") {
      return acceptInvitation(request, env, await getAuth(env));
    }
    if (pathname !== "/mcp") return new Response("Not found", { status: 404 });

    // DNS-rebinding defence: a request carrying a foreign Origin is refused.
    const allowedOrigins = [new URL(baseUrl(env)).hostname, "claude.ai", "chatgpt.com"];
    const badOrigin = originValidationResponse(request, allowedOrigins);
    if (badOrigin) return badOrigin;

    const protectedMcp = requireMcpAuth(
      await getAuth(env),
      async (req, claims) => {
        const orgId = claims[ORG_CLAIM];
        const tenant =
          claims.sub && typeof orgId === "string"
            ? await resolveTenantContext(env.DB, claims.sub, orgId)
            : null;
        if (!tenant) return new Response("Forbidden: you are not a member of this company.", { status: 403 });
        const auth = await getAuth(env);
        const adapter = await getOrganizationAdapter(auth);
        return createMcpHandler(async () => await createServer(env, tenant, adapter), {
          onerror: (error) => console.error("MCP request failed", error),
        }).fetch(req);
      },
      { resource: mcpResource(env) },
    );
    return protectedMcp(request);
  },
} satisfies ExportedHandler<Env>;
