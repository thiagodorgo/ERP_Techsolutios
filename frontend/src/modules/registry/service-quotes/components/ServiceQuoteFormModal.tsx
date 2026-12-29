import type { CSSProperties, FormEvent, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CepField, useCepFill } from "../../../../components/patterns/CepField";
import { ChoiceField } from "../../../../components/patterns/ChoiceField";
import { Accordion, Alert, Button, Input, Modal, Select } from "../../../../components/ui";
import { WorkOrderYardField } from "../../../work-orders/components/WorkOrderForm";
import { useServiceVehicleDeclaration } from "../../../work-orders/useServiceVehicleDeclaration";
import { useWorkOrderYardOptions } from "../../../work-orders/useWorkOrderYardOptions";
import { resolveIsVehicle, VEHICLE_ANSWER_REQUIRED, VEHICLE_OPTIONS, VEHICLE_QUESTION, type VehicleAnswer } from "../../../work-orders/work-order-vehicle";
import { createSubmitter, quoteErrorOutcome, type QuoteErrorOutcome } from "../service-quote-approve.model";
import {
  buildServiceQuoteBody,
  createClientActionKey,
  EMPTY_QUOTE_FORM,
  mergeQuoteForm,
  quoteFormFrom,
  validateQuoteForm,
  type QuoteForm,
  type QuoteFormErrors,
  type QuoteFormField,
} from "../service-quote-form.model";
import { formatMoney, getServiceQuotePriceSourceLabel } from "../service-quotes.adapter";
import { createServiceQuote, getServiceQuote, getWorkOrderYard, updateServiceQuote } from "../service-quotes.service";
import type { ServiceQuotePriceSource, ServiceQuoteReferenceOption, ServiceQuoteRow, ServiceQuotesApiContext } from "../service-quotes.types";
import { useQuoteServiceName } from "./ServiceQuoteApproveDialog";

// B-ORCAMENTO-COMPLETO — "Novo orçamento" e "Completar dados do orçamento". O orçamento nasce com tudo o que a ordem de
// serviço precisa: veículo, proprietário, pátio, origem e destino. Com OS, o pátio é o dela; com cliente, o nome do
// proprietário vem do cadastro. Ao completar, serviço, valor e quantidade ficam só leitura (o preço não muda).
// A validação e o corpo moram no modelo puro (`service-quote-form.model.ts`).

const FIELD_ID: Record<QuoteFormField, string> = {
  serviceCatalogId: "quote-field-service",
  workOrderId: "quote-field-work-order",
  customerId: "quote-field-customer",
  priceSource: "quote-field-price-source",
  unitPrice: "quote-field-unit-price",
  quantity: "quote-field-quantity",
  notes: "quote-field-notes",
  vehiclePlate: "quote-field-vehicle-plate",
  vehicleModel: "quote-field-vehicle-model",
  vehicleColor: "quote-field-vehicle-color",
  ownerName: "quote-field-owner-name",
  yardId: "quote-field-yard",
  activationMode: "quote-field-activation-mode",
  serviceAddress: "quote-field-service-address",
  serviceCity: "quote-field-service-city",
  serviceState: "quote-field-service-state",
  serviceZipCode: "quote-field-service-zip",
  serviceLatitude: "quote-field-service-latitude",
  serviceLongitude: "quote-field-service-longitude",
  destinationAddress: "quote-field-destination-address",
  destinationCity: "quote-field-destination-city",
  destinationState: "quote-field-destination-state",
  destinationZipCode: "quote-field-destination-zip",
  destinationLatitude: "quote-field-destination-latitude",
  destinationLongitude: "quote-field-destination-longitude",
};
// Na ordem em que aparecem: o foco vai para o primeiro campo com erro.
const FIELD_ORDER = Object.keys(FIELD_ID) as QuoteFormField[];

// Janela em paisagem: três colunas quando cabem; a tela estreita quebra em duas ou uma.
const columnsStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 270px), 1fr))", gap: "var(--space-16)", alignItems: "start" };
const columnStyle: CSSProperties = { display: "grid", gap: "var(--space-8)", alignContent: "start", minWidth: 0 };
const pairStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-8)", alignItems: "start" };
const cityStyle: CSSProperties = { display: "grid", gridTemplateColumns: "minmax(0, 5fr) minmax(0, 6fr) minmax(0, 3fr)", gap: "var(--space-8)", alignItems: "start" };
const titleStyle: CSSProperties = { margin: 0, fontSize: "var(--text-sm)", fontWeight: 800, color: "var(--text-primary)" };
const notesStyle: CSSProperties = { minHeight: 64, padding: "var(--space-8) var(--space-10)", resize: "vertical" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-12)", paddingTop: "var(--space-8)", position: "sticky", bottom: 0, background: "var(--surface-panel)" };
const touchTarget: CSSProperties = { minHeight: 44 };

