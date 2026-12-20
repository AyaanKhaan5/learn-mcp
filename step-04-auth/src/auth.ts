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
}

export const baseUrl = (env: { BETTER_AUTH_URL: string }) => env.BETTER_AUTH_URL.replace(/\/+$/, "");
export const mcpResource = (env: { BETTER_AUTH_URL: string }) => `${baseUrl(env)}/mcp`;

export function createAuth(env: AuthConfig) {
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

export type Auth = ReturnType<typeof createAuth>;
