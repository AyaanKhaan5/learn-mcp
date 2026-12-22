interface Env {
  HYPERDRIVE_SHARED: Hyperdrive;
  HYPERDRIVE_ENTERPRISE?: Hyperdrive;
  TENANT_SETTINGS: KVNamespace;
  SSO_TRUSTED_IDP_ORIGINS?: string;
}
