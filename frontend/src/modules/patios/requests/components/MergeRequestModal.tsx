import { Combine } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { StatePanel } from "../../../../components/patterns";
import { Alert, Button, Modal, Skeleton } from "../../../../components/ui";
import { formatDateTime } from "../../processes/processes.adapter";
import { actionMessage, reasonOf } from "../requests.adapter";
import { listRemovals, mergeRemoval } from "../requests.service";
import type { RemovalDetail, RemovalItem, RequestsApiContext } from "../requests.types";

const plateOf = (value: string | null | undefined) => (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** O servidor só junta pedidos da mesma placa (ou quando este ainda não tem placa): a lista já vem só com eles. */
export function mergeCandidates(origin: RemovalDetail, items: readonly RemovalItem[]): readonly RemovalItem[] {
  const current = plateOf(origin.plate);
  const written = plateOf(origin.original?.fields.plate);
  return items.filter((item) => item.id !== origin.id && (!current || plateOf(item.plate) === current || (written !== "" && plateOf(item.plate) === written)));
}

export function MergeRequestModal({
  origin,
  context,
  onClose,
  onDone,
  onStale,
}: {
  readonly origin: RemovalDetail;
  readonly context: RequestsApiContext;
  readonly onClose: () => void;
  readonly onDone: (target: RemovalDetail) => void;
  readonly onStale: () => void;
}) {
  const [items, setItems] = useState<readonly RemovalItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const page = await listRemovals(context, { status: "OPEN" });
      setItems(mergeCandidates(origin, page.items));
    } catch (error) {
      setLoadError(actionMessage(error));
    }
  }, [context, origin]);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit() {
    setBusy(true);
    setFailure(null);
    try {
      const target = items?.find((item) => item.id === chosen);
      onDone(await mergeRemoval(context, origin.id, chosen, { origin: origin.updatedAt, target: target?.updatedAt ?? "" }));
    } catch (error) {
      setFailure(actionMessage(error));
      if (reasonOf(error) === "request_changed") {
        onStale();
        await load();
        setChosen("");
      }
      setBusy(false);
    }
  }

  return (
    <Modal title="Juntar com outro pedido" open size="lg" onClose={busy ? () => undefined : onClose}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 1fr) minmax(0, 2.4fr)", gap: "var(--space-16)", alignItems: "start" }}>
        <div>
          <p style={{ margin: "0 0 4px", fontWeight: 800 }}>Este pedido</p>
          <p style={{ margin: 0 }} className="pat-mono">{origin.plate ?? "Sem placa"}</p>
          <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>
            {[origin.authorityName, formatDateTime(origin.requestedAt)].filter(Boolean).join(" · ")}
          </p>
          <p style={{ margin: "8px 0 0", fontSize: "var(--text-sm)" }}>
            As informações deste pedido passam para o pedido escolhido, e este sai da fila. Não é possível desfazer.
          </p>
        </div>
        <div>
          <p style={{ margin: "0 0 6px", fontWeight: 800 }}>Juntar ao pedido</p>
          {loadError ? <StatePanel tone="error" embedded title="Não foi possível carregar os pedidos" detail={loadError} actions={<Button type="button" size="sm" variant="secondary" onClick={() => void load()}>Tentar novamente</Button>} /> : null}
          {!loadError && items === null ? <Skeleton lines={3} /> : null}
          {items && items.length === 0 ? (
            <StatePanel tone="empty" embedded title="Nenhum pedido para juntar" detail="Não há outro pedido em análise que possa receber este." />
          ) : null}
          {items && items.length > 0 ? (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, maxHeight: "40vh", overflowY: "auto" }}>
              {items.map((item) => (
                <li key={item.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                  <label style={{ display: "grid", gridTemplateColumns: "auto 90px 1fr 1fr 1fr", gap: 10, alignItems: "center", minHeight: 44, cursor: "pointer", fontSize: "var(--text-sm)" }}>
                    <input type="radio" name="pedido-destino" value={item.id} checked={chosen === item.id} onChange={() => setChosen(item.id)} />
                    <strong className="pat-mono">{item.plate ?? "Sem placa"}</strong>
                    <span>{formatDateTime(item.requestedAt)}</span>
                    <span>{item.authorityName ?? "Órgão não informado"}</span>
                    <span>{item.yardName ?? "Sem pátio"}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
      {failure ? (
        <div role="alert" style={{ marginTop: "var(--space-8)" }}>
          <Alert tone="danger" title="Não foi possível juntar">{failure}</Alert>
        </div>
      ) : null}
      <div className="exit-process-footer" style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Voltar</Button>
        <Button type="button" disabled={!chosen || busy} onClick={() => void submit()}>
          <Combine size={14} aria-hidden /> {busy ? "Juntando…" : "Juntar pedidos"}
        </Button>
      </div>
    </Modal>
  );
}
