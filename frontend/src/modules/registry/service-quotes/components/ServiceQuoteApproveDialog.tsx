import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ChoiceField } from "../../../../components/patterns/ChoiceField";
import { DetailProp } from "../../../../components/patterns/DetailProp";
import { Alert, Button, Input, Modal, Skeleton } from "../../../../components/ui";
import { useServiceVehicleDeclaration } from "../../../work-orders/useServiceVehicleDeclaration";
import { useWorkOrderYardOptions } from "../../../work-orders/useWorkOrderYardOptions";
import { resolveIsVehicle, VEHICLE_OPTIONS, VEHICLE_PLATE_INVALID, VEHICLE_QUESTION, vehicleFormError, vehiclePayload, type VehicleAnswer } from "../../../work-orders/work-order-vehicle";
import { getServiceItem } from "../../service-catalog/service-catalog.service";
import {
  createRejectSubmitter,
  createSubmitter,
  missingFieldsMessage,
  YARD_UNAVAILABLE,
  type QuoteApproveVehicle,
  type QuoteErrorOutcome,
} from "../service-quote-approve.model";
import { formatMoney, formatQuantity, formatQuotePlace, formatServiceQuoteDate, getServiceQuotePriceSourceLabel, getServiceQuoteStatusLabel } from "../service-quotes.adapter";
import { approveServiceQuote, getServiceQuote, rejectServiceQuote } from "../service-quotes.service";
import type { ServiceQuoteRow, ServiceQuotesApiContext } from "../service-quotes.types";

// B-ORCAMENTO-COMPLETO — a janela ÚNICA da decisão do orçamento, aberta pela tela Orçamentos e pela aba Orçamento da OS.
// Tudo é só leitura: a OS nasce com o que está gravado. A janela relê o orçamento ao abrir e decide com a versão que mostrou.
// As recusas do servidor são traduzidas no modelo puro (`service-quote-approve.model.ts`).

const REASON_ID = "quote-reject-reason";