const newActionId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `orcamento-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

type OrderYard = { readonly status: "loading" | "ready" | "refused" | "error"; readonly name: string; readonly message: string; readonly reload: () => void };

/** O pátio da OS escolhida. Trocar de OS apaga o anterior na hora, e a resposta atrasada da outra é descartada. */
function useOrderYard(context: ServiceQuotesApiContext, workOrderId: string): OrderYard {
  const [read, setRead] = useState<{ readonly workOrderId: string; readonly name?: string; readonly refused?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const contextRef = useRef(context);
  contextRef.current = context;
  useEffect(() => {
    setRead(null);
    if (!workOrderId) return;
    let active = true;
    getWorkOrderYard(contextRef.current, workOrderId).then(
      (yard) => {
        if (active) setRead({ workOrderId, name: yard.yardName });
      },
      (error: unknown) => {
        const reason = (error as { readonly reason?: unknown } | null)?.reason;
        const known = reason === "work_order_yard_missing" || reason === "work_order_not_found" || reason === "yard_not_available";
        if (active) setRead({ workOrderId, refused: known ? quoteErrorOutcome(error, "save").message : undefined });
      },
    );
    return () => {
      active = false;
    };
  }, [workOrderId, attempt]);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);

  const current = read?.workOrderId === workOrderId ? read : null;
  if (!current) return { status: "loading", name: "", message: "", reload };
  if (current.name) return { status: "ready", name: current.name, message: "", reload };
  if (current.refused) return { status: "refused", name: "", message: current.refused, reload };
  return { status: "error", name: "", message: "Não foi possível ler o pátio da ordem de serviço.", reload };
}

export function ServiceQuoteFormModal({
  context,
  services = [],
  customers = [],
  workOrders = [],
  quote,
  onClose,
  onSaved,
  onStale,
}: {
  readonly context: ServiceQuotesApiContext;
  readonly services?: readonly ServiceQuoteReferenceOption[];
  readonly customers?: readonly ServiceQuoteReferenceOption[];
  readonly workOrders?: readonly ServiceQuoteReferenceOption[];
  /** Com orçamento, a janela completa os dados dele; sem, cria um novo. */
  readonly quote?: ServiceQuoteRow;
  readonly onClose: () => void;
  readonly onSaved: (saved: ServiceQuoteRow | null) => void;
  /** O orçamento já não está em rascunho: a janela fecha, e a tela avisa e atualiza a lista. */
  readonly onStale?: (message: string) => void;
}) {
  const completing = quote !== undefined;
  const [base, setBase] = useState<{ readonly form: QuoteForm; readonly version: number; readonly ownerName: string | null }>(() => ({
    form: quote ? quoteFormFrom(quote) : EMPTY_QUOTE_FORM,
    version: quote?.version ?? 0,
    ownerName: quote?.ownerName ?? null,
  }));
  const [form, setForm] = useState<QuoteForm>(base.form);
  // Ao completar, o que falta já aparece marcado.
  const [errors, setErrors] = useState<QuoteFormErrors>(() => (completing ? validateQuoteForm(base.form, true) : {}));
  const [pointsOpened, setPointsOpened] = useState(false);
  const [refusal, setRefusal] = useState<QuoteErrorOutcome | null>(null);
  const [saving, setSaving] = useState(false);
  const [focusTarget, setFocusTarget] = useState<QuoteFormField | null>(null);

  // F25 — mesma pergunta da aprovação: só quando o cadastro do serviço não diz. A resposta decide se a placa é exigida.
  const catalog = useServiceVehicleDeclaration(context, form.serviceCatalogId || null);
  const [answer, setAnswer] = useState<VehicleAnswer>("");
  const [answerError, setAnswerError] = useState(false);
  const asksVehicle = Boolean(form.serviceCatalogId) && !catalog.loading && catalog.declared === null;
  const isVehicle = form.serviceCatalogId ? resolveIsVehicle(catalog.declared, answer) : undefined;

  const cepFill = useCepFill();
  const yardLocked = Boolean(form.workOrderId);
  const yard = useWorkOrderYardOptions(context, base.form.yardId);
  const orderYard = useOrderYard(context, form.workOrderId);
  const serviceName = useQuoteServiceName(context, completing ? form.serviceCatalogId : null, services.find((option) => option.id === form.serviceCatalogId)?.label);
  const customerName = customers.find((option) => option.id === form.customerId)?.label;

  const contextRef = useRef(context);
  contextRef.current = context;
  // A chave de reenvio nasce com a janela e só troca quando os dados mudam.
  const [actionKeyFor] = useState(() => createClientActionKey(newActionId));
  const quoteId = quote?.id;
  const send = useMemo(
    () =>
      createSubmitter(
        (body: Record<string, unknown>) => (quoteId ? updateServiceQuote(contextRef.current, quoteId, body) : createServiceQuote(contextRef.current, body)),
        "save",
      ),
    [quoteId],
  );

  useEffect(() => {
    if (!focusTarget) return;
    if (typeof document !== "undefined" && typeof document.getElementById === "function") {
      (document.getElementById(FIELD_ID[focusTarget]) as HTMLElement | null)?.focus?.();
    }
    setFocusTarget(null);
  }, [focusTarget]);

  function update(field: QuoteFormField, value: string) {
    if (field === "serviceCatalogId") setAnswer("");
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function applyRefusal(outcome: QuoteErrorOutcome) {
    if (outcome.action === "close_and_reload" && onStale) {
      onStale(outcome.message);
      return;
    }
    if (outcome.action === "yard_unavailable") yard.reload();
    if (outcome.action === "reload_order_yard") orderYard.reload();
    if (outcome.action === "reload_here" && quoteId) {
      try {
        const latest = await getServiceQuote(contextRef.current, quoteId);
        if (latest.status !== "draft" && onStale) {
          onStale("Este orçamento não está mais em rascunho.");
          return;
        }
        const latestForm = quoteFormFrom(latest);
        const merged = mergeQuoteForm(form, base.form, latestForm);
        setBase({ form: latestForm, version: latest.version, ownerName: latest.ownerName });
        setForm(merged);
        setErrors(validateQuoteForm({ ...merged, yardId: yard.yardId || latestForm.yardId }, true, isVehicle));
      } catch {
        setRefusal({ message: "Este orçamento mudou e não foi possível reler. Feche e abra de novo.", action: "blocked" });
        return;
      }
    }
    setRefusal(outcome);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    const input: QuoteForm = { ...form, yardId: yardLocked ? "" : yard.yardId };
    const found = validateQuoteForm(input, completing, isVehicle);
    setErrors(found);
    const unanswered = asksVehicle && answer === "";
    setAnswerError(unanswered);
    const first = FIELD_ORDER.find((field) => found[field]);
    if (first) {
      if (found.serviceLatitude || found.serviceLongitude || found.destinationLatitude || found.destinationLongitude) setPointsOpened(true);
      setFocusTarget(first);
      return;
    }
    if (unanswered) return;
    setRefusal(null);
    setSaving(true);
    const body = completing
      ? buildServiceQuoteBody(input, { expectedVersion: base.version })
      : buildServiceQuoteBody(input, { clientActionId: actionKeyFor(input) });
    if (isVehicle === false) delete body.vehicle_plate;
    const result = await send(body);
    if (result.kind === "ignored") return;
    if (result.kind === "done") {
      onSaved(result.value);
      return;
    }
    if (result.kind === "failed") await applyRefusal(result.outcome);
    setSaving(false);
  }

  const canSubmit = !saving && !catalog.loading && refusal?.action !== "blocked" && (yardLocked ? orderYard.status === "ready" : yard.canSubmit);

  const field = (name: QuoteFormField, label: string, options: Partial<FieldOptions> = {}) => (
    <Field id={FIELD_ID[name]} label={label} value={form[name]} error={errors[name]} onChange={(value) => update(name, value)} {...options} />
  );

  const place = (prefix: "service" | "destination", title: string, addressLabel: string) => {
    const address = `${prefix}Address` as const;
    const city = `${prefix}City` as const;
    const state = `${prefix}State` as const;
    const zipCode = `${prefix}ZipCode` as const;
    const latitude = `${prefix}Latitude` as const;
    const longitude = `${prefix}Longitude` as const;
    return (
      <>
        <h3 style={titleStyle}>{title}</h3>
        {field(address, addressLabel, { required: true, maxLength: 500 })}
        <div style={cityStyle}>
          <CepField
            id={FIELD_ID[zipCode]}
            context={context}
            value={form[zipCode]}
            onValueChange={(value) => update(zipCode, value)}
            line={{ value: form[address], onChange: (value) => update(address, value) }}
            onFound={(found) => {
              update(city, cepFill(city, form[city], found.cidade));
              update(state, cepFill(state, form[state], found.uf));
            }}
          />
          {field(city, "Cidade", { maxLength: 120 })}
          {field(state, "UF", { maxLength: 2 })}
        </div>
        <Accordion key={pointsOpened ? "aberto" : "livre"} title="Usar ponto no mapa" defaultOpen={pointsOpened || Boolean(base.form[latitude] || base.form[longitude])}>
          <div style={pairStyle}>
            {field(latitude, "Latitude", { inputMode: "decimal" })}
            {field(longitude, "Longitude", { inputMode: "decimal" })}
          </div>
        </Accordion>
      </>
    );
  };

  return (
    <Modal title={completing ? "Completar dados do orçamento" : "Novo orçamento"} size="lg" open onClose={saving ? () => undefined : onClose}>
      <form onSubmit={handleSubmit} noValidate>
        {refusal ? (
          <div role="alert" style={{ marginBottom: "var(--space-12)" }}>
            <Alert title={refusal.action === "reload_here" ? "Confira antes de salvar" : "Não foi possível salvar"} tone={refusal.action === "reload_here" ? "warning" : "danger"}>
              {refusal.message}
            </Alert>
          </div>
        ) : null}

        <div style={columnsStyle}>
          <section style={columnStyle}>
            <h3 style={titleStyle}>Serviço e valor</h3>
            {completing ? (
              <>
                {field("serviceCatalogId", "Serviço", { value: serviceName, readOnly: true })}
                {form.workOrderId
                  ? field("workOrderId", "Ordem de serviço", { value: workOrders.find((option) => option.id === form.workOrderId)?.label ?? "Vinculado a uma ordem de serviço", readOnly: true })
                  : null}
                {form.customerId ? field("customerId", "Cliente", { value: customerName ?? base.ownerName ?? "Cliente vinculado", readOnly: true }) : null}
                {field("priceSource", "Origem do preço", { value: getServiceQuotePriceSourceLabel(form.priceSource), readOnly: true })}
                <div style={pairStyle}>
                  {field("unitPrice", "Valor unitário", { value: formatMoney(quote.frozenUnitPrice, quote.frozenCurrency), readOnly: true })}
                  {field("quantity", "Quantidade", { readOnly: true })}
                </div>
              </>
            ) : (
              <>
                <RefSelect id={FIELD_ID.serviceCatalogId} label="Serviço *" value={form.serviceCatalogId} error={errors.serviceCatalogId} required onChange={(value) => update("serviceCatalogId", value)}>
                  <option value="">Escolha o serviço</option>
                  <Options options={services} />
                </RefSelect>
                <RefSelect id={FIELD_ID.workOrderId} label="Ordem de serviço" value={form.workOrderId} onChange={(value) => update("workOrderId", value)}>
                  <option value="">Sem ordem de serviço</option>
                  <Options options={workOrders} />
                </RefSelect>
                <RefSelect id={FIELD_ID.customerId} label="Cliente" value={form.customerId} onChange={(value) => { update("customerId", value); setErrors((current) => ({ ...current, ownerName: undefined })); }}>
                  <option value="">Sem cliente (tarifa padrão)</option>
                  <Options options={customers} />
                </RefSelect>
                <RefSelect id={FIELD_ID.priceSource} label="Origem do preço" value={form.priceSource} onChange={(value) => update("priceSource", value as ServiceQuotePriceSource)}>
                  <option value="tariff">Tarifa publicada (a vigente)</option>
                  <option value="manual">Manual (informar valor)</option>
                </RefSelect>
                <div style={pairStyle}>
                  {form.priceSource === "manual" ? field("unitPrice", "Valor unitário (R$)", { required: true, inputMode: "decimal" }) : null}
                  {field("quantity", "Quantidade", { required: true, inputMode: "decimal" })}
                </div>
                <label className="ui-field">
                  <span>Observações</span>
                  <textarea id={FIELD_ID.notes} className="ui-input" style={notesStyle} rows={2} value={form.notes} maxLength={2000} onChange={(event) => update("notes", event.target.value)} />
                </label>
              </>
            )}
          </section>

          <section style={columnStyle}>
            <h3 style={titleStyle}>Veículo e pátio</h3>
            {asksVehicle ? (
              <ChoiceField
                id="quote-field-is-vehicle"
                legend={VEHICLE_QUESTION}
                name="quote-field-is-vehicle"
                value={answer}
                options={VEHICLE_OPTIONS}
                onChange={(value) => setAnswer(value as VehicleAnswer)}
                error={answerError && answer === "" ? VEHICLE_ANSWER_REQUIRED : undefined}
              />
            ) : null}
            <div style={pairStyle}>
              {isVehicle === false ? null : field("vehiclePlate", "Placa", { required: true, maxLength: 10, onChange: (value) => update("vehiclePlate", value.toUpperCase()) })}
              {field("vehicleColor", "Cor", { required: true, maxLength: 40 })}
            </div>
            {field("vehicleModel", "Modelo", { required: true, maxLength: 120 })}
            {form.customerId
              ? field("ownerName", "Proprietário", { value: customerName ?? base.ownerName ?? "Nome do cliente", readOnly: true, helper: "Copiado do cadastro do cliente." })
              : field("ownerName", "Proprietário", { required: true, maxLength: 120 })}
            {yardLocked ? (
              <>
                <Input
                  id={FIELD_ID.yardId}
                  label="Pátio responsável"
                  value={orderYard.status === "ready" ? orderYard.name : orderYard.status === "loading" ? "Carregando…" : "Sem pátio para mostrar"}
                  readOnly
                  helper="É o pátio da ordem de serviço."
                />
                {orderYard.message ? (
                  <div role="alert">
                    <Alert title={orderYard.message} tone="warning">
                      {orderYard.status === "error" ? (
                        <Button type="button" variant="secondary" style={touchTarget} onClick={orderYard.reload}>
                          Tentar de novo
                        </Button>
                      ) : (
                        "Escolha outra ordem de serviço ou siga sem ela."
                      )}
                    </Alert>
                  </div>
                ) : null}
              </>
            ) : (
              <WorkOrderYardField yard={yard} id={FIELD_ID.yardId} error={yard.yardId ? null : errors.yardId} />
            )}
            {field("activationMode", "Modo de acionamento (opcional)", { maxLength: 120 })}
          </section>

          <section style={columnStyle}>
            {place("service", "Origem", "Endereço de origem")}
            {place("destination", "Destino", "Endereço de destino")}
          </section>
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" style={touchTarget} onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" style={touchTarget} disabled={!canSubmit}>
            {saving ? "Salvando…" : completing ? "Salvar dados" : "Criar orçamento"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

type FieldOptions = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly required: boolean;
  readonly readOnly: boolean;
  readonly helper: string;
  readonly maxLength: number;
  readonly inputMode: "decimal";
};

function Field({ id, label, value, onChange, error, required, ...props }: { readonly id: string; readonly label: string; readonly error?: string } & Pick<FieldOptions, "value" | "onChange"> & Partial<FieldOptions>) {
  return (
    <div className="ui-field">
      <Input
        id={id}
        label={required ? `${label} *` : label}
        value={value}
        title={props.readOnly ? value : undefined}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
        {...props}
      />
      <FieldError id={id} error={error} />
    </div>
  );
}

function RefSelect({ id, label, value, error, required, onChange, children }: { readonly id: string; readonly label: string; readonly value: string; readonly error?: string; readonly required?: boolean; readonly onChange: (value: string) => void; readonly children: ReactNode }) {
  return (
    <div className="ui-field">
      <Select
        id={id}
        label={label}
        value={value}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </Select>
      <FieldError id={id} error={error} />
    </div>
  );
}

function Options({ options }: { readonly options: readonly ServiceQuoteReferenceOption[] }) {
  return (
    <>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </>
  );
}

function FieldError({ id, error }: { readonly id: string; readonly error?: string }) {
  return error ? (
    <small className="form-error" id={`${id}-error`} style={{ color: "var(--color-status-danger)" }}>
      {error}
    </small>
  ) : null;
}
