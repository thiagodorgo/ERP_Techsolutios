BEGIN;
CREATE TABLE "financial_title_classification_actions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "client_action_id" TEXT NOT NULL,
  "request_hash" TEXT NOT NULL,
  "title_id" UUID NOT NULL,
  "cost_center_id" UUID NOT NULL,
  "origin_category_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "financial_title_classification_actions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "financial_title_classification_actions_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_title_classification_actions_title_fkey" FOREIGN KEY ("tenant_id", "title_id") REFERENCES "financial_titles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_title_classification_actions_center_fkey" FOREIGN KEY ("tenant_id", "cost_center_id") REFERENCES "cost_centers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "financial_title_classification_actions_origin_fkey" FOREIGN KEY ("origin_category_id") REFERENCES "financial_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "financial_title_classification_actions_actor_key" ON "financial_title_classification_actions"("tenant_id", "actor_user_id", "client_action_id");
ALTER TABLE "financial_title_classification_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_title_classification_actions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "financial_title_classification_actions" USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
COMMIT;
