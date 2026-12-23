-- C1 (ADR-046): the call-center CRM. Additive: seven new tables, nothing existing changes.
-- crm_calls is append-only (trigger, as the other append-only tables). The option values
-- staff pick from are seeded here and stay data (crm_options, CLAUDE.md rule #10).
-- Rollback (only while the CRM holds no data worth keeping):
--   DROP TABLE crm_tasks, crm_appointments, crm_missed_calls, crm_calls, crm_inquiries, crm_contacts, crm_options;
CREATE TABLE "crm_appointments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"contact_id" uuid NOT NULL,
	"inquiry_id" uuid,
	"external_system" text,
	"external_ref" text,
	"branch_option_id" uuid NOT NULL,
	"doctor_name" text,
	"starts_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'booked' NOT NULL,
	"reconciliation" text DEFAULT 'unchecked' NOT NULL,
	"visit_id" uuid,
	"rescheduled_from_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_appointments_status_check" CHECK ("crm_appointments"."status" IN ('booked', 'confirmed', 'attended', 'no_show', 'cancelled', 'rescheduled')),
	CONSTRAINT "crm_appointments_reconciliation_check" CHECK ("crm_appointments"."reconciliation" IN ('unchecked', 'matched', 'mismatch')),
	CONSTRAINT "crm_appointments_external_system_check" CHECK ("crm_appointments"."external_system" IS NULL OR "crm_appointments"."external_system" IN ('CLINICY'))
);
--> statement-breakpoint
CREATE TABLE "crm_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"contact_id" uuid NOT NULL,
	"inquiry_id" uuid,
	"direction" text NOT NULL,
	"outcome" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_calls_direction_check" CHECK ("crm_calls"."direction" IN ('inbound', 'outbound')),
	CONSTRAINT "crm_calls_outcome_check" CHECK ("crm_calls"."outcome" IN ('no_answer', 'busy', 'interested', 'booked', 'answered', 'referred', 'not_interested', 'wrong_number'))
);
--> statement-breakpoint
CREATE TABLE "crm_contacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"full_name" text NOT NULL,
	"phone_display" text NOT NULL,
	"phone_key" text NOT NULL,
	"language" text DEFAULT 'ar' NOT NULL,
	"owner_user_id" uuid,
	"no_marketing" boolean DEFAULT false NOT NULL,
	"patient_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_contacts_language_check" CHECK ("crm_contacts"."language" IN ('ar', 'en'))
);
--> statement-breakpoint
CREATE TABLE "crm_inquiries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"contact_id" uuid NOT NULL,
	"interest_option_id" uuid NOT NULL,
	"source_option_id" uuid NOT NULL,
	"channel_option_id" uuid NOT NULL,
	"branch_option_id" uuid NOT NULL,
	"campaign" text,
	"status" text DEFAULT 'new' NOT NULL,
	"after_hours" boolean DEFAULT false NOT NULL,
	"lost_reason_option_id" uuid,
	"closed_note" text,
	"retry_on" date,
	"transfer_to_branch_option_id" uuid,
	"transfer_requested_by" uuid,
	"transfer_requested_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_inquiries_status_check" CHECK ("crm_inquiries"."status" IN ('new', 'contacted', 'interested', 'booked', 'attended', 'answered', 'lost')),
	CONSTRAINT "crm_inquiries_lost_reason_check" CHECK ("crm_inquiries"."status" <> 'lost' OR "crm_inquiries"."lost_reason_option_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "crm_missed_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"phone_display" text NOT NULL,
	"phone_key" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"contact_id" uuid
);
--> statement-breakpoint
CREATE TABLE "crm_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"list_code" text NOT NULL,
	"label" text NOT NULL,
	"label_en" text,
	"group_label" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_options_list_code_check" CHECK ("crm_options"."list_code" IN ('branch', 'interest', 'source', 'channel', 'lost_reason', 'wrong_number_reason', 'answered_topic', 'referral_kind'))
);
--> statement-breakpoint
CREATE TABLE "crm_tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"contact_id" uuid NOT NULL,
	"inquiry_id" uuid,
	"reason" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"owner_user_id" uuid,
	"team" text,
	"status" text DEFAULT 'open' NOT NULL,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"done_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_tasks_status_check" CHECK ("crm_tasks"."status" IN ('open', 'done', 'cancelled')),
	CONSTRAINT "crm_tasks_team_check" CHECK ("crm_tasks"."team" IS NULL OR "crm_tasks"."team" IN ('doctor', 'supervisor'))
);
--> statement-breakpoint
ALTER TABLE "crm_appointments" ADD CONSTRAINT "crm_appointments_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_appointments" ADD CONSTRAINT "crm_appointments_inquiry_id_crm_inquiries_id_fk" FOREIGN KEY ("inquiry_id") REFERENCES "public"."crm_inquiries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_appointments" ADD CONSTRAINT "crm_appointments_branch_option_id_crm_options_id_fk" FOREIGN KEY ("branch_option_id") REFERENCES "public"."crm_options"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_appointments" ADD CONSTRAINT "crm_appointments_visit_id_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."visits"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_appointments" ADD CONSTRAINT "crm_appointments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_appointments" ADD CONSTRAINT "crm_appointments_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_calls" ADD CONSTRAINT "crm_calls_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_calls" ADD CONSTRAINT "crm_calls_inquiry_id_crm_inquiries_id_fk" FOREIGN KEY ("inquiry_id") REFERENCES "public"."crm_inquiries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_calls" ADD CONSTRAINT "crm_calls_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_interest_option_id_crm_options_id_fk" FOREIGN KEY ("interest_option_id") REFERENCES "public"."crm_options"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_source_option_id_crm_options_id_fk" FOREIGN KEY ("source_option_id") REFERENCES "public"."crm_options"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_channel_option_id_crm_options_id_fk" FOREIGN KEY ("channel_option_id") REFERENCES "public"."crm_options"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_branch_option_id_crm_options_id_fk" FOREIGN KEY ("branch_option_id") REFERENCES "public"."crm_options"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_lost_reason_option_id_crm_options_id_fk" FOREIGN KEY ("lost_reason_option_id") REFERENCES "public"."crm_options"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_transfer_to_branch_option_id_crm_options_id_fk" FOREIGN KEY ("transfer_to_branch_option_id") REFERENCES "public"."crm_options"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_transfer_requested_by_users_id_fk" FOREIGN KEY ("transfer_requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_inquiries" ADD CONSTRAINT "crm_inquiries_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_missed_calls" ADD CONSTRAINT "crm_missed_calls_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_missed_calls" ADD CONSTRAINT "crm_missed_calls_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_missed_calls" ADD CONSTRAINT "crm_missed_calls_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_options" ADD CONSTRAINT "crm_options_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_inquiry_id_crm_inquiries_id_fk" FOREIGN KEY ("inquiry_id") REFERENCES "public"."crm_inquiries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "crm_appointments_starts_idx" ON "crm_appointments" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "crm_appointments_contact_idx" ON "crm_appointments" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "crm_appointments_external_idx" ON "crm_appointments" USING btree ("external_system","external_ref");--> statement-breakpoint
CREATE INDEX "crm_calls_contact_created_idx" ON "crm_calls" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE INDEX "crm_contacts_phone_key_idx" ON "crm_contacts" USING btree ("phone_key");--> statement-breakpoint
CREATE INDEX "crm_contacts_lower_name_idx" ON "crm_contacts" USING btree (lower("full_name"));--> statement-breakpoint
CREATE INDEX "crm_contacts_patient_idx" ON "crm_contacts" USING btree ("patient_id");--> statement-breakpoint
CREATE INDEX "crm_contacts_owner_idx" ON "crm_contacts" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "crm_inquiries_contact_idx" ON "crm_inquiries" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "crm_inquiries_status_created_idx" ON "crm_inquiries" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "crm_missed_calls_key_idx" ON "crm_missed_calls" USING btree ("phone_key");--> statement-breakpoint
CREATE INDEX "crm_missed_calls_occurred_idx" ON "crm_missed_calls" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "crm_options_list_lower_label_idx" ON "crm_options" USING btree ("list_code",lower("label"));--> statement-breakpoint
CREATE INDEX "crm_tasks_status_due_idx" ON "crm_tasks" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "crm_tasks_contact_idx" ON "crm_tasks" USING btree ("contact_id");--> statement-breakpoint
CREATE TRIGGER crm_calls_no_update_delete BEFORE UPDATE OR DELETE ON crm_calls
FOR EACH ROW EXECUTE FUNCTION r4_prevent_update_delete();--> statement-breakpoint
INSERT INTO crm_options (list_code, label, label_en, group_label, sort_order) VALUES
('branch', 'الرياض', 'Riyadh', NULL, 10),
('branch', 'الدمام', 'Dammam', NULL, 20),
('branch', 'جدة', 'Jeddah', NULL, 30),
('interest', 'دوالي الساقين', 'Leg varicose veins', 'عيادة الدوالي', 10),
('interest', 'دوالي الخصية', 'Varicocele', 'العيادة الرجالية', 20),
('interest', 'ألياف الرحم', 'Uterine fibroids', 'العيادة النسائية', 30),
('interest', 'القدم السكري والغرغرينا', 'Diabetic foot and gangrene', 'عيادة القدم السكري', 40),
('interest', 'الدماغ والعمود الفقري', 'Brain and spine', NULL, 50),
('interest', 'يحتاج مساعدة في الاختيار', 'Needs help choosing', NULL, 60),
('source', 'إعلان جوجل', 'Google ad', NULL, 10),
('source', 'سناب شات', 'Snapchat', NULL, 20),
('source', 'تيك توك', 'TikTok', NULL, 30),
('source', 'إنستغرام', 'Instagram', NULL, 40),
('source', 'الموقع الإلكتروني', 'Website', NULL, 50),
('source', 'من مريض', 'Patient referral', NULL, 60),
('source', 'من طبيب', 'Doctor referral', NULL, 70),
('source', 'لا يعرف', 'Does not know', NULL, 80),
('channel', 'الرقم الموحد', 'Unified number', NULL, 10),
('channel', 'واتساب', 'WhatsApp', NULL, 20),
('channel', 'نموذج الموقع', 'Website form', NULL, 30),
('channel', 'هاتف الفرع', 'Branch phone', NULL, 40),
('channel', 'زيارة للعيادة', 'Walk-in', NULL, 50),
('lost_reason', 'السعر', 'Price', NULL, 10),
('lost_reason', 'الموعد غير مناسب', 'Time not suitable', NULL, 20),
('lost_reason', 'الطبيب غير متوفر', 'Doctor not available', NULL, 30),
('lost_reason', 'بعيد عن الفرع', 'Too far from the branch', NULL, 40),
('lost_reason', 'اختار جهة أخرى', 'Chose another provider', NULL, 50),
('lost_reason', 'ليس الآن', 'Not now', NULL, 60),
('lost_reason', 'أخرى', 'Other', NULL, 70),
('wrong_number_reason', 'الرقم لشخص آخر', 'Someone else''s number', NULL, 10),
('wrong_number_reason', 'الرقم مغلق', 'Number switched off', NULL, 20),
('wrong_number_reason', 'رقم ناقص', 'Incomplete number', NULL, 30),
('answered_topic', 'السعر', 'Price', NULL, 10),
('answered_topic', 'الموقع والدوام', 'Location and hours', NULL, 20),
('answered_topic', 'التأمين', 'Insurance', NULL, 30),
('answered_topic', 'معلومات عن الإجراء', 'About the procedure', NULL, 40),
('answered_topic', 'أخرى', 'Other', NULL, 50),
('referral_kind', 'سؤال طبي', 'Medical question', NULL, 10),
('referral_kind', 'شكوى', 'Complaint', NULL, 20),
('referral_kind', 'طلب تقرير أو مستند', 'Report or document request', NULL, 30);
