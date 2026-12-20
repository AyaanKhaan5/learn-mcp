import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, originValidationResponse } from "@modelcontextprotocol/server";
import { type Auth, ORG_CLAIM, baseUrl, createAuth, mcpResource } from "./auth";
import { resolveIdentity } from "./identity";
import { page } from "./pages";
import { createServer } from "./server";

let cached: Auth | undefined;

// Only configuration is cached, never a caller's identity. It is stored after
// initialisation so no request awaits I/O started by another one.
async function getAuth(env: Env): Promise<Auth> {
  if (cached) return cached;
  const auth = createAuth(env);
  await auth.$context;
  return (cached = auth);
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return (await getAuth(env)).handler(request);
    }
    if (pathname === "/login" || pathname === "/select-company" || pathname === "/consent") {
      return page(pathname);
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
        const who =
          claims.sub && typeof orgId === "string" ? await resolveIdentity(env.DB, claims.sub, orgId) : null;
        if (!who) return new Response("Forbidden: you are not a member of this company.", { status: 403 });
        return createMcpHandler(() => createServer(env, who)).fetch(req);
      },
      { resource: mcpResource(env) },
    );
    return protectedMcp(request);
  },
} satisfies ExportedHandler<Env>;
