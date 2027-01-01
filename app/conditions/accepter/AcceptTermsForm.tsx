"use client";

import { useActionState } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { AUTH_BTN_GHOST, AUTH_BTN_PRIMARY, AUTH_NOTICE_ERROR } from "@/components/auth/AuthShell";
import { SignOutButton } from "@/components/layout/SignOutButton";
import { TermsConsent } from "@/components/legal/TermsConsent";
import { acceptTermsAction } from "./actions";

export function AcceptTermsForm({
  next,
  afterSignOutUrl,
}: {
  /** Page du tableau de bord à ouvrir ensuite, revalidée par le serveur. */
  next: string;
  afterSignOutUrl?: string;
}) {
  const [state, formAction, pending] = useActionState(acceptTermsAction, {});

  return (
    <form action={formAction} className="flex flex-col gap-6">
      {state.error && (
        <p role="alert" className={AUTH_NOTICE_ERROR}>
          <AlertCircle size={16} className="mt-px shrink-0" aria-hidden />
          {state.error}
        </p>
      )}
      <input type="hidden" name="suite" value={next} />
      <TermsConsent />
      <div className="flex flex-col gap-3">
        <button type="submit" disabled={pending} className={`${AUTH_BTN_PRIMARY} w-full`}>
          {pending && <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />}
          Continuer
        </button>
        <SignOutButton afterSignOutUrl={afterSignOutUrl} className={`${AUTH_BTN_GHOST} w-full`} />
      </div>
    </form>
  );
}
