DO $$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['categories', 'customers', 'products', 'orders', 'order_items']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_select ON public.%I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_insert ON public.%I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_update ON public.%I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_delete ON public.%I', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I
       AS PERMISSIVE FOR ALL TO PUBLIC
       USING (org_id = current_setting(''app.tenant_id'', true))
       WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      table_name
    );
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_business_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'TRUNCATE is disabled for business tables'
    USING ERRCODE = '42501';
END;
$$;

DO $$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['categories', 'customers', 'products', 'orders', 'order_items']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS prevent_truncate ON public.%I', table_name);
    EXECUTE format(
      'CREATE TRIGGER prevent_truncate
       BEFORE TRUNCATE ON public.%I
       FOR EACH STATEMENT
       EXECUTE FUNCTION public.reject_business_truncate()',
      table_name
    );
  END LOOP;
END;
$$;

REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC, stockroom_connector;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging FROM PUBLIC, stockroom_connector;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $$
DECLARE
  relation_name TEXT;
BEGIN
  FOR relation_name IN
    SELECT format('%I.%I', ns.nspname, relation.relname)
    FROM pg_class relation
    JOIN pg_namespace ns ON ns.oid = relation.relnamespace
    WHERE ns.nspname IN ('public', 'staging')
      AND relation.relkind IN ('v', 'm')
  LOOP
    EXECUTE format(
      'REVOKE SELECT ON TABLE %s FROM PUBLIC, stockroom_connector',
      relation_name
    );
  END LOOP;
END;
$$;
