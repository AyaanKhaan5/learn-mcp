CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw_idx
  ON public.policy_passages
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw_idx
  ON public.products
  USING hnsw (description_embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64)
  WHERE description_embedding IS NOT NULL;
