import type { CSSProperties, FormEvent } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { ChoiceField } from "../../../components/patterns/ChoiceField";
import { Alert, Button, Checkbox, Input, Modal } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { useServiceVehicleDeclaration } from "../useServiceVehicleDeclaration";
import { useWorkOrderYardOptions } from "../useWorkOrderYardOptions";
import { resolveIsVehicle, VEHICLE_OPTIONS, VEHICLE_QUESTION, vehicleFormError, vehiclePayload, vehicleRefusalMessage, type VehicleAnswer } from "../work-order-vehicle";
import { WORK_ORDER_YARD_REQUIRED_MESSAGE, workOrderYardRefusal } from "../work-orders.adapter";
import { duplicateWorkOrder } from "../work-orders.service";
import type { WorkOrdersApiContext } from "../work-orders.types";
import { WorkOrderYardField } from "./WorkOrderForm";

// Ω3F-6b — duplicar a OS (contrato Ω3F-6a: POST /work-orders/:id/duplicate → 201 com a OS nova).
// C2 (J-Ω3F-6A): NÃO existe "copiar orçamento" aqui — a cópia nasce SEM os valores/preço congelado da
// original (invariante do domínio: preço congelado não se herda). Só comentários e checklist são copiáveis,
// ambos desmarcados por padrão. A nota abaixo diz isso ao gestor em PT-BR de negócio, antes de ele clicar.

const introStyle: CSSProperties = { fontSize: 13, color: "var(--tela-texto-2)", marginBottom: 14 };
// Janela em paisagem: pátio, o que copiar e o aviso lado a lado; a tela estreita quebra as colunas.
const columnsStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 250px), 1fr))", gap: "var(--space-16)", alignItems: "start" };
const legendStyle: CSSProperties = { fontSize: 12.5, fontWeight: 700, color: "var(--tela-texto)", marginBottom: 8 };
const noteStyle: CSSProperties = { margin: 0, padding: "10px 13px", background: "var(--surface-panel-muted)", border: "1px solid var(--tela-fio)", borderRadius: 9, fontSize: 12.5, color: "var(--tela-texto-2)" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10, paddingTop: 8, position: "sticky", bottom: 0, background: "var(--surface-panel)" };

