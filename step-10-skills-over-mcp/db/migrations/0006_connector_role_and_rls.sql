CREATE ROLE stockroom_connector WITH LOGIN NOBYPASSRLS;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_connector', current_database());
END;
$$;

GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;
REVOKE CREATE ON SCHEMA public, staging FROM stockroom_connector;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.categories, public.customers, public.products, public.orders, public.order_items
  TO stockroom_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA staging TO stockroom_connector;

DO $$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['categories', 'customers', 'products', 'orders', 'order_items']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);

    EXECUTE format(
      'CREATE POLICY tenant_select ON public.%I FOR SELECT USING (
        org_id = NULLIF(current_setting(''app.tenant_id'', true), '''')
        OR (
          org_id = ''demo-stockroom''
          AND current_setting(''app.allow_demo_seed'', true) = ''true''
        )
      )',
      table_name
    );
    EXECUTE format(
      'CREATE POLICY tenant_insert ON public.%I FOR INSERT WITH CHECK (
        org_id = NULLIF(current_setting(''app.tenant_id'', true), '''')
      )',
      table_name
    );
    EXECUTE format(
      'CREATE POLICY tenant_update ON public.%I FOR UPDATE
        USING (org_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))
        WITH CHECK (org_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      table_name
    );
    EXECUTE format(
      'CREATE POLICY tenant_delete ON public.%I FOR DELETE USING (
        org_id = NULLIF(current_setting(''app.tenant_id'', true), '''')
      )',
      table_name
    );
  END LOOP;
END;
$$;
