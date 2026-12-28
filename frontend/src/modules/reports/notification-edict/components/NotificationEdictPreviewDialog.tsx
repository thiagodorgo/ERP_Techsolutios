import { Download } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";

import { Modal } from "../../../../components/ui";
import { monthLabel } from "../notificationEdict.service";
import { EDICT_FIELDS, type EdictDownloadState, type EdictPreview } from "../notificationEdict.types";

// B-LEG-M05-07 (07b): a conferência do edital, em paisagem. Só a lista rola; o aviso, o total e as ações ficam à vista.

const STYLE = `.ui-modal--lg > .ui-modal__body:has(> .edital-janela) { display: flex; min-height: 0; overflow: hidden; }
.edital-janela { display: flex; flex: 1; flex-direction: column; gap: var(--space-12); min-width: 0; min-height: 0; padding-top: var(--space-12); }
.edital-janela .pat-banner { flex: none; margin: 0; }
.edital-janela__lista { flex: 0 1 auto; min-height: 90px; overflow: auto; border: 1px solid var(--border-subtle); border-radius: var(--radius-8); }
.edital-janela__lista .ui-table { font-size: var(--text-xs); }
.edital-janela__lista .ui-table :is(th, td) { padding: var(--space-8); overflow-wrap: break-word; }
.edital-janela__lista .ui-table th { position: sticky; top: 0; }
.edital-janela__lista .ui-table td:is(:nth-child(4), :nth-child(5)) { white-space: nowrap; }
.edital-janela__lista .ui-table tbody tr { cursor: default; }
.edital-janela__lista .ui-table tfoot td { position: sticky; bottom: 0; border-top: 1px solid var(--border-subtle); background: var(--surface-panel-muted); color: var(--text-strong); font-weight: 700; }
.edital-janela__falta { color: var(--color-status-danger); font-weight: 700; }
.edital-janela__acoes { display: flex; flex: none; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--space-8); }
.edital-janela__acoes > span { flex: 1 1 260px; color: var(--text-secondary); font-size: var(--text-xs); }
.edital-janela__acoes .pat-btn { min-height: 44px; }`;

type Props = {
  readonly preview: EdictPreview;
  readonly download: EdictDownloadState;
  readonly comparison: string;
  readonly onDownload: () => void;
  readonly onClose: () => void;
};

export function NotificationEdictPreviewDialog({ preview, download, comparison, onDownload, onClose }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  // O foco entra na janela ao abrir e volta para onde estava ao fechar.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancel.current?.focus();
    return () => previous?.focus?.();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !frame.current) return;
    const buttons = [...frame.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
    const [first, last] = [buttons[0], buttons[buttons.length - 1]];
    if (document.activeElement !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }

  const { incompleteRows, totalRecords } = preview;
  const blocked = preview.hasIncompleteRequiredFields || totalRecords === 0;
  return (
    <div ref={frame} data-edital-janela="" onKeyDown={onKeyDown}>
      <style>{STYLE}</style>
      <Modal title={`Edital de notificação de ${monthLabel(preview.month)}`} size="lg" open onClose={onClose}>
        <div className="edital-janela">
          {preview.hasIncompleteRequiredFields ? (
            <div role="status" className="pat-banner pat-banner--warning">
              {incompleteRows === 1 ? "1 veículo com dados faltando" : `${incompleteRows} veículos com dados faltando`}: complete o cadastro para baixar o PDF.
            </div>
          ) : null}
          {download.error ? <div role="alert" className="pat-banner pat-banner--error">{download.error}</div> : null}
          <div className="edital-janela__lista" tabIndex={0} role="region" aria-label="Veículos do edital">
            <table className="ui-table">
              <thead><tr>{EDICT_FIELDS.map((field) => <th key={field.key} scope="col">{field.label}</th>)}</tr></thead>
              <tbody>
                {preview.items.map((item) => (
                  <tr key={item.position}>
                    {EDICT_FIELDS.map(({ key }) => <td key={key}>{item.missingFields.includes(key) ? <span className="edital-janela__falta">Falta</span> : item[key] ?? "—"}</td>)}
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={EDICT_FIELDS.length}>Total: {totalRecords} {totalRecords === 1 ? "veículo" : "veículos"}</td></tr></tfoot>
            </table>
          </div>
          <div className="edital-janela__acoes">
            <span>{comparison}</span>
            <button ref={cancel} type="button" className="pat-btn" onClick={onClose}>Voltar</button>
            <button type="button" className="pat-btn pat-btn--primary" disabled={blocked || download.busy} title={blocked ? "Há veículos com dados faltando" : undefined} onClick={onDownload}>
              <Download size={14} aria-hidden="true" /> {download.busy ? "Gerando o PDF…" : "Baixar PDF"}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
