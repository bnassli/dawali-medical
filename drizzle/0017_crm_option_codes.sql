-- C1 fixes (ADR-046): a stable code on the few CRM options the workflow recognises, so a
-- renamed option keeps working. The website-form channel is the first: its requests come
-- first among new inquiries on Today. Additive.
-- Rollback: DROP INDEX crm_options_list_code_idx; ALTER TABLE crm_options DROP COLUMN code;
ALTER TABLE "crm_options" ADD COLUMN "code" text;--> statement-breakpoint
CREATE UNIQUE INDEX "crm_options_list_code_idx" ON "crm_options" USING btree ("list_code","code") WHERE "crm_options"."code" IS NOT NULL;--> statement-breakpoint
UPDATE crm_options SET code = 'website_form' WHERE list_code = 'channel' AND label = 'نموذج الموقع';
