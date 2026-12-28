import type { FiscalDocumentRepository, InMemoryFiscalDocumentRepository } from "../../src/modules/fiscal/fiscal-document.repository.js";
import type { NfseNationalConfirmation } from "../../src/modules/fiscal/nfse-issuer.port.js";

export function nationalConfirmation(dpsId: string, number: string): NfseNationalConfirmation {
  return { kind: "confirmed", dpsId, number, accessKey: number.padStart(50, "1"), xml: `<NFSe><nNFSe>${number}</nNFSe></NFSe>` };
}

export function captureNationalWrite(repository: InMemoryFiscalDocumentRepository) {
  const xmlByDocument = new Map<string, string>();
  // O repositório em memória de produção não confirma NFS-e nacional. Este dublê
  // da escrita durável permite testar o worker, que envia a confirmação e o XML.
  const port: Pick<FiscalDocumentRepository, "markNationalConfirmed"> = repository;
  port.markNationalConfirmed = async (tenantId, documentId, confirmation) => {
    const saved = repository.applyActionAtomically(tenantId, documentId,
      (row) => row.providerCode === "NATIONAL" && row.dpsId === confirmation.expectedDpsId &&
        row.dispatchGeneration === confirmation.expectedGeneration && row.dispatchLeaseUntil != null,
      (row) => ({
        ...row,
        status: "CONFIRMED",
        dispatchState: "DONE",
        dispatchLeaseUntil: null,
        dispatchGeneration: confirmation.expectedGeneration + 1,
        accessKey: confirmation.accessKey,
        number: confirmation.number,
        issuedAt: row.issuedAt ?? confirmation.at,
        confirmedAt: confirmation.at,
        updatedAt: confirmation.at,
      }));
    if (saved) xmlByDocument.set(documentId, confirmation.xml);
    return saved;
  };
  return xmlByDocument;
}
