-- C1 (ADR-046 follow-up): a "doctor" list in crm_options, so the clinic's doctors are offered
-- as one-tap choices when a Clinicy booking is recorded. The booking still stores the name as text.
-- Additive: only widens the list_code CHECK. Rollback: retire or remove the 'doctor' rows, then
-- re-create the CHECK without 'doctor'.
ALTER TABLE "crm_options" DROP CONSTRAINT "crm_options_list_code_check";--> statement-breakpoint
ALTER TABLE "crm_options" ADD CONSTRAINT "crm_options_list_code_check" CHECK ("crm_options"."list_code" IN ('branch', 'interest', 'source', 'channel', 'lost_reason', 'wrong_number_reason', 'answered_topic', 'referral_kind', 'doctor'));