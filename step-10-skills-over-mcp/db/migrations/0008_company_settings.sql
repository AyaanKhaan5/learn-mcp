CREATE TABLE public.company_settings (
  org_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month SMALLINT NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold NUMERIC(11, 2) NOT NULL CHECK (sales_threshold >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_company_settings ON public.company_settings
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.company_settings
  TO stockroom_connector;