// Idempotência do duplo-clique: um id por ABERTURA do modal. O backend devolve 409 no replay, então dois
// cliques no mesmo modal nunca viram duas OS.
function newClientActionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `wo-duplicate-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function DuplicateWorkOrderModal({
  workOrderId,
  workOrderCode,
  yardId,
  serviceCatalogId,
  storedIsVehicle,
  storedPlate,
  context,
  onClose,
}: {
  readonly workOrderId: string;
  readonly workOrderCode: string;
  /** Pátio da OS copiada: já vem escolhido quando a pessoa o alcança. */
  readonly yardId?: string | null;
  /** O serviço da OS copiada e o que ela já declarou sobre o veículo. */
  readonly serviceCatalogId?: string | null;
  readonly storedIsVehicle?: boolean;
  readonly storedPlate?: string | null;
  readonly context: WorkOrdersApiContext;
  readonly onClose: () => void;
}) {
  const navigate = useNavigate();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [copyComments, setCopyComments] = useState(false);
  const [copyChecklist, setCopyChecklist] = useState(false);
  const [clientActionId] = useState(newClientActionId);
  const [error, setError] = useState<string | null>(null);
  // 409 = replay do mesmo clique. Não é falha do gestor: a cópia já existe. Tom calmo, não vermelho.
  const [alreadyDone, setAlreadyDone] = useState(false);
  const [saving, setSaving] = useState(false);
  const yard = useWorkOrderYardOptions(context, yardId);
  const [yardError, setYardError] = useState<string | null>(null);
  const catalog = useServiceVehicleDeclaration(context, serviceCatalogId);
  const declared = catalog.declared ?? storedIsVehicle ?? null;
  const [answer, setAnswer] = useState<VehicleAnswer>("");
  const [typedPlate, setTypedPlate] = useState<string | null>(null);
  const plate = typedPlate ?? storedPlate ?? "";
  const isVehicle = resolveIsVehicle(declared, answer);
  const [vehicleError, setVehicleError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setAlreadyDone(false);
    setYardError(yard.yardId ? null : WORK_ORDER_YARD_REQUIRED_MESSAGE);
    const missingVehicle = vehicleFormError(isVehicle, plate);
    setVehicleError(missingVehicle);
    if (!yard.yardId || missingVehicle) return;
    setSaving(true);

    try {
      const created = await duplicateWorkOrder(context, workOrderId, { copyComments, copyChecklist, clientActionId, yardId: yard.yardId, serviceDetails: vehiclePayload({ declared, answer, plate }) });
      if (mounted.current) navigate(`/work-orders/${created.id}`);
    } catch (err) {
      const yardRefusal = err instanceof ApiError ? workOrderYardRefusal(err.reason) : undefined;
      if (yardRefusal) {
        setError(yardRefusal.message);
        if (yardRefusal.reloadYards) yard.reload();
      } else if (err instanceof ApiError && vehicleRefusalMessage(err.reason)) {
        setError(vehicleRefusalMessage(err.reason)!);
      } else if (err instanceof ApiError && err.status === 409) {
        setAlreadyDone(true);
      } else if (err instanceof ApiError && err.status === 404) {
        setError("Ordem de serviço não encontrada.");
      } else if (err instanceof ApiError && err.status === 403) {
        setError("Você não tem permissão para criar ordens de serviço.");
      } else {
        setError("Não foi possível duplicar a ordem de serviço.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="Duplicar ordem de serviço" size="lg" open onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {error ? (
          <Alert title="Não foi possível duplicar" tone="danger">
            {error}
          </Alert>
        ) : null}

        {alreadyDone ? (
          <Alert title="Esta OS já foi duplicada" tone="info">
            A cópia já havia sido criada. Atualize a lista de ordens para encontrá-la.
          </Alert>
        ) : null}

        <p style={introStyle}>
          Uma nova ordem de serviço será criada a partir da {workOrderCode}, com protocolo próprio.
        </p>

        <div style={columnsStyle}>
          <div style={{ display: "grid", gap: "var(--space-12)" }}>
            <WorkOrderYardField yard={yard} id="duplicate-work-order-yard" error={yard.yardId ? null : yardError} />
            {!catalog.loading && declared === null ? (
              <ChoiceField
                id="duplicate-work-order-is-vehicle"
                legend={VEHICLE_QUESTION}
                name="duplicate-work-order-is-vehicle"
                value={answer}
                options={VEHICLE_OPTIONS}
                onChange={(value) => setAnswer(value as VehicleAnswer)}
                error={answer === "" ? (vehicleError ?? undefined) : undefined}
              />
            ) : null}
            {!catalog.loading && isVehicle ? (
              <div className="ui-field">
                <Input id="duplicate-work-order-plate" label="Placa do veículo *" value={plate} maxLength={10} autoComplete="off" aria-required onChange={(event) => setTypedPlate(event.target.value)} />
                {vehicleError && !plate.trim() ? <small className="form-error" role="alert">{vehicleError}</small> : null}
              </div>
            ) : null}
          </div>

          <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
            <legend style={legendStyle}>O que copiar junto</legend>
            <Checkbox
              label="Copiar comentários"
              checked={copyComments}
              onChange={(event) => setCopyComments(event.target.checked)}
            />
            <Checkbox
              label="Copiar checklist"
              checked={copyChecklist}
              onChange={(event) => setCopyChecklist(event.target.checked)}
            />
          </fieldset>

          <p style={noteStyle}>
            A nova ordem nasce sem os valores financeiros e sem o orçamento da original: preços são
            congelados no lançamento e não passam para a cópia. Lance os valores da nova ordem quando ela abrir.
          </p>
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Voltar
          </Button>
          <Button type="submit" disabled={saving || !yard.canSubmit || catalog.loading}>
            {saving ? "Duplicando…" : "Duplicar OS"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

export default DuplicateWorkOrderModal;
