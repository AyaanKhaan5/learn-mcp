CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE public.policy_documents (
  org_id TEXT NOT NULL CHECK (length(btrim(org_id)) > 0),
  document_id TEXT NOT NULL CHECK (length(btrim(document_id)) > 0),
  title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE public.policy_passages (
  org_id TEXT NOT NULL CHECK (length(btrim(org_id)) > 0),
  document_id TEXT NOT NULL CHECK (length(btrim(document_id)) > 0),
  line INTEGER NOT NULL CHECK (line > 0),
  content TEXT NOT NULL CHECK (length(btrim(content)) > 0),
  embedding VECTOR(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES public.policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

ALTER TABLE public.products
  ADD COLUMN description TEXT,
  ADD COLUMN description_embedding VECTOR(1024);

UPDATE public.products
SET description = CASE name
  WHEN 'Thermal label roll' THEN 'Labels that print clear barcodes and product identifiers on thermal printers.'
  WHEN 'Shipping tape' THEN 'Clear adhesive tape for sealing cartons and parcels during dispatch.'
  WHEN 'Kraft mailer pack' THEN 'Reusable kraft paper mailers for shipping flat goods and printed materials.'
  WHEN 'A4 copy paper' THEN 'Standard white A4 paper for office printing, copying, and everyday records.'
  WHEN 'Permanent marker set' THEN 'Long-lasting markers for writing and labeling boxes, signs, and equipment.'
  WHEN 'Storage bin' THEN 'Stackable plastic containers for organizing stock in shelves and storerooms.'
  WHEN 'LED desk lamp' THEN 'Adjustable desk lighting for offices, packing stations, and reading areas.'
  WHEN 'Receipt paper roll' THEN 'Thermal paper rolls for point-of-sale receipts and transaction printers.'
  WHEN 'Packing bubble wrap' THEN 'Protective bubble wrapping for cushioning fragile products during shipping.'
  WHEN 'Shelf label holder' THEN 'Transparent holders that keep price and stock labels visible on retail shelves.'
  ELSE 'General retail product for stockroom purchasing and sales.'
END
WHERE description IS NULL;

ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_policy_documents ON public.policy_documents
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

CREATE POLICY tenant_policy_passages ON public.policy_passages
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.policy_documents, public.policy_passages
  TO stockroom_connector;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.products
  TO stockroom_connector;
