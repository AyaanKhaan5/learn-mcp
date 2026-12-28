interface Env {
  HYPERDRIVE_SHARED: Hyperdrive;
  HYPERDRIVE_ENTERPRISE?: Hyperdrive;
  TENANT_SETTINGS: KVNamespace;
  AI: Ai;
  BETTER_AUTH_SECRET: string;
  EMBEDDINGS_MODE?: "test" | "workers-ai";
  SSO_TRUSTED_IDP_ORIGINS?: string;
}
