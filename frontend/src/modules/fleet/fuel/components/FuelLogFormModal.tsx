import type { CSSProperties, FormEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { listFinancialAccounts } from "../../../finance/accounts/financial-accounts.service";
import type { FinancialAccountsData } from "../../../finance/accounts/financial-accounts.types";
import { fleetCardName, formatInvoiceDay, listFleetCardOptions, type FleetCardOption } from "../../../finance/fleet-cards/fleet-cards.service";
import { getPayableForSource } from "../../../finance/payable-source/payable-source.service";
import type { BaixaPaymentMethod } from "../../../finance/titles/financial-titles.types";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import type { Vehicle } from "../../../registry/vehicles/vehicles.types";
import { listUserOptions } from "../../../users/users.service";
import type { UserOptionsData } from "../../../users/users.types";
import {
  FUEL_TYPE_OPTIONS,
  STATION_TYPE_OPTIONS,
  createFuelLogClientActionKeySource,
  formatUnitValue,
  interpretFuelLogSubmitError,
  parseIntStrict,
  parsePtBrNumber,
  validateFuelLog,
} from "../fuel-logs.adapter";
import { createFuelLog, getFuelLog, listFuelStockOptions, updateFuelLog, type FuelStockOptions } from "../fuel-logs.service";
import type { FuelLog, FuelLogCreatePayload, FuelLogDraft, FuelLogField, FuelLogUpdatePayload, FuelLogsApiContext, FuelPaymentMode, StationType } from "../fuel-logs.types";

const FIELD_ID: Record<string, string> = {
  vehicleId: "fuel-field-vehicle",
  operatorId: "fuel-field-operator",
  fueledAt: "fuel-field-fueled-at",
  fuelType: "fuel-field-type",
  liters: "fuel-field-liters",
  totalValue: "fuel-field-total-value",
  odometer: "fuel-field-odometer",
  station: "fuel-field-station",
  stationType: "fuel-field-station-type",
  supplierId: "fuel-field-supplier",
  fleetCardId: "fuel-field-fleet-card",
  notes: "fuel-field-notes",
};

const PAYMENT_OPTIONS: readonly { readonly value: FuelPaymentMode; readonly label: string }[] = [
  { value: "on_account", label: "A prazo" },
  { value: "paid_now", label: "Pago na hora" },
  { value: "fleet_card", label: "Cartão da frota" },
];

const SETTLEMENT_OPTIONS: Readonly<Record<BaixaPaymentMethod, string>> = {
  pix: "Pix", transfer: "Transferência", boleto: "Boleto", cash: "Dinheiro", card: "Cartão",
};

// Aviso de conta gerada. Só com o título que o servidor devolveu: sem leitura, não se anuncia conta.
async function payableNotice(context: FuelLogsApiContext, saved: FuelLog): Promise<string | undefined> {
  const { title } = await getPayableForSource(context, "fuel-logs", saved.id);
  const [, month, day] = title?.dueDate.slice(0, 10).split("-") ?? [];
  if (!title || !month || !day) return undefined;
  const amount = title.amount.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  if (title.status === "paid") return `Abastecimento salvo. Pagamento de ${amount} registrado.`;
  return `Abastecimento salvo. Conta de ${amount} vence em ${day}/${month}.`;
}

// Janela estável de fornecedores ATIVOS para o seletor (evita refetch a cada render do modal).
const SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "active", limit: 100 };

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
  alignItems: "start",
  gap: "var(--space-12)",
};

const fieldsetStyle: CSSProperties = { border: 0, margin: 0, padding: 0, minWidth: 0 };
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const halfWidth: CSSProperties = { gridColumn: "span 2" };
// O rodapé fica pregado no pé da janela em paisagem: salvar não depende de rolar.
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", position: "sticky", bottom: 0, background: "var(--surface-panel)", paddingTop: "var(--space-12)" };
const mutedNoteStyle: CSSProperties = { display: "block", marginTop: "var(--space-4)", fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const sectionTitleStyle: CSSProperties = {
  ...fullWidth,
  margin: "var(--space-8) 0 0",
  paddingTop: "var(--space-8)",
  borderTop: "1px solid var(--border-subtle)",
  fontSize: "var(--text-sm)",
  fontWeight: 700,
  color: "var(--text-secondary)",
};

// ISO -> valor de <input type="datetime-local"> (YYYY-MM-DDTHH:mm) na hora local.
function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return defaultDateTimeLocal();
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return defaultDateTimeLocal();
  return formatLocal(date);
}

