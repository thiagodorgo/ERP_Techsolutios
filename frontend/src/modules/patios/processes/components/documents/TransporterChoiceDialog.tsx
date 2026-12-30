import { StatePanel } from "../../../../../components/patterns";
import { Printer, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Alert, Button, Modal, Skeleton } from "../../../../../components/ui";
import type { ExitDocumentsApiContext } from "../../exit-documents.types";
import { useTransporterChoices } from "../../useExitDocuments";

// B-LEG-M02-12 (12d) — escolher o transportador da autorização de transporte quando o processo tem mais de um. Janela
// da biblioteca em paisagem; foco dentro e Esc como em `AccountDialog.tsx`; estilos `rp-janela` já existentes.

export function TransporterChoiceDialog({
  context,
  processId,
  sending,
  error,
  onPrint,
  onClose,
}: {
  readonly context: ExitDocumentsApiContext | undefined;
  readonly processId: string;
  readonly sending: boolean;
  readonly error: string | null;
  readonly onPrint: (partyId: string) => void;
  readonly onClose: () => void;
}) {
  const { load, retry } = useTransporterChoices(context, processId, true);
  const [selected, setSelected] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Ao chegar a lista, o foco vai à primeira opção.
  useEffect(() => {
    body.current?.querySelector?.<HTMLElement>("[data-foco]")?.focus();
  }, [load.status]);

  const items = load.status === "ready" ? load.items : [];

  return (
    <Modal title="Escolher o transportador" open size="lg" onClose={onClose}>
      <div className="rp-janela" ref={body}>
        {load.status === "loading" ? (
          <div role="status" aria-label="Carregando os transportadores">
            <Skeleton lines={3} />
          </div>
        ) : null}
        {load.status === "forbidden" ? (
          <Alert title="Acesso não permitido" tone="warning">
            O seu perfil não pode ver os transportadores deste processo.
          </Alert>
        ) : null}
        {load.status === "error" ? (
          <Alert title="Não foi possível carregar os transportadores" tone="danger">
            <Button type="button" variant="secondary" size="sm" onClick={retry}>
              <RefreshCw size={14} aria-hidden /> Tentar de novo
            </Button>
          </Alert>
        ) : null}
        {load.status === "ready" && items.length === 0 ? (
          <StatePanel tone="empty" title="Nenhum transportador autorizado neste processo"
            detail="No cadastro, a pessoa precisa estar no processo como Transportador, ativa e marcada como transportador autorizado." />
        ) : null}
        {items.length > 0 ? (
          <fieldset className="rp-janela__troca" disabled={sending} style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="rp-nota">Há mais de um transportador autorizado. Escolha quem vai na autorização.</legend>
            {items.map((item, index) => (
              <label key={item.partyId} className="ui-checkbox">
                <input
                  type="radio"
                  name="transportador"
                  value={item.partyId}
                  checked={selected === item.partyId}
                  onChange={() => setSelected(item.partyId)}
                  data-foco={index === 0 ? "" : undefined}
                />
                <span>
                  {item.name} — {item.document ?? "documento não informado"}
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {error ? (
          <div role="alert">
            <Alert title="A impressão não foi registrada" tone="danger">
              {error} O documento não foi impresso.
            </Alert>
          </div>
        ) : null}
        <div className="rp-janela__rodape">
          <Button type="button" variant="ghost" onClick={onClose} disabled={sending}>
            Cancelar
          </Button>
          {items.length > 0 ? (
            <Button type="button" disabled={!selected || sending} onClick={() => selected && onPrint(selected)}>
              <Printer size={14} aria-hidden /> {sending ? "Registrando…" : "Imprimir"}
            </Button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
