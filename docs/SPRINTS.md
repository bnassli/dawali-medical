# Delivery Plan

## Completed
Sprint 1: foundation, env, DB/migrations, auth, users/roles foundation, patients, visits, patient search, Patient Chart shell, audit foundation.
Sprint 2: dynamic option lists, +Add, free text, auto-save, audit, Subj Complaints Habits.
Sprint 3A: Past Medical Hx, Assessment Plan+ (data-driven clinical tabs; ADR-027; PROMPT_SPRINT_3A.md).
R1a: Persistent Patient Header, Patient Search, V1 Create/Edit Patient, Inactive patients (ADR-028).
R1b: Clinical tabs and Patient Search matched to the SonoSoft screens (ADR-029; PROMPT_R1B.md).
R2: Treatment Plan — one plan per patient, SonoSoft layout, rows cancelled not deleted (ADR-030; PROMPT_R2.md).
R3 (part 1): Laser Ablation and Follow Up Office Visit in SonoSoft layout (ADR-031). R3b: Post EVLT Comp Follow Up (ADR-032). The Comprehensive / General Clinical Exam follows (screenshot needed).
R4: Diagram engine — Create Leg / Vein Diagram, in-app editor, versions, private files (ADR-033). Real base templates needed.
R5: Report engine — Template 1 / Template 2 .docx from the chart, preview, draft/final/amended (ADR-034). Logo and signatures needed.

## V1 reconciliation (current plan)
Source: `docs/FINAL_V1_REQUIREMENTS_RECONCILIATION.md` §15. It supersedes the former
Sprint 3B–7 plan (Treatment Plan, Follow Up/Laser, diagrams, reports, iCare), whose scope
is carried into the phases below. One phase at a time, each on its own branch/PR.

R1a: Persistent Patient Header, Patient Search, V1 Create/Edit Patient, Inactive patients (ADR-028).
R1b: Clinical UI reconciliation — Past Medical Hx female-specific statement; Assessment Plan+ ordered Impression/Recommendation rows, Impr for Init Venous Interp, structured stockings measurements; Subj Complaints Habits relabelling, checkbox correction and grouping.
R2: Treatment Plan (repeatable ordered rows; additive migration; no Inventory).
R3: Follow Up Office Visit, Laser Ablation, Comprehensive / General Clinical Exam.
R4: Diagram engine (Create Leg Diagram / Create Vein Diagram, versioned, no overwrite).
R5: Report engine (Template 1 and 2, editable DOCX, lifecycle, patient file indexing).
R6a: Clinic-server deployment kit (Docker, HTTPS, backups/restore) — ADR-036, docs/DEPLOYMENT.md.
I2: Materials-used reports by period, doctor, product and patient, with cost and Excel export — ADR-037.
I3a: Inventory section — own navigation, Arabic/English, overview, stock, product catalogue (minimum level, barcode), stock counts (opening balance) — ADR-038.
I3b: Nurse quick issue screen (FEFO), movements log, reports in Arabic, barcode scanning.
I4: Procedure kits — the nurse records a procedure's usual materials in one step (FEFO, never expired, all or nothing) — ADR-042.
I5: Returns to supplier and disposals — one append-only document per return/disposal, all lines or none, value at invoice cost — ADR-043.
I6: Cost per procedure — materials report by procedure (kit) and by visit: average, range, by doctor, Excel — ADR-044.
R5b: Reports read Past Venous Hx and Initial US Exam (first draft of Template 2) — ADR-045.
C1: Call-center CRM — callers and inquiries, one-tap call outcomes and follow-ups, Clinicy appointments followed (confirm, attendance, no-show, match), Today list, branches, Arabic/English — ADR-046. Next: C2 booking inside Dawali; then follow-up after procedures, campaigns and ROI, website/ad/WhatsApp integrations.
R6: iCare integration (manual external identifier, then connector/sync), staging validation, deployment hardening.

I1: Inventory — Operations store first: scanned invoices read by AI and reviewed, batches/expiry (FEFO), ledger, transfers, opening balances, materials used per patient and doctor (ADR-035).