function defaultDateTimeLocal(): string {
  return formatLocal(new Date());
}

function formatLocal(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function FuelLogFormModal({
  log,
  vehicles,
  context,
  canReadUsers = false,
  canReadInventory = false,
  canSettleNow = false,
  canReadFinancialAccounts = false,
  currentUser,
  canReadPayable = false,
  onClose,
  onSaved,
}: {
  readonly log: FuelLog | null;
  readonly vehicles: readonly Vehicle[];
  readonly context: FuelLogsApiContext;
  readonly canReadUsers?: boolean;
  readonly canReadInventory?: boolean;
  readonly canSettleNow?: boolean;
  readonly canReadFinancialAccounts?: boolean;
  readonly currentUser?: { readonly id: string; readonly name: string };
  readonly canReadPayable?: boolean;
  readonly onClose: () => void;
  readonly onSaved: (saved?: FuelLog, notice?: string) => void;
}) {
  // A chave deste lançamento: a nova tentativa (e a página recarregada) manda a mesma, e o servidor não grava duas vezes.
  const [actionKeys] = useState(() => createFuelLogClientActionKeySource());
  const actionIdRef = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  if (!log && actionIdRef.current === undefined) actionIdRef.current = actionKeys.take();
  const isEdit = Boolean(log);
  const [vehicleId, setVehicleId] = useState(log?.vehicleId ?? "");
  const [selectedOperatorId, setOperatorId] = useState("");
  const operatorId = canReadUsers ? selectedOperatorId : currentUser?.id ?? "";
  const [operatorOptions, setOperatorOptions] = useState<UserOptionsData | null>(null);
  const [fueledAt, setFueledAt] = useState(toDateTimeLocalValue(log?.fueledAt));
  const [fuelType, setFuelType] = useState(log?.fuelType && FUEL_TYPE_OPTIONS.some((o) => o.value === log.fuelType) ? log.fuelType : "gasolina");
  const [liters, setLiters] = useState(log?.liters != null ? log.liters.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
  const [totalValue, setTotalValue] = useState(
    log?.totalValue != null ? log.totalValue.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "",
  );
  const [odometer, setOdometer] = useState(log?.odometer != null ? String(log.odometer) : "");
  const [station, setStation] = useState(log?.station ?? "");
  // Ω4C PR-05 — Posto (interno/externo) + fornecedor condicional + "desconsiderar último KM".
  const [stationType, setStationType] = useState<StationType>(log?.stationType ?? "external");
  const [stockItemId, setStockItemId] = useState("");
  const [fuelStock, setFuelStock] = useState<FuelStockOptions | null>(null);
  const [stockAttempt, setStockAttempt] = useState(0);
  const [supplierId, setSupplierId] = useState(log?.supplierId ?? "");
  const [ignorePreviousOdometer, setIgnorePreviousOdometer] = useState(false);
  const loggedMode = log?.paymentMode ?? "on_account";
  const [paymentMode, setPaymentMode] = useState<FuelPaymentMode>(loggedMode === "internal" ? "on_account" : loggedMode);
  const [accountId, setAccountId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<BaixaPaymentMethod | "">("");
  const [accounts, setAccounts] = useState<FinancialAccountsData | null>(null);
  const [accountAttempt, setAccountAttempt] = useState(0);
  const loggedDue = log?.paymentDueDate?.slice(0, 10) ?? "";
  const [paymentDueDate, setPaymentDueDate] = useState(loggedDue);
  const [fleetCardId, setFleetCardId] = useState(log?.fleetCardId ?? "");
  const [cardOptions, setCardOptions] = useState<{ readonly day: string; readonly items: readonly FleetCardOption[] | null } | null>(null);
  const [cardAttempt, setCardAttempt] = useState(0);
  const [notes, setNotes] = useState(log?.notes ?? "");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FuelLogField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (isEdit || !canReadUsers) return;
    let current = true;
    setOperatorOptions(null);
    void listUserOptions(context).then((options) => {
      if (current) setOperatorOptions(options);
    });
    return () => { current = false; };
  }, [canReadUsers, context, isEdit]);

  const { items: suppliers } = useSuppliers(SUPPLIER_FILTERS);
  // Opções do seletor de fornecedor: ativos do tenant + o fornecedor já vinculado (se estiver inativo/fora
  // da janela, ainda assim aparece para não perder o vínculo na edição). Só o NOME como label (§2.8).
  const supplierOptions = useMemo(() => {
    const options = suppliers.map((supplier) => ({ id: supplier.id, name: supplier.name }));
    const currentId = log?.supplierId;
    if (currentId && !options.some((option) => option.id === currentId)) {
      options.unshift({ id: currentId, name: log?.supplierName ?? "Fornecedor vinculado" });
    }
    return options;
  }, [suppliers, log?.supplierId, log?.supplierName]);

  const isExternal = stationType === "external";
  const canChooseStock = !isEdit && !isExternal && canReadInventory;

  useEffect(() => {
    if (!canChooseStock) return;
    let current = true;
    void listFuelStockOptions(context, () => current).then((result) => {
      if (current) setFuelStock(result);
    });
    return () => { current = false; };
  }, [canChooseStock, context, stockAttempt]);

  // Compra antiga no cartão, de antes do cadastro de cartões: segue com o vencimento digitado até alguém escolher o cartão.
  const oldCardPurchase = log?.paymentMode === "fleet_card" && !log.fleetCardId;
  const onFleetCard = isExternal && paymentMode === "fleet_card";
  const needsDueDate = paymentMode === "on_account" || (paymentMode === "fleet_card" && oldCardPurchase && !fleetCardId);
  const fueledDay = fueledAt.slice(0, 10);
  const cardChoice = cardOptions?.day === fueledDay ? cardOptions.items : undefined;
  // Sem mexer no cartão nem no dia, vale o vencimento gravado: mudar a regra do cartão não muda conta antiga.
  const keepsInvoice = Boolean(log?.fleetCardId) && fleetCardId === log?.fleetCardId && fueledDay === toDateTimeLocalValue(log?.fueledAt).slice(0, 10);
  const invoiceDue = keepsInvoice ? loggedDue : cardChoice?.find((card) => card.id === fleetCardId)?.dueDate ?? "";
  const fromExpenseReport = log?.paymentMode === "expense_report";
  const unitValue = formatUnitValue(parsePtBrNumber(totalValue), parsePtBrNumber(liters));
  const settling = !isEdit && isExternal && paymentMode === "paid_now" && canSettleNow;
  const eligibleAccounts = accounts?.items.filter((account) => account.active && account.currency === "BRL") ?? [];

  useEffect(() => {
    if (!settling || !canReadFinancialAccounts) return;
    let current = true;
    setAccounts(null);
    void listFinancialAccounts(context).then((result) => { if (current) setAccounts(result); });
    return () => { current = false; };
  }, [accountAttempt, canReadFinancialAccounts, context, settling]);

  // Os cartões e o vencimento da fatura dependem do dia do abastecimento.
  useEffect(() => {
    if (!onFleetCard || !fueledDay || Number.isNaN(Date.parse(fueledDay))) return;
    let current = true;
    void listFleetCardOptions(context, new Date(fueledAt).toISOString(), log?.fleetCardId ?? undefined).then(
      (items) => { if (current) setCardOptions({ day: fueledDay, items }); },
      () => { if (current) setCardOptions({ day: fueledDay, items: null }); },
    );
    return () => { current = false; };
    // Só o dia muda a fatura: a hora não relê.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onFleetCard, fueledDay, context, log?.fleetCardId, cardAttempt]);

  function handleStationTypeChange(next: StationType) {
    setStationType(next);
    setStockItemId("");
    setFuelStock(null);
    // INTERNO nunca leva fornecedor — limpa o campo e o erro ao alternar (espelho do backend 422).
    if (next === "internal") {
      setSupplierId("");
      setFieldErrors((prev) => ({ ...prev, supplierId: undefined }));
    }
  }

  function buildDraft(): FuelLogDraft {
    return {
      vehicleId: vehicleId.trim(),
      // datetime-local não carrega fuso; convertemos para ISO na fronteira.
      fueledAt: fueledAt.trim() ? new Date(fueledAt).toISOString() : "",
      fuelType,
      liters: parsePtBrNumber(liters),
      totalValue: parsePtBrNumber(totalValue),
      odometer: parseIntStrict(odometer),
      station: station.trim() || undefined,
      stationType,
      supplierId: isExternal ? supplierId.trim() || undefined : undefined,
      notes: notes.trim() || undefined,
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setServerError(null);

    const draft = buildDraft();
    const errors = validateFuelLog(draft);
    if (!isEdit && !operatorId.trim()) {
      errors.push({ field: "operatorId", message: "Informe quem realizou o abastecimento." });
    }
    if (onFleetCard && !fleetCardId && !oldCardPurchase) {
      errors.push({ field: "fleetCardId", message: "Escolha o cartão da frota." });
    }
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<FuelLogField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});
    const needsSettlement = settling && (draft.totalValue ?? 0) > 0;
    if (needsSettlement && (!canReadFinancialAccounts || !eligibleAccounts.some((account) => account.id === accountId) || !paymentMethod)) {
      setServerError("Escolha a conta e o meio de pagamento para registrar a baixa.");
      return;
    }

    // Números já validados como definidos acima.
    const payload: FuelLogCreatePayload = {
      vehicleId: draft.vehicleId,
      fueledAt: draft.fueledAt,
      fuelType: draft.fuelType,
      liters: draft.liters as number,
      totalValue: draft.totalValue as number,
      odometer: draft.odometer as number,
      station: draft.station,
      // Ω4C PR-05 — posto/fornecedor; INTERNO não envia supplier (o backend rejeita com 422).
      stationType: draft.stationType,
      supplierId: draft.supplierId,
      // Flag transiente: só vai ao backend quando marcada (override do guard de odômetro).
      ignorePreviousOdometer: ignorePreviousOdometer || undefined,
      notes: draft.notes,
      // Forma de pagamento só no posto externo; na edição, só o que a pessoa mudou.
      ...(isExternal && !fromExpenseReport && paymentMode !== "not_informed" && (!log || paymentMode !== log.paymentMode)
        ? { paymentMode }
        : undefined),
      ...(isExternal && needsDueDate && paymentDueDate && (!log || paymentDueDate !== loggedDue || paymentMode !== log.paymentMode)
        ? { paymentDueDate }
        : undefined),
      ...(onFleetCard && fleetCardId && fleetCardId !== log?.fleetCardId ? { fleetCardId } : undefined),
    };

    inFlight.current = true;
    setSaving(true);
    try {
      let saved: FuelLog | null;
      let lookupFailed = false;
      if (log) {
        const patch: FuelLogUpdatePayload = {
          ...(fueledAt !== toDateTimeLocalValue(log.fueledAt) ? { fueledAt: payload.fueledAt } : {}),
          ...(payload.fuelType !== log.fuelType ? { fuelType: payload.fuelType } : {}),
          ...(payload.liters !== log.liters ? { liters: payload.liters } : {}),
          ...(payload.totalValue !== log.totalValue ? { totalValue: payload.totalValue } : {}),
          ...(payload.odometer !== log.odometer ? { odometer: payload.odometer } : {}),
          ...(payload.stationType !== log.stationType ? { stationType: payload.stationType } : {}),
          ...(isExternal && payload.supplierId !== log.supplierId ? { supplierId: payload.supplierId } : {}),
          ...(payload.station && payload.station !== log.station ? { station: payload.station } : {}),
          ...(payload.notes && payload.notes !== log.notes ? { notes: payload.notes } : {}),
          ...(payload.paymentMode ? { paymentMode: payload.paymentMode } : {}),
          ...(payload.paymentDueDate ? { paymentDueDate: payload.paymentDueDate } : {}),
          ...(payload.fleetCardId ? { fleetCardId: payload.fleetCardId } : {}),
        };
        const updated = Object.keys(patch).length ? await updateFuelLog(context, log.id, patch) : log;
        if (!mounted.current) return;
        const reread = await getFuelLog(context, log.id).catch(() => null);
        lookupFailed = reread === null;
        saved = reread ?? updated;
      } else {
        const createPayload: FuelLogCreatePayload = {
          ...payload,
          ...(canChooseStock && fuelStock?.status === "ready" && fuelStock.options.some((option) => option.id === stockItemId)
            ? { stockItemId }
            : {}),
          ...(needsSettlement && paymentMethod ? { financialAccountId: accountId, paymentMethod } : {}),
          operatorId: operatorId.trim(),
          clientActionId: actionIdRef.current,
        };
        saved = await createFuelLog(context, createPayload);
        // O servidor confirmou: o próximo formulário é outro lançamento, com outra chave.
        actionKeys.release();
      }
      if (!mounted.current) return;
      const notice = saved && canReadPayable && saved.stationType === "external" ? await payableNotice(context, saved) : undefined;
      if (mounted.current) onSaved(saved ?? undefined, lookupFailed ? "Abastecimento salvo. Não foi possível conferir o registro agora." : notice);
    } catch (error) {
      if (!mounted.current) return;
      const feedback = interpretFuelLogSubmitError(error);
      if (feedback.field) {
        setFieldErrors((prev) => ({ ...prev, [feedback.field as FuelLogField]: feedback.message }));
        focusField(feedback.field);
      }
      setServerError(feedback.message);
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  // Fechar é descartar o lançamento: o próximo formulário aberto ganha outra chave. Com o envio em andamento não há
  // descarte: a chave só sai quando o servidor confirmar.
  function handleClose() {
    if (inFlight.current) return;
    if (!log) actionKeys.release();
    onClose();
  }

  return (
    <Modal title={isEdit ? "Editar abastecimento" : "Novo lançamento"} open size="lg" onClose={handleClose}>
      <form className="fleet-fuel-form" onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        {/* Os campos travam desde o envio até a resposta. */}
        <fieldset disabled={saving} style={fieldsetStyle}>
        <div style={gridStyle}>
          <div style={halfWidth}>
            <Select
              id={FIELD_ID.vehicleId}
              label="Viatura *"
              value={vehicleId}
              disabled={isEdit}
              aria-required
              aria-invalid={fieldErrors.vehicleId ? true : undefined}
              aria-describedby={fieldErrors.vehicleId ? `${FIELD_ID.vehicleId}-error` : undefined}
              onChange={(event) => setVehicleId(event.target.value)}
            >
              <option value="">Selecione a viatura…</option>
              {vehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>
                  {vehicle.plate}
                  {vehicle.model ? ` — ${vehicle.model}` : ""}
                </option>
              ))}
            </Select>
            {fieldErrors.vehicleId ? (
              <small className="form-error" id={`${FIELD_ID.vehicleId}-error`}>
                {fieldErrors.vehicleId}
              </small>
            ) : null}
          </div>

          {!isEdit && (canReadUsers ? (
            <div style={halfWidth}>
              <Select
                id={FIELD_ID.operatorId}
                label="Operador *"
                value={operatorId}
                required
                aria-invalid={fieldErrors.operatorId ? true : undefined}
                aria-describedby={fieldErrors.operatorId ? `${FIELD_ID.operatorId}-error` : undefined}
                onChange={(event) => setOperatorId(event.target.value)}
              >
                <option value="">Selecione quem abasteceu…</option>
                {operatorOptions?.items.filter((option) => option.active).map((option) => (
                  <option key={option.id} value={option.id}>{option.name}</option>
                ))}
              </Select>
              {operatorOptions === null && <small role="status">Carregando operadores…</small>}
              {operatorOptions?.source === "fallback" || operatorOptions?.source === "forbidden" ? (
                <small role="alert">Não foi possível consultar os operadores.</small>
              ) : null}
              {fieldErrors.operatorId && (
                <small className="form-error" id={`${FIELD_ID.operatorId}-error`}>{fieldErrors.operatorId}</small>
              )}
            </div>
          ) : (
            <div style={halfWidth}>
              <Input
                id={FIELD_ID.operatorId}
                label="Operador"
                value={currentUser?.name ?? ""}
                readOnly
                aria-invalid={fieldErrors.operatorId ? true : undefined}
                aria-describedby={fieldErrors.operatorId ? `${FIELD_ID.operatorId}-error` : undefined}
              />
              {fieldErrors.operatorId && (
                <small className="form-error" id={`${FIELD_ID.operatorId}-error`}>{fieldErrors.operatorId}</small>
              )}
            </div>
          ))}

          <Field
            id={FIELD_ID.fueledAt}
            label="Data e hora"
            required
            type="datetime-local"
            value={fueledAt}
            onChange={setFueledAt}
            error={fieldErrors.fueledAt}
          />

          <div>
            <Select
              id={FIELD_ID.fuelType}
              label="Combustível *"
              value={fuelType}
              aria-required
              aria-invalid={fieldErrors.fuelType ? true : undefined}
              aria-describedby={fieldErrors.fuelType ? `${FIELD_ID.fuelType}-error` : undefined}
              onChange={(event) => setFuelType(event.target.value)}
            >
              {FUEL_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            {fieldErrors.fuelType ? (
              <small className="form-error" id={`${FIELD_ID.fuelType}-error`}>
                {fieldErrors.fuelType}
              </small>
            ) : null}
          </div>

          <Field
            id={FIELD_ID.liters}
            label="Litros"
            required
            value={liters}
            onChange={setLiters}
            error={fieldErrors.liters}
            maxLength={12}
            inputMode="decimal"
            helper="Ex.: 58,50"
          />
          <Field
            id={FIELD_ID.totalValue}
            label="Valor total"
            required
            value={totalValue}
            onChange={setTotalValue}
            error={fieldErrors.totalValue}
            maxLength={14}
            inputMode="decimal"
            helper={`Em reais (R$). Valor unitário: ${unitValue}`}
          />

          <div>
            <Field
              id={FIELD_ID.odometer}
              label="Odômetro"
              required
              value={odometer}
              onChange={setOdometer}
              error={fieldErrors.odometer}
              maxLength={9}
              inputMode="numeric"
              helper="Leitura em km, número inteiro."
            />
          </div>

          <div style={{ gridColumn: "span 3", alignSelf: "center" }}>
            <Checkbox
              label="Desconsiderar último KM"
              checked={ignorePreviousOdometer}
              onChange={(event) => setIgnorePreviousOdometer(event.target.checked)}
              disabled={saving}
              aria-describedby={`${FIELD_ID.odometer}-ignore-help`}
            />
            <small id={`${FIELD_ID.odometer}-ignore-help`} style={mutedNoteStyle}>
              Aceita uma leitura menor que a anterior (1º abastecimento ou correção); o consumo (km/L) fica em “—”.
            </small>
          </div>

          {/* Seção: Posto e fornecedor. */}
          <h3 style={sectionTitleStyle}>Posto e fornecedor</h3>

          <div>
            <Select
              id={FIELD_ID.stationType}
              label="Posto *"
              value={stationType}
              aria-required
              onChange={(event) => handleStationTypeChange(event.target.value as StationType)}
            >
              {STATION_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>

          {isExternal ? (
            <div>
              <Select
                id={FIELD_ID.supplierId}
                label="Fornecedor *"
                value={supplierId}
                aria-required
                aria-invalid={fieldErrors.supplierId ? true : undefined}
                aria-describedby={fieldErrors.supplierId ? `${FIELD_ID.supplierId}-error` : undefined}
                onChange={(event) => setSupplierId(event.target.value)}
              >
                <option value="">Selecione…</option>
                {supplierOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </Select>
              {fieldErrors.supplierId ? (
                <small className="form-error" id={`${FIELD_ID.supplierId}-error`}>
                  {fieldErrors.supplierId}
                </small>
              ) : (
                <small style={mutedNoteStyle}>Ao salvar, a conta a pagar do fornecedor é criada e acompanha o abastecimento.</small>
              )}
            </div>
          ) : canChooseStock ? (
            <div style={halfWidth}>
              {fuelStock === null ? <p role="status" style={mutedNoteStyle}>Consultando o estoque de combustível…</p> : null}
              {fuelStock?.status === "forbidden" ? <p role="status" style={mutedNoteStyle}>Seu perfil não pode consultar o estoque.</p> : null}
              {fuelStock?.status === "error" ? (
                <Alert title="Não foi possível consultar o estoque" tone="danger">
                  <Button type="button" variant="secondary" size="sm" onClick={() => { setFuelStock(null); setStockAttempt((attempt) => attempt + 1); }}>Tentar novamente</Button>
                </Alert>
              ) : null}
              {fuelStock?.status === "ready" && (fuelStock.options.length === 0 ? (
                <p role="status" style={mutedNoteStyle}>Nenhum combustível ativo no estoque.</p>
              ) : (
                <Select id="fuel-field-stock-item" label="Combustível do estoque" value={stockItemId} onChange={(event) => setStockItemId(event.target.value)}>
                  <option value="">Selecione o combustível, se for dar baixa no estoque…</option>
                  {fuelStock.options.map((option) => <option key={option.id} value={option.id}>{option.name} ({option.sku})</option>)}
                </Select>
              ))}
            </div>
          ) : null}

          {isExternal && fromExpenseReport ? (
            <Input label="Forma de pagamento" value="Prestação de contas" readOnly />
          ) : null}
          {isExternal && !fromExpenseReport ? (
            <>
              <Select
                id="fuel-field-payment-mode"
                label="Forma de pagamento *"
                value={paymentMode}
                onChange={(event) => setPaymentMode(event.target.value as FuelPaymentMode)}
              >
                {log?.paymentMode === "not_informed" ? <option value="not_informed">Não informado</option> : null}
                {PAYMENT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </Select>
              {needsDueDate ? (
                <Input
                  id="fuel-field-payment-due"
                  label="Vencimento"
                  type="date"
                  value={paymentDueDate}
                  onChange={(event) => setPaymentDueDate(event.target.value)}
                  helper="Em branco, vence no dia do abastecimento."
                />
              ) : null}
              {onFleetCard ? (
                <FleetCardChoice
                  items={cardChoice}
                  value={fleetCardId}
                  onChange={setFleetCardId}
                  onRetry={() => { setCardOptions(null); setCardAttempt((attempt) => attempt + 1); }}
                  error={fieldErrors.fleetCardId}
                  required={!oldCardPurchase}
                  invoiceDue={invoiceDue}
                />
              ) : null}
              {settling && !canReadFinancialAccounts ? <p style={mutedNoteStyle}>Seu perfil precisa de acesso às contas para registrar a baixa.</p> : null}
              {settling && canReadFinancialAccounts ? (
                <>
                  {accounts === null ? <p style={mutedNoteStyle} role="status">Consultando as contas…</p> : null}
                  {accounts?.source === "fallback" ? <Alert title="Não foi possível consultar as contas" tone="danger">
                    <Button type="button" variant="secondary" size="sm" onClick={() => setAccountAttempt((attempt) => attempt + 1)}>Tentar novamente</Button>
                  </Alert> : null}
                  {accounts && accounts.source !== "fallback" && eligibleAccounts.length === 0 ? <p style={mutedNoteStyle} role="status">Nenhuma conta ativa em reais está disponível.</p> : null}
                  {eligibleAccounts.length ? <>
                    <Select id="fuel-field-payment-account" label="Conta do pagamento" value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                      <option value="">Selecione a conta…</option>
                      {eligibleAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                    </Select>
                    <Select id="fuel-field-payment-method" label="Meio de pagamento" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as BaixaPaymentMethod | "")}>
                      <option value="">Selecione o meio…</option>
                      {Object.entries(SETTLEMENT_OPTIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </Select>
                  </> : null}
                </>
              ) : null}
            </>
          ) : null}

          <Field
            id={FIELD_ID.station}
            label="Identificação do posto"
            value={station}
            onChange={setStation}
            error={fieldErrors.station}
            maxLength={120}
            autoComplete="off"
            helper="Opcional: nome/rede do posto."
          />

          <label className="ui-field" style={fullWidth}>
            <span>Observações</span>
            <textarea
              id={FIELD_ID.notes}
              className="ui-input"
              style={{ minHeight: 56, padding: "var(--space-10)", resize: "vertical" }}
              rows={2}
              value={notes}
              maxLength={2000}
              onChange={(event) => setNotes(event.target.value)}
              aria-invalid={fieldErrors.notes ? true : undefined}
              aria-describedby={fieldErrors.notes ? `${FIELD_ID.notes}-error` : undefined}
            />
            {fieldErrors.notes ? (
              <small className="form-error" id={`${FIELD_ID.notes}-error`}>
                {fieldErrors.notes}
              </small>
            ) : null}
          </label>
        </div>

        </fieldset>

        <footer className="frota-janela" style={footerStyle}>
          <Button type="button" variant="ghost" onClick={handleClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Registrar abastecimento"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

/** O cartão e, só para leitura, o vencimento da fatura em que a compra cai. */
function FleetCardChoice({ items, value, onChange, onRetry, error, required, invoiceDue }: {
  /** `undefined` enquanto consulta; `null` quando a consulta falhou. */
  readonly items: readonly FleetCardOption[] | null | undefined;
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly onRetry: () => void;
  readonly error?: string;
  readonly required: boolean;
  readonly invoiceDue: string;
}) {
  if (items === undefined) return <p style={mutedNoteStyle} role="status">Consultando os cartões…</p>;
  if (items === null) {
    return (
      <Alert title="Não foi possível consultar os cartões" tone="danger">
        <Button type="button" variant="secondary" size="sm" onClick={onRetry}>Tentar novamente</Button>
      </Alert>
    );
  }
  if (items.length === 0) return <p style={mutedNoteStyle} role="status">Nenhum cartão da frota ativo. O cadastro fica no Financeiro, em Cartões da frota.</p>;
  const id = FIELD_ID.fleetCardId;
  return (
    <>
      <div>
        <Select
          id={id}
          label={required ? "Cartão da frota *" : "Cartão da frota"}
          value={value}
          aria-required={required || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">Selecione o cartão…</option>
          {items.map((card) => <option key={card.id} value={card.id}>{fleetCardName(card)}</option>)}
        </Select>
        {error ? <small className="form-error" id={`${id}-error`}>{error}</small> : null}
      </div>
      {value ? <Input id="fuel-field-invoice-due" label="Vencimento da fatura" value={invoiceDue ? formatInvoiceDay(invoiceDue) : "—"} readOnly helper="Calculado pelo fechamento do cartão." /> : null}
    </>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  error,
  required,
  type,
  maxLength,
  inputMode,
  autoComplete,
  helper,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly type?: string;
  readonly maxLength?: number;
  readonly inputMode?: "numeric" | "decimal" | "tel";
  readonly autoComplete?: string;
  readonly helper?: string;
}) {
  return (
    <div>
      <Input
        id={id}
        label={required ? `${label} *` : label}
        type={type}
        value={value}
        maxLength={maxLength}
        inputMode={inputMode}
        autoComplete={autoComplete}
        helper={helper}
        required={required}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

function focusField(field: FuelLogField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
