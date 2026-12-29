import { useCallback, useEffect, useRef, useState } from "react";

import { fetchNfsePdf } from "./fiscal-documents.service";
import type { FiscalApiContext, FiscalDocument, FiscalDocumentsPage } from "./fiscal-documents.types";
import { PRINT_CHANGED, PRINT_DOWNLOADED, PRINT_UNCONFIRMED, isStillTheSameNote, printFileName, printRefusalMessage } from "./nfse-print";

// B-LEG-M07-06 (06b) — o gesto "Imprimir": busca os bytes pelo servidor, confere que a nota ainda é a mesma e abre numa
// nova aba, como o sistema anterior. A aba nasce no clique (depois da espera o navegador a bloquearia) e é FECHADA em
// qualquer recusa: nunca fica documento errado nem aba vazia. Trocar de organização ou sair da tela descarta o arquivo.

/** Tempo para a pessoa imprimir ou salvar a partir da aba antes de o arquivo sair da memória. */
const FILE_LIFETIME_MS = 10 * 60_000;

/** O aviso é do SERVIÇO: se a nota dele trocou no meio, a explicação continua na mesma linha. */
export type NfsePrintNotice = { readonly chargeId: string; readonly ok: boolean; readonly text: string };

function openWaitingTab(): Window | null {
  const tab = window.open("", "_blank");
  if (!tab) return null;
  try {
    tab.opener = null;
    tab.document.title = "Nota fiscal";
    tab.document.body.textContent = "Buscando a nota fiscal…";
  } catch {
    // A aba já serve para receber o arquivo; o texto de espera é só cortesia.
  }
  return tab;
}

/** Entrega o arquivo: na aba aberta no clique ou, se o navegador a bloqueou, como arquivo baixado. */
function deliver(blob: Blob, tab: Window | null, fileName: string): void {
  const url = URL.createObjectURL(blob);
  window.setTimeout(() => URL.revokeObjectURL(url), FILE_LIFETIME_MS);
  if (tab) {
    tab.location.replace(url);
    return;
  }
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/** De onde vêm os bytes e como conferir, depois deles, que a nota ainda é a mesma. */
export type NfsePrintSource = {
  readonly fetch: (context: FiscalApiContext, document: FiscalDocument) => Promise<Blob>;
  readonly confirm: (document: FiscalDocument) => Promise<"same" | "changed" | "unknown">;
};

function confirmed(page: FiscalDocumentsPage | null, document: FiscalDocument): "same" | "changed" | "unknown" {
  if (page === null) return "unknown";
  return isStillTheSameNote(page, document) ? "same" : "changed";
}

export function useNfsePrint(context: FiscalApiContext, reread: () => Promise<FiscalDocumentsPage | null>, source?: NfsePrintSource) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<NfsePrintNotice | null>(null);
  const inflight = useRef(false);
  const alive = useRef(true);
  const organization = useRef(context.tenantId);
  organization.current = context.tenantId;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const print = useCallback(
    async (document: FiscalDocument) => {
      if (inflight.current) return;
      inflight.current = true;
      const startedIn = context.tenantId;
      const valid = () => alive.current && organization.current === startedIn;
      const tab = openWaitingTab();
      let delivered = false;
      setBusyId(document.id);
      setNotice(null);
      const tell = (ok: boolean, text: string) => setNotice({ chargeId: document.chargeId, ok, text });
      try {
        const blob = await (source?.fetch ?? fetchNfsePdf)(context, document);
        if (!valid()) return;
        const checked = source ? await source.confirm(document) : confirmed(await reread(), document);
        if (!valid()) return;
        if (checked === "unknown") tell(false, PRINT_UNCONFIRMED);
        else if (checked === "changed") tell(false, PRINT_CHANGED);
        else {
          // A pessoa fechou a aba de espera: ela desistiu, e nada é baixado no lugar.
          if (!tab?.closed) deliver(blob, tab, printFileName(document));
          delivered = true;
          if (!tab) tell(true, PRINT_DOWNLOADED);
        }
      } catch (error) {
        if (!valid()) return;
        tell(false, printRefusalMessage(error));
        const status = (error as { status?: unknown } | null)?.status;
        if (status === 404 || status === 409) await reread();
      } finally {
        if (!delivered) tab?.close();
        inflight.current = false;
        if (alive.current) setBusyId(null);
      }
    },
    [context, reread, source],
  );

  return { busyId, notice, print };
}

export type NfsePrint = ReturnType<typeof useNfsePrint>;
