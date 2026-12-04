"use client";

import { Check, X, FileText, Ban } from "lucide-react";
import { useVendorActions }    from "@/hooks/useVendorActions";
import { VendorActionModals }  from "./VendorActionModals";

type Props = {
  vendorId:          string;
  vendorStatus:      string;
  isSuspended:       boolean;
  submittedDocTypes: string[];
};

export function VendorActions({ vendorId, vendorStatus, isSuspended, submittedDocTypes }: Props) {
  const {
    loading, modal, setModal, reason, setReason, selectedDocs,
    closeAll, approve, confirmReject, confirmSuspend, requestDocuments, toggleDoc,
  } = useVendorActions(vendorId);

  return (
    <>
      <div className="flex flex-col gap-1.5 min-w-35">
        {isSuspended ? (
          <button
            onClick={approve}
            disabled={loading}
            className="inline-flex items-center gap-1.5 bg-success text-paper px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-success-hover disabled:opacity-50 transition-colors"
          >
            <Check className="w-3.5 h-3.5" />
            {loading ? "…" : "Réactiver"}
          </button>
        ) : (
          <>
            {vendorStatus !== "APPROVED" && (
              <button
                onClick={approve}
                disabled={loading}
                className="inline-flex items-center gap-1.5 bg-success text-paper px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-success-hover disabled:opacity-50 transition-colors"
              >
                <Check className="w-3.5 h-3.5" />
                {loading ? "…" : "Approuver"}
              </button>
            )}
            <button
              onClick={() => setModal("docs")}
              className="inline-flex items-center gap-1.5 bg-warning/8 text-warning border border-warning/25 px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-warning/15 transition-colors"
            >
              <FileText className="w-3.5 h-3.5" />
              Demander docs
            </button>
            <button
              onClick={() => setModal("reject")}
              className="inline-flex items-center gap-1.5 bg-error/8 text-error border border-error/25 px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-error/15 transition-colors"
            >
              {vendorStatus === "APPROVED" ? (
                <Ban className="w-3.5 h-3.5" />
              ) : (
                <X className="w-3.5 h-3.5" />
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
