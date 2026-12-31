import { useEffect, useRef, useState } from "react";
import { Alert, Button } from "../../../components/ui";
import { LegacyBillingError, listLegacyQueue } from "./legacy-billing.service";
import type { LegacyBillingApiContext } from "./legacy-billing.types";

/** O maior tamanho de página que a fila aceita. */
const PAGE_SIZE = 100;

type Progress = { readonly read: number; readonly total: number | null; readonly found: number };
type Count = Progress & { readonly status: "running" | "done" | "cancelled" | "failed" };
type Props = {
  readonly context: LegacyBillingApiContext;
  readonly disabled: boolean;
  readonly onDenied: () => void;
};

const number = (value: number) => value.toLocaleString("pt-BR");
const vehicles = (value: number) => `${number(value)} ${value === 1 ? "veículo" : "veículos"}`;

/**
 * Quantos veículos da fila inteira podem ir em lote. O servidor confere veículo a veículo, por isso só conta quando a
 * pessoa pede, uma página por vez. Conta todos os pátios, sem os filtros da tela.
 */
export function ContagemFilaInteira({ context, disabled, onDenied }: Props) {
  const [count, setCount] = useState<Count | null>(null);
  const current = useRef<AbortController | null>(null);
  const { tenantId } = context;

  // Fechar a janela ou trocar de organização encerra a contagem.
  useEffect(() => () => {
    current.current?.abort();
    current.current = null;
    setCount(null);
  }, [tenantId]);

  async function start() {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const active = () => current.current === controller;
    const seen = new Set<string>();
    const found = new Set<string>();
    let progress: Progress = { read: 0, total: null, found: 0 };
    setCount({ ...progress, status: "running" });
    try {
      for (let offset = 0; progress.total === null || offset < progress.total; offset += PAGE_SIZE) {
        const page = await listLegacyQueue(
          context, { status: "pending", yardId: null, search: "", limit: PAGE_SIZE, offset, batchCandidates: true }, controller.signal,
        );
        if (!active()) return;
        if (page.canReviewBatch !== true || !page.batchCandidates) {
          current.current = null;
          onDenied();
          return;
        }
        // A fila anda enquanto se conta: o mesmo veículo pode voltar na página seguinte e conta uma vez só.
        for (const { processId } of page.items) seen.add(processId);
        for (const { processId } of page.batchCandidates) found.add(processId);
        progress = { read: seen.size, total: page.total, found: found.size };
        setCount({ ...progress, status: "running" });
      }
      current.current = null;
      setCount({ ...progress, status: "done" });
    } catch (error) {
      if (!active()) return;
      current.current = null;
      if (error instanceof LegacyBillingError && error.status === 403) onDenied();
      else setCount({ ...progress, status: "failed" });
    }
  }

  function cancel() {
    current.current?.abort();
    current.current = null;
    setCount((value) => value && { ...value, status: "cancelled" });
  }

  if (!count) {
    return (
      <div className="conferencia-lote__acoes">
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => void start()}>Contar a fila inteira</Button>
        <span>A lista abaixo é só desta página. Contar todos os pátios pode demorar.</span>
      </div>
    );
  }

  const partial = count.total === null
    ? "Nenhum veículo foi lido."
    : `Até aqui: ${number(count.read)} de ${vehicles(count.total)} da fila, ${number(count.found)} para conferir em lote.`;
  const again = <Button type="button" variant="secondary" disabled={disabled} onClick={() => void start()}>Contar de novo</Button>;

  if (count.status === "running") {
    const percent = count.total ? Math.min(100, Math.round((count.read / count.total) * 100)) : 0;
    return (
      <Alert tone="info" title="Contando a fila inteira…" action={<Button type="button" variant="secondary" onClick={cancel}>Cancelar contagem</Button>}>
        {count.total === null ? "Lendo os primeiros veículos." : partial} O número pode mudar enquanto a contagem anda.
        <span role="progressbar" aria-label="Contagem da fila" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
          className="pat-insurance-vigencia-track conferencia-lote__progresso">
          <span className="pat-insurance-vigencia-fill" style={{ width: `${percent}%`, background: "var(--tela-info)" }} />
        </span>
      </Alert>
    );
  }
  if (count.status === "failed") {
    return <Alert tone="danger" title="A contagem parou no meio" action={again}>{partial} Este não é o total da fila.</Alert>;
  }
  if (count.status === "cancelled") {
    return <Alert tone="warning" title="Contagem cancelada" action={again}>{partial} Este não é o total da fila.</Alert>;
  }
  return (
    <Alert tone="info" title={`${vehicles(count.found)} para conferir em lote na fila inteira`} action={again}>
      {vehicles(count.read)} da fila {count.read === 1 ? "lido" : "lidos"}, em todos os pátios. O número pode ter mudado enquanto a contagem andava.
    </Alert>
  );
}
