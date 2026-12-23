"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { CrmActionResult } from "../actions";
import { showCrmToast } from "./toast";
import {
  appointmentStatusAction,
  completeTaskAction,
  dismissMissedAction,
  reconcileAction,
  resolveTransferAction,
  setNoMarketingAction,
  setOptionActiveAction,
  setOwnerAction,
} from "../actions";

/** A button that runs one server action, shows its error inline and refreshes on success. */
function ActionButton({
  label,
  run,
  className,
  confirmText,
}: {
  label: string;
  run: () => Promise<CrmActionResult>;
  className?: string;
  confirmText?: string;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <button
        type="button"
        className={className ?? "small"}
        disabled={pending}
        onClick={() =>
          start(async () => {
            if (confirmText && !window.confirm(confirmText)) return;
            const r = await run();
            setError(r.ok ? null : r.message);
            if (r.ok) {
              showCrmToast(r.message);
              router.refresh();
            }
          })
        }
      >
        {label}
      </button>
      {error ? (
        <span role="alert" className="crm-msg bad">
          {error}
        </span>
      ) : null}
    </span>
  );
}

export function ClaimButton({ contactId, version, userId, label }: { contactId: string; version: number; userId: string; label: string }) {
  return <ActionButton className="soft small" label={label} run={() => setOwnerAction({ contactId, expectedVersion: version, ownerUserId: userId })} />;
}

export function OwnerButton({ contactId, version, ownerUserId, label, className }: { contactId: string; version: number; ownerUserId: string | null; label: string; className?: string }) {
  return <ActionButton className={className ?? "plain small"} label={label} run={() => setOwnerAction({ contactId, expectedVersion: version, ownerUserId })} />;
}

export function TransferButton({ inquiryId, version, accept, label }: { inquiryId: string; version: number; accept: boolean; label: string }) {
  return <ActionButton className={accept ? "soft small" : "plain small"} label={label} run={() => resolveTransferAction({ inquiryId, expectedVersion: version, accept })} />;
}

export function DismissMissedButton({ id, label }: { id: string; label: string }) {
  return <ActionButton className="plain small" label={label} run={() => dismissMissedAction({ id })} />;
}

export function MarketingButton({ contactId, version, noMarketing, label }: { contactId: string; version: number; noMarketing: boolean; label: string }) {
  return <ActionButton className="plain small" label={label} run={() => setNoMarketingAction({ contactId, expectedVersion: version, noMarketing })} />;
}

export function TaskDoneButton({ id, version, label }: { id: string; version: number; label: string }) {
  return <ActionButton className="soft small" label={label} run={() => completeTaskAction({ id, expectedVersion: version })} />;
}

export function AppointmentButton({
  id,
  version,
  status,
  label,
  className,
}: {
  id: string;
  version: number;
  status: "confirmed" | "attended" | "no_show" | "cancelled" | "booked";
  label: string;
  className?: string;
}) {
  return <ActionButton className={className ?? "plain small"} label={label} run={() => appointmentStatusAction({ id, expectedVersion: version, status })} />;
}

export function ReconcileButton({ id, version, value, label }: { id: string; version: number; value: "matched" | "mismatch" | "unchecked"; label: string }) {
  return <ActionButton className={value === "matched" ? "soft small" : "plain small"} label={label} run={() => reconcileAction({ id, expectedVersion: version, reconciliation: value })} />;
}

export function OptionActiveButton({ id, isActive, label }: { id: string; isActive: boolean; label: string }) {
  return <ActionButton className="plain small" label={label} run={() => setOptionActiveAction({ id, isActive })} />;
}
