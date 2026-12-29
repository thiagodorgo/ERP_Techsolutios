import { Printer } from "lucide-react";
import { useCallback, useMemo } from "react";

import { StatusPill } from "../../../../components/patterns";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { canListFiscalDocuments, FISCAL_SITUATION, situationOf } from "../fiscal-documents.labels";
import type { FiscalDocument } from "../fiscal-documents.types";
import { latestByCharge } from "../nfse-process-rows";
import { isPrintable, printLabel } from "../nfse-print";
import { useFiscalDocuments } from "../useFiscalDocuments";
import { useNfsePrint, type NfsePrint } from "../useNfsePrint";

// B-LEG-M07-06 (06b) — "Imprimir" da nota de um serviço, na ficha do processo e no detalhe da linha da lista de Processos.

/** O botão (só para nota que tem documento) e, embaixo, o que aconteceu. */
export function NfsePrintAction({ document, print, describe = false }: { readonly document: FiscalDocument; readonly print: NfsePrint; readonly describe?: boolean }) {
  const label = printLabel(document);
  const busy = print.busyId === document.id;
  const notice = print.notice?.chargeId === document.chargeId ? print.notice : null;
  return (
    <>
      {isPrintable(document) ? (
        <button
          type="button"
          className="pat-btn"
          data-imprimir-nota={document.id}
          disabled={print.busyId !== null}
          aria-label={describe && document.number ? `${label} nº ${document.number}` : undefined}
          onClick={() => void print.print(document)}
        >
          <Printer size={14} aria-hidden="true" />
          {busy ? "Abrindo a nota…" : label}
        </button>
      ) : null}
      {notice ? (
        <span role={notice.ok ? "status" : "alert"} data-impressao-aviso="" style={{ fontSize: 12, color: notice.ok ? "var(--color-neutral-700)" : "var(--color-status-danger)" }}>
          {notice.text}
        </span>
      ) : null}
    </>
  );
}

/** As notas de um processo no detalhe da linha da lista: uma por serviço, com a situação e o "Imprimir" de cada uma. */
export function NfseRowNotes({ processId }: { readonly processId: string }) {
  const { can } = usePermissions();
  const canList = canListFiscalDocuments({ has: can });
  const query = useMemo(() => ({ page: 1, pageSize: 100, processId }), [processId]);
  const list = useFiscalDocuments(query, { enabled: canList });
  const refresh = list.refresh;
  const reread = useCallback(() => refresh(true), [refresh]);
  const print = useNfsePrint(list.context, reread);
  if (!canList) return null;

  const notes = list.data ? [...latestByCharge(list.data.items).values()] : [];
  return (
    <section aria-label="Notas fiscais do processo" data-notas-da-linha="" style={{ margin: "10px 0 12px" }}>
      <strong>Notas fiscais</strong>
      {!list.data ? (
        list.forbidden ? (
          <p className="pat-ab-detail-note" role="note">O seu perfil não consulta as notas deste processo.</p>
        ) : list.failed ? (
          <p className="pat-ab-detail-note" role="alert">
            Não foi possível carregar as notas.{" "}
            <button type="button" className="pat-link" onClick={() => void refresh(false)}>
              Tentar novamente
            </button>
          </p>
        ) : (
          <p className="pat-ab-detail-note" role="status">Carregando as notas…</p>
        )
      ) : notes.length === 0 ? (
        <p className="pat-ab-detail-note">Nenhuma nota neste processo.</p>
      ) : (
        <>
          {list.stale ? <p className="pat-ab-detail-note" role="status">Não deu para atualizar agora: a situação pode ter mudado.</p> : null}
          {notes.map((note) => {
            const tone = FISCAL_SITUATION[situationOf(note)];
            return (
              <div key={note.id} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 6 }}>
                <span style={{ fontSize: 12.5 }}>{note.number ? `Nota nº ${note.number}` : "Nota de serviço"}</span>
                <StatusPill sm label={tone.label} bg={tone.bg} fg={tone.fg} />
                <NfsePrintAction document={note} print={print} describe />
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
