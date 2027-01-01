import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type AuthContext, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";

export const ORG_CLAIM = "org_id";

export interface AuthConfig {
  DB: NonNullable<BetterAuthOptions["database"]>;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  SSO_TRUSTED_IDP_ORIGINS?: string;
}

export const baseUrl = (env: { BETTER_AUTH_URL: string }) => env.BETTER_AUTH_URL.replace(/\/+$/, "");
export const mcpResource = (env: { BETTER_AUTH_URL: string }) => `${baseUrl(env)}/mcp`;

export async function createAuth(env: AuthConfig) {
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be set to at least 32 characters");
  }

  const membershipsOf = async (userId: string): Promise<{ organizationId: string }[]> => {
    const { adapter } = (await auth.$context) as unknown as AuthContext;
    return adapter.findMany<{ organizationId: string }>({
      model: "member",
      where: [{ field: "userId", value: userId }],
      sortBy: { field: "createdAt", direction: "asc" },
    });
  };

  const isOrganizationAdmin = async (userId: string): Promise<boolean> => {
    const { adapter } = (await auth.$context) as unknown as AuthContext;
    const memberships = await adapter.findMany<{ role: string }>({
      model: "member",
      where: [{ field: "userId", value: userId }],
    });
    return memberships.some((membership) =>
      membership.role.split(",").map((role) => role.trim()).includes("admin"),
    );
  };

  const trustedIdpOrigins = [...new Set(
    (env.SSO_TRUSTED_IDP_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean)
      .map((origin) => {
        const parsed = new URL(origin);
        if (parsed.protocol !== "https:" || parsed.origin !== origin) {
          throw new Error("SSO_TRUSTED_IDP_ORIGINS must contain HTTPS origins without paths.");
        }
        return parsed.origin;
      }),
  )];
  const ssoPlugin = trustedIdpOrigins.length > 0
    ? (await import("@better-auth/sso")).sso({
      domainVerification: { enabled: true },
      organizationProvisioning: { defaultRole: "member" },
      providersLimit: async (user) => (await isOrganizationAdmin(user.id) ? 10 : 0),
    })
    : null;

  // First sign-in creates a personal company. Returns the user's oldest company.
  const ensureCompany = async (userId: string): Promise<string> => {
    const [existing] = await membershipsOf(userId);
    if (existing) return existing.organizationId;
    try {
      await auth.api.createOrganization({
        body: { name: "Personal company", slug: `personal-${userId.toLowerCase()}`, userId },
      });
    } catch (error) {
      // A concurrent sign-in may have created it first (the slug is unique).
      if ((await membershipsOf(userId)).length === 0) throw error;
    }
    return (await membershipsOf(userId))[0]!.organizationId;
  };

  const auth = betterAuth({
    baseURL: baseUrl(env), // public origin; the issuer is <origin>/api/auth
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET, // signs cookies and OAuth redirect parameters
    trustedOrigins: async (request) => {
      const appOrigin = new URL(baseUrl(env)).origin;
      if (!request) return [appOrigin];
      const { pathname } = new URL(request.url);
      const isSsoProviderRoute =
        pathname === "/api/auth/sso/register" ||
        pathname === "/api/auth/sso/update-provider" ||
        pathname === "/api/auth/sign-in/sso" ||
        pathname === "/api/auth/sso/callback" ||
        pathname.startsWith("/api/auth/sso/callback/");
      return isSsoProviderRoute ? [appOrigin, ...trustedIdpOrigins] : [appOrigin];
    },
    database: env.DB, // D1 holds sign-in data only
    emailAndPassword: { enabled: true, minPasswordLength: 12 },
    // Counters live in D1 because Worker memory is not shared between isolates.
    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    // The jwt plugin's /token endpoint would bypass OAuth; only /oauth2/token issues tokens.
    disabledPaths: ["/token"],
    databaseHooks: {
      session: {
        create: {
          before: async (session) => ({
            data: { ...session, activeOrganizationId: await ensureCompany(session.userId) },
          }),
        },
      },
    },
    plugins: [
      organization({ creatorRole: "admin" }), // roles used here: admin and member
      ...(ssoPlugin ? [ssoPlugin] : []),
      jwt(), // signs access tokens and publishes the keys at /api/auth/jwks
      mcp({
        resource: mcpResource(env), // audience of every access token
        loginPage: "/login",
        consentPage: "/consent",
        scopes: ["openid", "profile", "email", "offline_access"], // offline_access: refresh tokens
        // Dynamic Client Registration: deprecated fallback for clients without CIMD.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Users in several companies choose one while connecting.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, isContinuation }): Promise<boolean> =>
            !isContinuation && (await membershipsOf(user.id)).length > 1,
          // Stored with the grant, so refreshed tokens keep the same company.
          consentReferenceId: async ({ user, session }): Promise<string> => {
            const active = session.activeOrganizationId as string | null | undefined;
            const memberships: { organizationId: string }[] = await membershipsOf(user.id);
            return memberships.some((m) => m.organizationId === active)
              ? active!
              : ensureCompany(user.id);
          },
        },
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { [ORG_CLAIM]: referenceId } : {}),
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
  return auth;
}

export type Auth = Awaited<ReturnType<typeof createAuth>>;
export type OrganizationAdapter = Pick<
  AuthContext["adapter"],
  "findMany" | "findOne" | "create" | "update" | "delete" | "count"
>;

export async function getOrganizationAdapter(auth: Auth): Promise<AuthContext["adapter"]> {
  return ((await auth.$context) as unknown as AuthContext).adapter;
}
