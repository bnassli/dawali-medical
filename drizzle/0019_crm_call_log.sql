-- C1 first release, step 1 (ADR-046 follow-up): the call log reads one day of calls.
-- Additive. Rollback: DROP INDEX crm_calls_created_idx;
CREATE INDEX "crm_calls_created_idx" ON "crm_calls" USING btree ("created_at");