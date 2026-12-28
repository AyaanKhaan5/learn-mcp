CREATE TABLE public.company_playbook (
  org_id TEXT PRIMARY KEY,
  sales_target NUMERIC(11, 2) NOT NULL CHECK (sales_target >= 0),
  product_terms TEXT NOT NULL,
  sign_off_steps TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_company_playbook ON public.company_playbook
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.company_playbook
  TO stockroom_connector;
