"use client";

import { useEffect, useState } from "react";

/** C1 (ADR-046): a short confirmation after each saved click, as in the prototype. */
export function showCrmToast(message: string): void {
  window.dispatchEvent(new CustomEvent("crm-toast", { detail: message }));
}

export function CrmToast() {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onToast = (e: Event) => {
      setMessage((e as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setMessage(null), 3000);
    };
    window.addEventListener("crm-toast", onToast);
    return () => {
      window.removeEventListener("crm-toast", onToast);
      clearTimeout(timer);
    };
  }, []);
  if (!message) return null;
  return (
    <div role="status" className="crm-toast">
      {message}
    </div>
  );
}