const bodyStyle: CSSProperties = { display: "grid", gap: "var(--space-12)" };
const headStyle: CSSProperties = { display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: "var(--space-16)", flexWrap: "wrap" };
const nameStyle: CSSProperties = { display: "block", fontSize: "var(--text-md)", fontWeight: 800, color: "var(--text-primary)" };
const mutedStyle: CSSProperties = { margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const totalStyle: CSSProperties = { display: "block", fontSize: "var(--text-xl)", fontWeight: 800, color: "var(--text-primary)", fontVariantNumeric: "tabular-nums", textAlign: "right" };
const columnTitleStyle: CSSProperties = { margin: 0, fontSize: "var(--text-sm)", fontWeight: 800, color: "var(--text-primary)" };
const footerStyle: CSSProperties = { display: "grid", gap: "var(--space-8)", marginTop: "var(--space-12)", paddingTop: "var(--space-8)", position: "sticky", bottom: 0, background: "var(--surface-panel)" };
const actionsStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const reasonStyle: CSSProperties = { minHeight: 72, padding: "var(--space-8) var(--space-10)", resize: "vertical" };
const touchTarget: CSSProperties = { minHeight: 44 };

/** Nome do serviço para as janelas do orçamento: o que a tela já sabe ou o do cadastro. Falha não trava a janela. */
export function useQuoteServiceName(context: ServiceQuotesApiContext, serviceId: string | null, known?: string): string {
  const [read, setRead] = useState<{ readonly serviceId: string; readonly name: string | null } | null>(null);
  const contextRef = useRef(context);
  contextRef.current = context;
  useEffect(() => {
    if (known || !serviceId) return;
    let active = true;
    getServiceItem(contextRef.current, serviceId).then(
      (item) => {
        if (active) setRead({ serviceId, name: item?.name ?? null });
      },
      () => {
        if (active) setRead({ serviceId, name: null });
      },
    );
    return () => {
      active = false;
    };
  }, [known, serviceId]);
  if (known) return known;
  return read?.serviceId === serviceId ? (read?.name ?? "Serviço não identificado") : "Carregando serviço…";
}

export function ServiceQuoteApproveDialog({
  context,
  quote: opened,
  canDecide,
  canEdit,
  serviceName: knownServiceName,
  workOrderLabel,
  onApproved,
  onRejected,
  onComplete,
  onStale,
  onClose,
}: {
  readonly context: ServiceQuotesApiContext;
  readonly quote: Pick<ServiceQuoteRow, "id" | "serviceCatalogId">;
  readonly canDecide: boolean;
  readonly canEdit: boolean;
  readonly serviceName?: string;
  readonly workOrderLabel?: string;
  readonly onApproved: (workOrderId: string | null) => void;
  readonly onRejected: () => void;
  /** Abre "Completar dados do orçamento" com o orçamento que a janela acabou de ler. */
  readonly onComplete: (quote: ServiceQuoteRow) => void;
  /** O orçamento já foi decidido por outra pessoa: a janela fecha, e a tela avisa e atualiza a lista. */
  readonly onStale: (message: string) => void;
  readonly onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<ServiceQuoteRow | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refusal, setRefusal] = useState<QuoteErrorOutcome | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [sending, setSending] = useState<"approve" | "reject" | null>(null);

  const serviceName = useQuoteServiceName(context, opened.serviceCatalogId, knownServiceName);
  const yard = useWorkOrderYardOptions(context);
  const catalog = useServiceVehicleDeclaration(context, opened.serviceCatalogId);
  const [answer, setAnswer] = useState<VehicleAnswer>("");
  const [plate, setPlate] = useState("");
  const [vehicleError, setVehicleError] = useState<string | null>(null);
  const contextRef = useRef(context);
  contextRef.current = context;
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const current = ++ticket.current;
    setLoadFailed(false);
    try {
      const fresh = await getServiceQuote(contextRef.current, opened.id);
      if (current === ticket.current) setLoaded(fresh);
    } catch {
      if (current !== ticket.current) return;
      setLoaded(null);
      setLoadFailed(true);
    }
  }, [opened.id]);

  useEffect(() => {
    void load();
    return () => {
      ticket.current += 1;
    };
  }, [load]);

  const approve = useMemo(() => createSubmitter((target: ServiceQuoteRow, vehicle: QuoteApproveVehicle) => approveServiceQuote(contextRef.current, target, vehicle)), []);
  const reject = useMemo(
    () => createRejectSubmitter((target: ServiceQuoteRow, text: string) => rejectServiceQuote(contextRef.current, target, text)),
    [],
  );

  async function applyRefusal(outcome: QuoteErrorOutcome) {
    if (outcome.action === "close_and_reload") {
      onStale(outcome.message);
      return;
    }
    if (outcome.action === "reload_here") {
      // Volta para os dados relidos; o motivo já digitado fica guardado.
      setRejecting(false);
      await load();
    }
    setRefusal(outcome);
  }

  async function sendApprove(target: ServiceQuoteRow) {
    // A placa já gravada no orçamento vale; só a digitada na janela vai no pedido.
    const missingVehicle = vehicleFormError(resolveIsVehicle(catalog.declared, answer), plate || (target.vehiclePlate ?? ""));
    setVehicleError(missingVehicle);
    if (missingVehicle) return;
    setSending("approve");
    const result = await approve(target, vehiclePayload({ declared: catalog.declared, answer, plate }));
    if (result.kind === "ignored") return;
    if (result.kind === "done") {
      onApproved(result.value.workOrderId);
      return;
    }
    if (result.kind === "failed") await applyRefusal(result.outcome);
    setSending(null);
  }

  async function sendReject(target: ServiceQuoteRow) {
    setReasonError(null);
    setSending("reject");
    const result = await reject(target, reason);
    if (result.kind === "ignored") return;
    if (result.kind === "done") {
      onRejected();
      return;
    }
    if (result.kind === "invalid") {
      setReasonError(result.errors[0]);
      focusField(REASON_ID);
    } else {
      await applyRefusal(result.outcome);
    }
    setSending(null);
  }

  const title = loaded && loaded.status !== "draft" ? "Dados do orçamento" : "Aprovar orçamento";
  const close = sending ? () => undefined : onClose;

  if (!loaded) {
    return (
      <Modal title={title} size="lg" open onClose={onClose}>
        {loadFailed ? (
          <div role="alert">
            <Alert title="Não foi possível carregar o orçamento" tone="danger">
              <Button type="button" variant="secondary" style={touchTarget} onClick={() => void load()}>
                Tentar de novo
              </Button>
            </Alert>
          </div>
        ) : (
          <div role="status">
            <span className="sr-only">Carregando o orçamento…</span>
            <Skeleton lines={6} />
          </div>
        )}
      </Modal>
    );
  }

  const quote = loaded;
  const draft = quote.status === "draft";
  // A placa que falta se completa aqui mesmo (ou não é pedida, em serviço que não é de veículo).
  const missingFields = quote.missingFields.filter((field) => field !== "vehicle_plate");
  const incomplete = missingFields.length > 0;
  const isVehicle = resolveIsVehicle(catalog.declared, answer);
  const needsData = incomplete || refusal?.action === "complete";
  const yardName = yard.yards.find((option) => option.id === quote.yardId)?.name;
  const yardUnavailable =
    Boolean(quote.yardId) && (yard.status === "forbidden" || (yard.status === "ready" && !yardName) || refusal?.action === "yard_unavailable");
  const blocked = refusal?.action === "blocked";
  const yardText = !quote.yardId ? "Não informado" : (yardName ?? (yard.status === "loading" ? "Carregando…" : "Pátio não disponível para você"));
  const asksPlate = isVehicle === true && (!quote.vehiclePlate || refusal?.message === VEHICLE_PLATE_INVALID);
  const showsVehicle = draft && canDecide && !needsData && !catalog.loading && (catalog.declared === null || asksPlate);
  const showsRefusal = refusal && refusal.action !== "yard_unavailable" && !(refusal.action === "reload_here" && incomplete);

  return (
    <Modal title={title} size="lg" open onClose={close}>
      <div style={bodyStyle}>
        <div style={headStyle}>
          <div>
            <span style={nameStyle}>{quote.number ?? "Orçamento sem número"}</span>
            <p style={mutedStyle}>{serviceName}</p>
          </div>
          <div>
            <p style={{ ...mutedStyle, textAlign: "right" }}>Total</p>
            <strong style={totalStyle}>{formatMoney(quote.frozenTotal, quote.frozenCurrency)}</strong>
          </div>
        </div>

        {showsRefusal ? (
          <div role="alert">
            <Alert title={refusal.action === "reload_here" ? "Confira antes de decidir" : "Não foi possível concluir"} tone={refusal.action === "reload_here" ? "warning" : "danger"}>
              {refusal.message}
            </Alert>
          </div>
        ) : null}
        {draft && incomplete ? (
          <Alert title={missingFieldsMessage(missingFields)} tone="warning">
            {canEdit ? "Complete os dados para poder aprovar." : "Peça a quem cria orçamentos para completar os dados."}
          </Alert>
        ) : null}
        {draft && yardUnavailable ? (
          <Alert title={YARD_UNAVAILABLE} tone="warning">
            {canEdit ? "Escolha outro pátio em Completar dados." : "Peça ao administrador o acesso ao pátio."}
          </Alert>
        ) : null}
        {draft && yard.status === "error" ? (
          <Alert title="Não foi possível carregar os pátios." tone="danger">
            <Button type="button" variant="secondary" style={touchTarget} onClick={yard.reload}>
              Tentar de novo
            </Button>
          </Alert>
        ) : null}

        <div className="pat-ab-detail-grid">
          <section className="pat-ab-detail-col">
            <h3 style={columnTitleStyle}>Veículo e proprietário</h3>
            <DetailProp label="Placa">{quote.vehiclePlate ?? "Não informada"}</DetailProp>
            <DetailProp label="Modelo">{quote.vehicleModel ?? "Não informado"}</DetailProp>
            <DetailProp label="Cor">{quote.vehicleColor ?? "Não informada"}</DetailProp>
            <DetailProp label="Proprietário">{quote.ownerName ?? "Não informado"}</DetailProp>
          </section>
          <section className="pat-ab-detail-col">
            <h3 style={columnTitleStyle}>Atendimento</h3>
            <DetailProp label="Pátio">{yardText}</DetailProp>
            <DetailProp label="Origem">{formatQuotePlace(quote, "service")}</DetailProp>
            <DetailProp label="Destino">{formatQuotePlace(quote, "destination")}</DetailProp>
            <DetailProp label="Acionamento">{quote.activationMode ?? "Não informado"}</DetailProp>
            {quote.workOrderId ? <DetailProp label="Ordem de serviço">{workOrderLabel ?? "Vinculado a uma ordem de serviço"}</DetailProp> : null}
          </section>
          <section className="pat-ab-detail-col">
            <h3 style={columnTitleStyle}>Valor</h3>
            <DetailProp label="Valor unitário">{formatMoney(quote.frozenUnitPrice, quote.frozenCurrency)}</DetailProp>
            <DetailProp label="Quantidade">{formatQuantity(quote.quantity)}</DetailProp>
            <DetailProp label="Origem do preço">{getServiceQuotePriceSourceLabel(quote.priceSource)}</DetailProp>
            <DetailProp label="Validade">{quote.validUntil ? formatServiceQuoteDate(quote.validUntil) : "Sem validade"}</DetailProp>
            <DetailProp label="Observações">{quote.notes ?? "Sem observações"}</DetailProp>
          </section>
        </div>

        {showsVehicle ? (
          <div className="pat-ab-detail-grid">
            {catalog.declared === null ? (
              <ChoiceField
                id="quote-approve-is-vehicle"
                legend={VEHICLE_QUESTION}
                name="quote-approve-is-vehicle"
                value={answer}
                options={VEHICLE_OPTIONS}
                onChange={(value) => setAnswer(value as VehicleAnswer)}
                error={answer === "" ? (vehicleError ?? undefined) : undefined}
              />
            ) : null}
            {asksPlate ? (
              <div className="ui-field">
                <Input id="quote-approve-plate" label="Placa do veículo *" value={plate} maxLength={10} autoComplete="off" aria-required onChange={(event) => setPlate(event.target.value)} />
                {vehicleError && !plate.trim() ? <small className="form-error" role="alert">{vehicleError}</small> : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {draft ? (
          <p style={mutedStyle}>Ao aprovar, será criada uma ordem de serviço com estes dados. O valor fica registrado neste orçamento.</p>
        ) : (
          <div className="pat-ab-detail-col">
            <DetailProp label="Situação">{getServiceQuoteStatusLabel(quote.status)}</DetailProp>
            {quote.status === "rejected" ? <DetailProp label="Motivo da recusa">{quote.rejectionReason ?? "Motivo não registrado"}</DetailProp> : null}
            {quote.rejectedAt ? <DetailProp label="Recusado em">{formatServiceQuoteDate(quote.rejectedAt)}</DetailProp> : null}
          </div>
        )}
      </div>

      {draft && canDecide ? (
        <footer style={footerStyle}>
          {rejecting ? (
            <>
              <label className="ui-field">
                <span>Motivo da recusa *</span>
                <textarea
                  id={REASON_ID}
                  className="ui-input"
                  style={reasonStyle}
                  value={reason}
                  maxLength={500}
                  autoFocus
                  aria-required
                  aria-invalid={reasonError ? true : undefined}
                  aria-describedby={reasonError ? `${REASON_ID}-error` : undefined}
                  onChange={(event) => setReason(event.target.value)}
                />
                {reasonError ? (
                  <small id={`${REASON_ID}-error`} className="form-error" role="alert">
                    {reasonError}
                  </small>
                ) : null}
              </label>
              <div style={actionsStyle}>
                <Button type="button" variant="ghost" style={touchTarget} disabled={sending !== null} onClick={() => { setRejecting(false); setReasonError(null); }}>
                  Voltar
                </Button>
                <Button type="button" variant="danger" style={touchTarget} disabled={sending !== null || blocked} onClick={() => void sendReject(quote)}>
                  {sending === "reject" ? "Recusando…" : "Confirmar recusa"}
                </Button>
              </div>
            </>
          ) : (
            <div style={actionsStyle}>
              <Button type="button" variant="secondary" style={touchTarget} disabled={sending !== null || blocked} onClick={() => setRejecting(true)}>
                Recusar
              </Button>
              {canEdit && (needsData || yardUnavailable) ? (
                <Button type="button" variant={needsData ? "primary" : "secondary"} style={touchTarget} disabled={sending !== null} onClick={() => onComplete(quote)}>
                  Completar dados
                </Button>
              ) : null}
              {!needsData ? (
                <Button type="button" style={touchTarget} disabled={sending !== null || blocked || yardUnavailable || yard.status !== "ready" || catalog.loading} onClick={() => void sendApprove(quote)}>
                  {sending === "approve" ? "Aprovando…" : "Aprovar"}
                </Button>
              ) : null}
            </div>
          )}
        </footer>
      ) : null}
    </Modal>
  );
}

function focusField(id: string) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  (document.getElementById(id) as HTMLElement | null)?.focus?.();
}
