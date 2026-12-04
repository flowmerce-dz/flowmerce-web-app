"use client";

import { Check, X, FileText, Ban } from "lucide-react";
import { useVendorActions }   from "@/hooks/useVendorActions";
import { VendorActionModals } from "./VendorActionModals";

type Props = {
  vendorId:             string;
  isSuspended:          boolean;
  vendorStatus:         string;
  notYetSubmittedTypes: string[];
};

export function VendorDetailActions({ vendorId, isSuspended, vendorStatus, notYetSubmittedTypes }: Props) {
  const {
    loading, modal, setModal, reason, setReason, selectedDocs,
    closeAll, approve, confirmReject, confirmSuspend, requestDocuments, toggleDoc,
  } = useVendorActions(vendorId);

  // Inverse: the modal expects already-submitted types
  const submittedDocTypes = notYetSubmittedTypes.length === 0
    ? []
    : ["ID_CARD", "BUSINESS_REGISTRATION", "TAX_CERTIFICATE", "ADDRESS_PROOF"].filter(
        (v) => !notYetSubmittedTypes.includes(v)
      );

  return (
    <>
      <div className="flex gap-2 flex-wrap justify-end">
        {isSuspended ? (
          <button
            onClick={approve}
            disabled={loading}
            className="inline-flex items-center gap-1.5 bg-success text-paper px-4 py-2 rounded-lg text-sm font-medium hover:bg-success-hover disabled:opacity-50 transition-colors"
          >
            <Check className="w-4 h-4" />
            {loading ? "…" : "Réactiver"}
          </button>
        ) : (
          <>
            {vendorStatus !== "APPROVED" && (
              <button
                onClick={approve}
                disabled={loading}
                className="inline-flex items-center gap-1.5 bg-success text-paper px-4 py-2 rounded-lg text-sm font-medium hover:bg-success-hover disabled:opacity-50 transition-colors"
              >
                <Check className="w-4 h-4" />
                {loading ? "…" : "Approuver"}
              </button>
            )}
            <button
              onClick={() => setModal("docs")}
              className="inline-flex items-center gap-1.5 bg-warning/8 text-warning border border-warning/25 px-4 py-2 rounded-lg text-sm font-medium hover:bg-warning/15 transition-colors"
            >
              <FileText className="w-4 h-4" />
              Demander docs
            </button>
            <button
              onClick={() => setModal("reject")}
              className="inline-flex items-center gap-1.5 bg-error/8 text-error border border-error/25 px-4 py-2 rounded-lg text-sm font-medium hover:bg-error/15 transition-colors"
            >
              {vendorStatus === "APPROVED" ? (
                <Ban className="w-4 h-4" />
              ) : (
                <X className="w-4 h-4" />
              )}
              {vendorStatus === "APPROVED" ? "Suspendre" : "Refuser"}
            </button>
          </>
        )}
      </div>

      <VendorActionModals
        modal={modal}
        vendorStatus={vendorStatus}
        submittedDocTypes={submittedDocTypes}
        loading={loading}
        reason={reason}
        selectedDocs={selectedDocs}
        onClose={closeAll}
        onReasonChange={setReason}
        onToggleDoc={toggleDoc}
        onConfirmReject={confirmReject}
        onConfirmSuspend={confirmSuspend}
        onRequestDocuments={requestDocuments}
      />
    </>
  );
}
