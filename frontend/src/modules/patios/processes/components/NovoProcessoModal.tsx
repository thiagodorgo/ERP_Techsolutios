import { StatePanel } from "../../../../components/patterns";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Alert, Badge, Button, Checkbox, Input, Modal, Select, Skeleton, StepList, Tabs } from "../../../../components/ui";
import { AddressFields, type AddressValue } from "../../../../components/patterns/AddressFields";
import { ApiError, type ApiErrorProcess } from "../../../../services/api/client";
import { formatMoney } from "../../charges/charges.adapter";
import { getEntryChargeSuggestion, getEntryOptions, type EntryOptions } from "../entry-options.service";
import {
  chargeItemFromPreview,
  describeProcessCreateFailure,
  entryDateInputValue,
  entryDateIsAnotherDay,
  entryDateToIso,
  firstStepWithError,
  formatDateTime,
  getStatusLabel,
  processCreateFieldStep,
  removalTimesWarning,
  selectEntryChargeItems,
  validateProcessCreate,
} from "../processes.adapter";
import {
  EMPTY_PROCESS_DRAFT,
  clearProcessDraft,
  legacyProcessDraftKey,
  processDraftKey,
  readProcessDraft,
  writeProcessDraft,
  type ProcessDraft,
} from "../processes.draft";
import { partyName, RemovalPartyFields, useRemovalPartyOptions, withYard } from "../removal-parties";
import { createProcess, listEntryChargePreview, listProcessBranchOptions, newImpoundActionId } from "../processes.service";
import type {
  EntryChargePreviewState,
  ProcessBranchOptions,
  ProcessCreateField,
  ProcessCreatePayload,
  ProcessCreateWarning,
  ProcessDetail,
  ProcessesApiContext,
} from "../processes.types";

// B-GRV-PROCESSO-ENTRADA-REENVIO — o que a tela diz quando o envio não abriu um processo novo. A decisão é pela razão do
// servidor, nunca pelo status: o mesmo envio já abriu com outros dados, a placa já tem processo aberto no pátio, ou não deu
// para confirmar (queda de rede ou falha do servidor: a mesma chave é reenviada e nada se duplica).
export type OpenNotice =
  | { readonly kind: "conflict"; readonly processes: readonly ApiErrorProcess[] }
  | { readonly kind: "same-plate"; readonly processes: readonly ApiErrorProcess[] }
  | { readonly kind: "voided" }
  | { readonly kind: "uncertain" };

// Entrada manual (R3, impound:create). B-LEG-M12-12b (Tela 4 do lote Cadastros, aprovada pelo dono em 03/12): três
// passos — Veículo e proprietário · Origem e remoção · Conferir e salvar —, rascunho guardado no navegador, pátio
// obrigatório (pré-escolhido quando o acesso tem um só), setor e UOP do recorte com os padrões do servidor, lacre,
// nº do motor e os dados da remoção. A UI só molda e confere antes de enviar; o servidor exige o mínimo (B-LEG-M12-12)
// e, se recusar, a tela volta ao passo do campo apontado. B-LEG-M12-12C: "Entrada (data e hora)" no passo 2 (padrão:
// agora; nunca futura; de outro dia pede motivo) e, no passo 3, os "Itens de cobrança da entrada" que o servidor
// sugere (a diária só como prévia). Ficam fora: auto socorro (PR #709), CPF/CNPJ do proprietário (PRs #708/#712) e a
// financeira com inclusão rápida (componente do B-LEG-M12-07b).
// B-FECHA-RECEPCAO-TELA F0: pátios, perfis e tipos vêm de uma leitura só, sob a mesma permissão de abrir; quem não vê
// preço (Operador de pátio) confirma o item de remoção sugerido sem ver valor nem diária.

const STEP_NAMES = ["Veículo e proprietário", "Origem e remoção", "Conferir e salvar"] as const;

type LoadState = "loading" | "ready" | "error";

/** Campo do formulário cujo erro tem outro nome; os demais usam o próprio. */
const ERRORS_OF_FIELD: Partial<Record<keyof ProcessDraft, readonly ProcessCreateField[]>> = {
  plate: ["vehiclePlate"],
  brand: ["vehicleBrand"],
  model: ["vehicleModel"],
  color: ["vehicleColor"],
  unidentified: ["vehiclePlate", "unidentifiedReason"],
  step: [],
  actionId: [],
};

const NO_ENTRY_OPTIONS: EntryOptions = { yards: [], profiles: [], vehicleTypes: [] };

export function NovoProcessoModal({
  context,
  userId,
  onClose,
  onCreated,
  onOpenProcess,
}: {
  readonly context: ProcessesApiContext;
  readonly userId?: string;
  readonly onOpenProcess?: (processId: string) => void;
  readonly onClose: () => void;
  readonly onCreated: (created: ProcessDetail | null, warnings: readonly ProcessCreateWarning[]) => void;
}) {
  const permissions = context.permissions ?? [];
  const parties = useRemovalPartyOptions(context, permissions, { credentials: true });
  const canSeeEntryValues = permissions.includes("charging:read");
  const draftKey = processDraftKey(context.tenantId, userId);
  // Sem data no rascunho, ou com a que ninguém tocou, a entrada começa em "agora" (o minuto corrente, neste navegador).
  const [form, setForm] = useState<ProcessDraft>(() => {
    const draft = readProcessDraft(draftKey) ?? EMPTY_PROCESS_DRAFT;
    return { ...draft, actionId: draft.actionId || newImpoundActionId(), enteredAt: (draft.enteredAtTouched && draft.enteredAt) || entryDateInputValue(new Date()) };
  });
  const [{ yards, profiles, vehicleTypes }, setOptions] = useState<EntryOptions>(NO_ENTRY_OPTIONS);
  const [optionsState, setOptionsState] = useState<LoadState>("loading");
  const [optionsNonce, setOptionsNonce] = useState(0);
  const [branchOptions, setBranchOptions] = useState<ProcessBranchOptions>({ sectors: [], uops: [], defaultBranchId: null, defaultUopId: null });
  const [branchState, setBranchState] = useState<LoadState>("loading");
  const [vehicleSection, setVehicleSection] = useState("vehicle");
  const [originSection, setOriginSection] = useState(() =>
    removalTimesWarning(form.removalCalledTime, form.removalArrivalTime) ? "route" : "origin",
  );
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProcessCreateField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [notice, setNotice] = useState<OpenNotice | null>(null);
  const [replayed, setReplayed] = useState<ProcessDetail | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<EntryChargePreviewState>({ status: "idle" });
  const [previewNonce, setPreviewNonce] = useState(0);
  const saved = useRef(false);
  const step = Math.min(Math.max(form.step, 0), 2);
  const actionsRef = useRef<HTMLDivElement>(null);
  // Mostra os erros e leva às abas deles. Corrigir um campo só apaga o erro dele: não tira a pessoa da aba em que está.
  const showFieldErrors = (errors: Partial<Record<ProcessCreateField, string>>) => {
    setFieldErrors(errors);
    setOriginSection(errors.removalCalledTime || errors.removalArrivalTime || errors.removalDistanceKm ? "route" : "origin");
    setVehicleSection("vehicle");
  };
  const clearFieldErrors = (fields: readonly ProcessCreateField[]) => setFieldErrors((current) =>
    fields.some((field) => current[field]) ? Object.fromEntries(Object.entries(current).filter(([field]) => !fields.includes(field as ProcessCreateField))) : current);

  // O aviso cresce abaixo da dobra: a janela rola até ele e os botões ficarem à vista.
  useEffect(() => {
    if (notice) actionsRef.current?.scrollIntoView?.({ block: "end" });
  }, [notice]);

  const set = <K extends keyof ProcessDraft>(field: K, value: ProcessDraft[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
    clearFieldErrors(ERRORS_OF_FIELD[field] ?? [field as ProcessCreateField]);
  };

  useEffect(() => clearProcessDraft(legacyProcessDraftKey(context.tenantId)), [context.tenantId]);

  // Rascunho: cada mudança fica guardada neste navegador até salvar ou cancelar.
  useEffect(() => {
    if (!saved.current) writeProcessDraft(draftKey, form);
  }, [draftKey, form]);

  useEffect(() => {
    let active = true;
    setOptionsState("loading");
    getEntryOptions(context)
      .then((data) => {
        if (!active) return;
        setOptions(data);
        setOptionsState("ready");
        // Rascunho antigo com pátio, perfil ou tipo fora do acesso de hoje: o campo volta vazio, em vez de ir escondido.
        setForm((current) => ({
          ...current,
          yardId: keepOption(current.yardId, data.yards),
          profileId: keepOption(current.profileId, data.profiles),
          vehicleTypeId: keepOption(current.vehicleTypeId, data.vehicleTypes),
        }));
      })
      .catch(() => {
        if (active) setOptionsState("error");
      });
    return () => {
      active = false;
    };
  }, [context, optionsNonce]);

  // Rascunho com prestador, guincheiro ou credencial que não valem mais: o campo volta vazio, em vez de ir escondido.
  const { status: partiesStatus, suppliers, towDrivers, credentials } = parties;
  useEffect(() => {
    if (partiesStatus !== "ready") return;
    const keep = (id: string, items: ReadonlyArray<{ readonly id: string; readonly active: boolean }>) => (items.some((item) => item.id === id && item.active) ? id : "");
    setForm((current) => withYard({
      ...current,
      supplierId: keep(current.supplierId, suppliers),
      towDriverId: keep(current.towDriverId, towDrivers),
      authorityCredentialId: keep(current.authorityCredentialId, credentials),
    }, current.yardId, towDrivers));
  }, [partiesStatus, suppliers, towDrivers, credentials, form.yardId]);
  const [partyNotice, setPartyNotice] = useState<string | null>(null);

  function changeYard(next: string) {
    const kept = withYard(form, next, towDrivers);
    const driverGone = form.towDriverId !== "" && kept.towDriverId === "";
    setPartyNotice(driverGone ? "O guincheiro não atende neste pátio e saiu. Escolha de novo." : null);
    setForm((current) => ({ ...withYard(current, next, towDrivers), yardId: next }));
    clearFieldErrors(["yardId"]);
  }

  // Acesso com um pátio só: ele já vem escolhido (o servidor também o herdaria).
  useEffect(() => {
    if (optionsState === "ready" && yards.length === 1 && !form.yardId) set("yardId", yards[0].id);
  }, [optionsState, yards, form.yardId]);

  // Setores do recorte e UOPs do pátio escolhido. Trocar o pátio limpa a UOP que não é dele; vazio recebe o padrão
  // que o servidor herdaria.
  const yardId = form.yardId;
  useEffect(() => {
    let active = true;
    setBranchState("loading");
    listProcessBranchOptions(context, yardId || undefined)
      .then((options) => {
        if (!active) return;
        setBranchOptions(options);
        setBranchState("ready");
        setForm((current) => {
          const branchValid = current.branchId && options.sectors.some((sector) => sector.id === current.branchId);
          const uopValid = current.uopId && options.uops.some((uop) => uop.id === current.uopId);
          return {
            ...current,
            branchId: branchValid ? current.branchId : options.defaultBranchId ?? "",
            uopId: uopValid ? current.uopId : options.defaultUopId ?? "",
          };
        });
      })
      .catch(() => {
        if (active) setBranchState("error");
      });
    return () => {
      active = false;
    };
  }, [context, yardId]);

  // Prévia dos itens de cobrança: refeita quando perfil, pátio, setor, tipo ou data mudam (e no "Tentar de novo").
  // Resposta velha não sobrescreve a nova; 403 esconde a seção (o servidor segue sendo a autoridade).
  const enteredIso = entryDateToIso(form.enteredAt);
  const { profileId, branchId, vehicleTypeId } = form;
  useEffect(() => {
    if (!profileId || !yardId) {
      setPreview({ status: "idle" });
      return;
    }
    let active = true;
    setPreview({ status: "loading" });
    const loadEntryCharges = canSeeEntryValues ? listEntryChargePreview : getEntryChargeSuggestion;
    loadEntryCharges(context, { profileId, yardId, branchId: branchId || undefined, vehicleTypeId: vehicleTypeId || undefined, enteredAt: enteredIso })
      .then((data) => {
        if (!active) return;
        setPreview({ status: "ready", preview: data });
        setForm((current) => ({ ...current, chargeItems: selectEntryChargeItems(data, current.chargeItems, current.chargeItemsTouched) }));
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ApiError && error.status === 403) {
          setPreview({ status: "forbidden" });
          setForm((current) => ({ ...current, chargeItems: [] }));
        } else {
          setPreview({ status: "error" });
        }
      });
    return () => {
      active = false;
    };
  }, [context, canSeeEntryValues, profileId, yardId, branchId, vehicleTypeId, enteredIso, previewNonce]);

  const anotherDay = entryDateIsAnotherDay(form.enteredAt);
  // Só vai o que a lista confirmou e que atende no pátio da entrada.
  const chosen = parties.status === "ready" ? withYard(form, form.yardId, towDrivers) : { supplierId: "", towDriverId: "", authorityCredentialId: "" };
  const payload = useMemo<ProcessCreatePayload>(
    () => ({
      actionId: form.actionId,
      profileId: form.profileId,
      originAuthority: form.originAuthority.trim(),
      yardId: form.yardId || undefined,
      branchId: form.branchId || undefined,
      uopId: form.uopId || undefined,
      supplierId: parties.canSuppliers ? chosen.supplierId || undefined : undefined,
      towDriverId: parties.canTowDrivers ? chosen.towDriverId || undefined : undefined,
      authorityCredentialId: parties.canCredentials ? chosen.authorityCredentialId || undefined : undefined,
      vehicleUnidentified: form.unidentified || undefined,
      unidentifiedReason: form.unidentified ? form.unidentifiedReason.trim() || undefined : undefined,
      vehiclePlate: form.plate.trim() || undefined,
      vehicleChassis: !form.unidentified ? form.chassis.trim() || undefined : undefined,
      vehicleRenavam: !form.unidentified ? form.renavam.trim() || undefined : undefined,
      vehicleBrand: form.brand.trim() || undefined,
      vehicleModel: form.model.trim() || undefined,
      vehicleColor: form.color.trim() || undefined,
      vehicleYear: form.year ? Number(form.year) : undefined,
      vehicleTypeId: form.vehicleTypeId || undefined,
      sealNumber: form.sealNumber.trim() || undefined,
      engineNumber: form.engineNumber.trim() || undefined,
      removalDocumentNumber: form.removalDocumentNumber.trim() || undefined,
      driverName: form.driverName.trim() || undefined,
      removalCalledTime: form.removalCalledTime.trim() || undefined,
      removalArrivalTime: form.removalArrivalTime.trim() || undefined,
      removalDistanceKm: form.removalDistanceKm.trim() || undefined,
      removalOriginCity: form.removalOriginCity.trim() || undefined,
      removalDestinationCity: form.removalDestinationCity.trim() || undefined,
      ownerName: form.ownerName.trim() || undefined,
      ownerAddress: form.ownerAddress,
      legalBasis: form.legalBasis.trim() || undefined,
      authorityCaseNumber: form.caseNumber.trim() || undefined,
      enteredAt: entryDateToIso(form.enteredAt),
      entryDateReason: anotherDay ? form.entryDateReason.trim() || undefined : undefined,
      chargeItems: preview.status === "ready" ? form.chargeItems : undefined,
    }),
    [form, chosen.supplierId, chosen.towDriverId, chosen.authorityCredentialId, anotherDay, preview.status, parties.canSuppliers, parties.canTowDrivers, parties.canCredentials],
  );

  function toggleChargeItem(tariffId: string, checked: boolean) {
    if (preview.status !== "ready") return;
    const { preview: data } = preview;
    setForm((current) => {
      // Marcar devolve o item com o valor da prévia; desmarcar o tira. A ordem segue a da prévia.
      const kept = current.chargeItems.filter((item) => item.tariffId !== tariffId);
      const added = checked ? data.items.filter((item) => item.tariffId === tariffId).map((item) => chargeItemFromPreview(item, data.currency)) : [];
      const chargeItems = selectEntryChargeItems(data, [...kept, ...added], true);
      // Tudo marcado de novo é o mesmo que não ter mexido: a prévia seguinte volta a marcar o que for sugerido.
      return { ...current, chargeItems, chargeItemsTouched: chargeItems.length !== data.items.length };
    });
  }

  function goTo(next: number) {
    setServerError(null);
    setNotice(null);
    if (next > step) {
      const errors = validateProcessCreate(payload).filter((error) => processCreateFieldStep(error.field) < next);
      const firstStep = firstStepWithError(errors);
      if (firstStep !== null) {
        showFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])));
        set("step", firstStep);
        return;
      }
    }
    setFieldErrors({});
    set("step", next);
  }

  function cancel() {
    clearProcessDraft(draftKey);
    onClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step < 2) {
      goTo(step + 1);
      return;
    }
    await send(payload);
  }

  // Outra chave: a pessoa disse que é outro veículo. O rascunho recebe a chave nova antes do envio.
  async function sendAsNew() {
    const actionId = newImpoundActionId();
    writeProcessDraft(draftKey, { ...form, actionId });
    set("actionId", actionId);
    await send({ ...payload, actionId });
  }

  async function send(payload: ProcessCreatePayload) {
    setServerError(null);
    setNotice(null);
    const errors = validateProcessCreate(payload);
    const firstStep = firstStepWithError(errors);
    if (firstStep !== null) {
      showFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])));
      set("step", firstStep);
      return;
    }
    setFieldErrors({});
    // O envio pode ter chegado: a hora enviada fica no rascunho para a nova tentativa ser a mesma.
    set("enteredAtTouched", true);
    setSaving(true);
    try {
      const result = await createProcess(context, payload);
      saved.current = true;
      clearProcessDraft(draftKey);
      if (result.replayed && result.process) setReplayed(result.process);
      else onCreated(result.process, result.warnings);
    } catch (error) {
      if (error instanceof ApiError && error.reason === "client_action_conflict") {
        setNotice({ kind: "conflict", processes: error.processes ?? [] });
      } else if (error instanceof ApiError && error.reason === "open_process_voided") {
        setNotice({ kind: "voided" });
      } else if (error instanceof ApiError && error.reason === "open_process_same_plate") {
        setNotice({ kind: "same-plate", processes: error.processes ?? [] });
      } else if (error instanceof ApiError && error.status !== 401 && error.status < 500) {
        // O servidor recusou: a criação é atômica, nada foi gravado. Com campo, volta ao passo dele com o campo
        // marcado; preço ou tarifa mudados pedem uma prévia nova.
        const failure = describeProcessCreateFailure({ status: error.status, reason: error.reason, field: error.field });
        if (failure.field) showFieldErrors({ [failure.field]: failure.message });
        setServerError(failure.message);
        if (failure.step !== null) set("step", failure.step);
        // Item recusado sem o lançamento livre de itens: a sugestão mudou depois de lida. Lê de novo para conferir.
        const suggestionChanged = error.reason === "charge_items_forbidden";
        if (suggestionChanged) setServerError("O item sugerido mudou. Confira os itens de cobrança e salve de novo. Nada foi gravado.");
        if (failure.refreshPreview || suggestionChanged) setPreviewNonce((value) => value + 1);
      } else if (error instanceof ApiError && error.status === 401) {
        setServerError(error.message);
      } else {
        setNotice({ kind: "uncertain" });
      }
    } finally {
      setSaving(false);
    }
  }

  if (replayed) {
    return (
      <ProcessFormModal title="Novo processo" onClose={() => onCreated(replayed, [])}>
        <Alert title="Este processo já estava aberto; nada foi duplicado." tone="info">
          O envio anterior tinha chegado ao servidor. O processo está pronto para seguir.
        </Alert>
        <footer className="novo-processo-footer">
          <Button type="button" onClick={() => onCreated(replayed, [])}>Abrir o processo</Button>
        </footer>
      </ProcessFormModal>
    );
  }

  // Carregando as opções: o formulário já aparece (o passo 1 não depende dos pátios) e o campo Pátio espera a lista.
  if (optionsState === "error") {
    return (
      <ProcessFormModal title="Novo processo" onClose={onClose}>
        <StatePanel tone="error" title="Não foi possível carregar os pátios e os perfis" detail="O que você já digitou está guardado neste navegador e volta quando a leitura der certo." />
        <footer className="novo-processo-footer">
          <Button type="button" variant="ghost" onClick={onClose}>Fechar</Button>
          <Button type="button" onClick={() => setOptionsNonce((value) => value + 1)}>Tentar de novo</Button>
        </footer>
      </ProcessFormModal>
    );
  }
  if (optionsState === "ready" && yards.length === 0) {
    return (
      <ProcessFormModal title="Novo processo" onClose={onClose}>
        <StatePanel tone="empty" title="Nenhum pátio liberado para o seu acesso" detail="Peça ao administrador." />
        <footer className="novo-processo-footer">
          <Button type="button" variant="ghost" onClick={onClose}>Fechar</Button>
        </footer>
      </ProcessFormModal>
    );
  }

  const fieldError = (field: ProcessCreateField) => (fieldErrors[field] ? <small className="form-error">{fieldErrors[field]}</small> : null);
  const invalid = (field: ProcessCreateField) => (fieldErrors[field] ? true : undefined);
  const yardName = yards.find((yard) => yard.id === form.yardId)?.name ?? "";
  const sectorName = branchOptions.sectors.find((sector) => sector.id === form.branchId)?.name ?? "";
  const uopName = branchOptions.uops.find((uop) => uop.id === form.uopId)?.name ?? "";
  const profile = profiles.find((item) => item.id === form.profileId);
  const timesWarning = removalTimesWarning(form.removalCalledTime, form.removalArrivalTime);

  const showRoute = originSection === "route";
  const vehicleStep = (
    <div className="process-form-sections">
      <Tabs tabs={[{ id: "vehicle", label: "Veículo e proprietário" }, { id: "address", label: "Endereço do proprietário" }]} active={vehicleSection} onChange={setVehicleSection} />
      <div hidden={vehicleSection !== "vehicle"}>
    <div className="work-order-form-grid process-form-grid">
      <h3 className="novo-processo-section-title">Veículo</h3>
      <div className="novo-processo-full-width">
        <Checkbox label="Bem não identificado (sem placa legível no veículo)" checked={form.unidentified} onChange={(event) => set("unidentified", event.target.checked)} />
      </div>
      {form.unidentified ? (
        <div className="novo-processo-full-width">
          <Input
            label="Justificativa de não identificação *"
            value={form.unidentifiedReason}
            maxLength={400}
            onChange={(event) => set("unidentifiedReason", event.target.value)}
            aria-invalid={invalid("unidentifiedReason")}
            helper="Motivo pelo qual o bem não pôde ser identificado (art. 9º)."
          />
          {fieldError("unidentifiedReason")}
        </div>
      ) : null}
      {form.unidentified ? (
        <div>
          <Input
            label="Placa do registro *"
            value={form.plate}
            maxLength={10}
            autoComplete="off"
            onChange={(event) => set("plate", event.target.value.toUpperCase())}
            aria-invalid={invalid("vehiclePlate")}
            helper="A autoridade a obtém pelo chassi."
          />
          {fieldError("vehiclePlate")}
        </div>
      ) : (
        <>
          <div>
            <Input
              label="Placa *"
              value={form.plate}
              maxLength={10}
              autoComplete="off"
              onChange={(event) => set("plate", event.target.value.toUpperCase())}
              aria-invalid={invalid("vehiclePlate")}
              helper="Sem placa legível no veículo: marque “Bem não identificado”, justifique e informe a placa do registro."
            />
            {fieldError("vehiclePlate")}
          </div>
          <Input label="Chassi" value={form.chassis} maxLength={40} autoComplete="off" onChange={(event) => set("chassis", event.target.value.toUpperCase())} />
          <Input label="RENAVAM" value={form.renavam} maxLength={40} inputMode="numeric" autoComplete="off" onChange={(event) => set("renavam", event.target.value)} />
        </>
      )}
      <Field error={fieldError("vehicleTypeId")}>
        <Select label="Tipo de veículo *" value={form.vehicleTypeId} onChange={(event) => set("vehicleTypeId", event.target.value)} aria-invalid={invalid("vehicleTypeId")}>
          <option value="">Escolha o tipo</option>
          {vehicleTypes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
        {optionsState === "ready" && vehicleTypes.length === 0 ? (
          <small>Nenhum tipo de veículo cadastrado. Peça ao administrador para cadastrar em Tipos de veículo.</small>
        ) : null}
      </Field>
      <Field error={fieldError("vehicleBrand")}>
        <Input label="Fabricante *" value={form.brand} maxLength={80} onChange={(event) => set("brand", event.target.value)} aria-invalid={invalid("vehicleBrand")} />
      </Field>
      <Field error={fieldError("vehicleModel")}>
        <Input label="Modelo *" value={form.model} maxLength={80} placeholder="Ex.: Strada" onChange={(event) => set("model", event.target.value)} aria-invalid={invalid("vehicleModel")} />
      </Field>
      <Field error={fieldError("vehicleColor")}>
        <Input label="Cor *" className="ui-input process-short-input" value={form.color} maxLength={40} onChange={(event) => set("color", event.target.value)} aria-invalid={invalid("vehicleColor")} />
      </Field>
      <Input label="Ano" className="ui-input process-short-input" value={form.year} type="number" min={1900} max={2200} onChange={(event) => set("year", event.target.value)} />
      <Input label="Lacre" className="ui-input process-short-input" value={form.sealNumber} maxLength={80} placeholder="Nº do lacre" autoComplete="off" onChange={(event) => set("sealNumber", event.target.value)} />
      <Input label="Nº do motor" value={form.engineNumber} maxLength={120} placeholder="Como está no documento" autoComplete="off" onChange={(event) => set("engineNumber", event.target.value.toUpperCase())} />

      <h3 className="novo-processo-section-title">Proprietário</h3>
      <div className="novo-processo-full-width">
        <Field error={fieldError("ownerName")}>
          <Input label="Nome do proprietário *" value={form.ownerName} maxLength={160} onChange={(event) => set("ownerName", event.target.value)} aria-invalid={invalid("ownerName")} />
        </Field>
      </div>
    </div>
      </div>
      <div hidden={vehicleSection !== "address"}>
      <AddressFields value={form.ownerAddress} onChange={(value: AddressValue) => set("ownerAddress", value)} context={context} />
      </div>
    </div>
  );

  const originStep = (
    <div className="process-form-sections">
      <Tabs tabs={[{ id: "origin", label: "Solicitação e entrada" }, { id: "route", label: "Trajeto e horários" }]} active={showRoute ? "route" : "origin"} onChange={setOriginSection} />
      <div hidden={showRoute}>
    <div className="work-order-form-grid process-form-grid">
      <h3 className="novo-processo-section-title">Quem pediu a remoção</h3>
      <Field
        error={fieldError("profileId")}
        tag={optionsState === "ready" && profiles.length === 0 ? <small className="novo-processo-warning" role="status">Nenhum perfil normativo ativo. Peça ao gestor para cadastrar.</small> : null}
      >
        <Select label="Perfil normativo *" value={form.profileId} onChange={(event) => set("profileId", event.target.value)} aria-invalid={invalid("profileId")}>
          <option value="">Selecione o perfil…</option>
          {profiles.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </Select>
      </Field>
      <Field error={fieldError("originAuthority")}>
        <Input
          label="Autoridade solicitante *"
          value={form.originAuthority}
          maxLength={200}
          onChange={(event) => set("originAuthority", event.target.value)}
          aria-invalid={invalid("originAuthority")}
        />
      </Field>
      <Field error={fieldError("removalDocumentNumber")}>
        <Input label="Documento de remoção *" value={form.removalDocumentNumber} maxLength={80} autoComplete="off" onChange={(event) => set("removalDocumentNumber", event.target.value)} aria-invalid={invalid("removalDocumentNumber")} />
      </Field>
      <Input label="Nº do procedimento/auto" value={form.caseNumber} maxLength={60} placeholder="Opcional" autoComplete="off" onChange={(event) => set("caseNumber", event.target.value)} />
      <Input label="Fundamento legal" value={form.legalBasis} maxLength={200} autoComplete="off" onChange={(event) => set("legalBasis", event.target.value)} placeholder="Ex.: CTB art. 271" />

      <h3 className="novo-processo-section-title">Onde o veículo fica</h3>
      <Field
        error={fieldError("yardId")}
        tag={yards.length === 1 && form.yardId === yards[0].id ? <Badge tone="info">Do seu acesso</Badge> : null}
      >
        <Select label="Pátio *" value={form.yardId} onChange={(event) => changeYard(event.target.value)} disabled={optionsState !== "ready"} aria-invalid={invalid("yardId")}>
          <option value="">{optionsState === "loading" ? "Carregando pátios…" : "Selecione o pátio…"}</option>
          {yards.map((yard) => (
            <option key={yard.id} value={yard.id}>{yard.name}</option>
          ))}
        </Select>
      </Field>
      <Field
        error={fieldError("branchId")}
        tag={form.branchId && form.branchId === branchOptions.defaultBranchId ? <Badge tone="info">Do seu acesso</Badge> : null}
      >
        <Select
          label="Setor"
          value={form.branchId}
          onChange={(event) => set("branchId", event.target.value)}
          disabled={branchState !== "ready"}
          aria-invalid={invalid("branchId")}
        >
          <option value="">{branchState === "loading" ? "Carregando setores…" : "Sem setor"}</option>
          {branchOptions.sectors.map((sector) => (
            <option key={sector.id} value={sector.id}>{sector.name}</option>
          ))}
        </Select>
      </Field>
      <Field
        error={fieldError("uopId")}
        tag={branchState === "ready" && form.yardId && branchOptions.uops.length === 1 && form.uopId === branchOptions.uops[0].id ? <Badge tone="info">Única do pátio</Badge> : null}
      >
        <Select
          label="UOP"
          value={form.uopId}
          onChange={(event) => set("uopId", event.target.value)}
          disabled={branchState !== "ready" || !form.yardId}
          aria-invalid={invalid("uopId")}
        >
          <option value="">{!form.yardId ? "Escolha o pátio primeiro" : branchOptions.uops.length === 0 ? "Nenhuma UOP neste pátio" : "Sem UOP"}</option>
          {branchOptions.uops.map((uop) => (
            <option key={uop.id} value={uop.id}>{uop.name}</option>
          ))}
        </Select>
      </Field>
      {branchState === "ready" && form.yardId && branchOptions.uops.length === 0 ? (
        <p className="novo-processo-note novo-processo-full-width">Nenhuma unidade operacional ativa atende este pátio. Cadastre a UOP em Órgãos e unidades e ligue-a ao pátio. O processo pode seguir sem UOP.</p>
      ) : null}
      {branchState === "error" ? (
        <p className="novo-processo-note novo-processo-full-width">Setores e UOPs não carregaram. O processo pode seguir com o que o seu acesso permite.</p>
      ) : null}

      <h3 className="novo-processo-section-title">Remoção</h3>
      <Field error={fieldError("enteredAt")}>
        <Input
          label="Entrada (data e hora)"
          type="datetime-local"
          value={form.enteredAt}
          max={entryDateInputValue(new Date())}
          onChange={(event) => { set("enteredAt", event.target.value); set("enteredAtTouched", true); }}
          aria-invalid={invalid("enteredAt")}
          helper="Padrão: agora. Não aceita data futura."
        />
      </Field>
      {anotherDay ? (
        <Field error={fieldError("entryDateReason")}>
          <Input
            label="Motivo do lançamento de outro dia *"
            value={form.entryDateReason}
            maxLength={500}
            onChange={(event) => set("entryDateReason", event.target.value)}
            aria-invalid={invalid("entryDateReason")}
            helper="Data de outro dia exige a autorização diária de lançamento fora do prazo."
          />
        </Field>
      ) : null}
      <RemovalPartyFields
        value={{ supplierId: form.supplierId, towDriverId: form.towDriverId, authorityCredentialId: form.authorityCredentialId }}
        options={parties}
        errors={fieldErrors}
        yardId={form.yardId}
        onChange={(next) => { setPartyNotice(null); setForm((current) => ({ ...current, ...next })); clearFieldErrors(["supplierId", "towDriverId", "authorityCredentialId"]); }}
      />
      {partyNotice ? <div role="status" className="novo-processo-full-width">{partyNotice}</div> : null}
    </div>
      </div>
      <div hidden={!showRoute}>
        <div className="work-order-form-grid process-form-grid">
          <Input label="Motorista" value={form.driverName} maxLength={160} onChange={(event) => set("driverName", event.target.value)} />
      <Field error={fieldError("removalCalledTime")}>
        <Input label="Hora do chamado" type="time" value={form.removalCalledTime} onChange={(event) => set("removalCalledTime", event.target.value)} aria-invalid={invalid("removalCalledTime")} />
      </Field>
      <Field error={fieldError("removalArrivalTime") ?? (timesWarning ? <small className="novo-processo-warning" role="status">{timesWarning}</small> : null)}>
        <Input label="Chegada ao local" type="time" value={form.removalArrivalTime} onChange={(event) => set("removalArrivalTime", event.target.value)} aria-invalid={invalid("removalArrivalTime")} />
      </Field>
      <Field error={fieldError("removalDistanceKm")}>
        <Input label="Km percorrido (só ida)" value={form.removalDistanceKm} inputMode="decimal" maxLength={13} placeholder="0" onChange={(event) => set("removalDistanceKm", event.target.value)} aria-invalid={invalid("removalDistanceKm")} />
      </Field>
      <Input label="Cidade de origem" value={form.removalOriginCity} maxLength={160} onChange={(event) => set("removalOriginCity", event.target.value)} />
      <Input label="Cidade de destino" value={form.removalDestinationCity} maxLength={160} onChange={(event) => set("removalDestinationCity", event.target.value)} />
        </div>
      </div>
    </div>
  );

  const vehicleSummary = [[form.brand, form.model].filter(Boolean).join(" "), form.color, form.year].filter((part) => part && String(part).trim()).join(" · ");
  const reviewStep = (
    <>
    <dl className="novo-processo-summary">
      <Summary label="Placa" value={form.unidentified ? [form.plate, "Bem não identificado"].filter(Boolean).join(" · ") : form.plate || form.chassis || form.renavam} />
      <Summary label="Veículo" value={vehicleSummary} />
      <Summary label="Lacre · Motor" value={[form.sealNumber, form.engineNumber].filter(Boolean).join(" · ")} />
      <Summary label="Proprietário" value={form.ownerName} />
      <Summary label="Pedido por" value={[profile?.name, form.originAuthority].filter(Boolean).join(" · ")} />
      <Summary label="Documento de remoção" value={form.removalDocumentNumber} />
      <Summary label="Pátio · Setor · UOP" value={[yardName, sectorName, uopName].filter(Boolean).join(" · ")} />
      <Summary label="Prestador · Guincheiro" value={[partyName(suppliers, form.supplierId), partyName(towDrivers, form.towDriverId)].filter(Boolean).join(" · ")} />
      {parties.canCredentials ? <Summary label="Credencial da autoridade" value={partyName(credentials, form.authorityCredentialId) ?? ""} /> : null}
      <Summary label="Remoção" value={[
        form.driverName,
        form.removalCalledTime ? `chamado ${form.removalCalledTime}` : "",
        form.removalArrivalTime ? `chegada ${form.removalArrivalTime}` : "",
        form.removalDistanceKm ? `${form.removalDistanceKm} km` : "",
        [form.removalOriginCity, form.removalDestinationCity].filter(Boolean).join(" → "),
      ].filter(Boolean).join(" · ")} />
      <Summary label="Entrada" value={formatEntryDate(form.enteredAt)} />
    </dl>
    <EntryChargeItemsSection
      state={preview}
      showValues={canSeeEntryValues}
      selected={form.chargeItems.map((item) => item.tariffId)}
      error={fieldErrors.chargeItems}
      onToggle={toggleChargeItem}
      onRetry={() => setPreviewNonce((value) => value + 1)}
    />
    </>
  );

  const bodies = [vehicleStep, originStep, reviewStep];
  const summaries = [
    [form.plate || form.chassis || form.renavam, vehicleSummary].filter(Boolean).join(" · "),
    [form.removalDocumentNumber, yardName, sectorName, uopName].filter(Boolean).join(" · "),
  ];

  return (
    <ProcessFormModal title="Novo processo" onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate>
        <p className="novo-processo-note">Rascunho guardado neste navegador: se a página cair, o que você digitou volta.</p>
        {serverError ? (
          <Alert title="Não foi possível registrar" tone="danger">
            {serverError}
          </Alert>
        ) : null}
        <StepList
          label="Novo processo"
          compact
          steps={STEP_NAMES.map((name, index) => ({
            key: name,
            state: index < step ? "done" : index === step ? "current" : "future",
            doneLabel: index < step ? "feito" : undefined,
            heading: `Passo ${index + 1} de 3 · ${name}`,
            action: index < step ? (
              <button type="button" className="ui-steps__action" title={summaries[index] || undefined} disabled={saving} onClick={() => goTo(index)}>
                Alterar
              </button>
            ) : undefined,
            children: bodies[index],
          }))}
        />
        <div className="process-form-actions" ref={actionsRef}>
          {/* Junto do botão que a pessoa acabou de usar: no alto da janela, em tela baixa, o aviso ficaria fora da vista. */}
          {notice ? (
            <div role="alert" style={{ marginTop: "var(--space-16)" }}>
              <OpenNoticeAlert
                notice={notice}
                saving={saving}
                onOpenProcess={onOpenProcess}
                onSendAsNew={() => void sendAsNew()}
                onConfirm={() => void send({ ...payload, confirmOpenProcess: true })}
              />
            </div>
          ) : null}
          <NovoProcessoFooter step={step} saving={saving} previewStatus={preview.status} onCancel={cancel} onBack={() => goTo(step - 1)} />
        </div>
      </form>
    </ProcessFormModal>
  );
}

/** O aviso da abertura e os próximos passos. Só cita processo que o servidor disse que a pessoa vê. */
export function OpenNoticeAlert({
  notice,
  saving,
  onOpenProcess,
  onSendAsNew,
  onConfirm,
}: {
  readonly notice: OpenNotice;
  readonly saving: boolean;
  readonly onOpenProcess?: (processId: string) => void;
  readonly onSendAsNew: () => void;
  readonly onConfirm: () => void;
}) {
  if (notice.kind === "uncertain") {
    return (
      <Alert title="Sem confirmação do servidor" tone="warning">
        Não deu para confirmar se o processo foi aberto. Tente de novo aqui: ele não será aberto duas vezes.
      </Alert>
    );
  }
  if (notice.kind === "voided") {
    return (
      <Alert title="O processo aberto por este envio foi anulado." tone="warning">
        <span>Para registrar a entrada, abra outro processo com estes dados.</span>
        <span className="novo-processo-notice-actions">
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={onSendAsNew}>Abrir novo</Button>
        </span>
      </Alert>
    );
  }
  if (notice.kind === "conflict") {
    const [opened] = notice.processes;
    return (
      <Alert title="Este envio já abriu um processo, com outros dados." tone="warning">
        <span className="novo-processo-notice-actions">
          {opened && onOpenProcess ? (
            <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => onOpenProcess(opened.id)}>Abrir o processo</Button>
          ) : null}
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={onSendAsNew}>
            {opened ? "É outro veículo: abrir novo" : "Abrir novo"}
          </Button>
        </span>
      </Alert>
    );
  }
  return (
    <Alert title="Já existe processo aberto desta placa neste pátio" tone="warning">
      {onOpenProcess ? notice.processes.map((process) => (
        <span key={process.id} className="novo-processo-notice-actions">
          <span>{`${getStatusLabel(process.status)}, aberto em ${formatDateTime(process.openedAt)}`}</span>
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => onOpenProcess(process.id)}>Abrir o existente</Button>
        </span>
      )) : null}
      <span className="novo-processo-notice-actions">
        <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={onConfirm}>Abrir outro mesmo assim</Button>
      </span>
    </Alert>
  );
}

/**
 * Rodapé do modal. A prévia dos itens é ajuda, não trava: com ela em erro, "Salvar processo" segue habilitado (o
 * processo pode nascer sem os itens, que se lançam depois na aba de cobrança).
 */
export function NovoProcessoFooter({
  step,
  saving,
  previewStatus,
  onCancel,
  onBack,
}: {
  readonly step: number;
  readonly saving: boolean;
  readonly previewStatus: EntryChargePreviewState["status"];
  readonly onCancel: () => void;
  readonly onBack: () => void;
}) {
  return (
    <footer className="novo-processo-footer">
      {step === 2 && previewStatus === "error" ? (
        <p className="novo-processo-note novo-processo-note--footer">Sem a prévia, o processo pode ser salvo e os itens lançados depois.</p>
      ) : null}
      <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
        Cancelar
      </Button>
      {step > 0 ? (
        <Button type="button" variant="secondary" onClick={onBack} disabled={saving}>
          Voltar
        </Button>
      ) : null}
      <Button type="submit" disabled={saving}>
        {step < 2 ? "Próximo" : saving ? "Salvando…" : "Salvar processo"}
      </Button>
    </footer>
  );
}

/**
 * B-LEG-M12-12C — "Itens de cobrança da entrada" (passo 3): o que o servidor sugere para o perfil, o pátio, o tipo e
 * a data. Remoção marcável (vai na criação com a tarifa e o valor mostrados); a diária é só prévia (o motor a lança
 * dia a dia depois da recepção). Nenhum identificador técnico na tela.
 * B-FECHA-RECEPCAO-TELA F0 — `showValues={false}` (quem não vê preço): só o item, sem cobrança, valor nem diária.
 */
export function EntryChargeItemsSection({
  state,
  showValues = true,
  selected,
  error,
  onToggle,
  onRetry,
}: {
  readonly state: EntryChargePreviewState;
  readonly showValues?: boolean;
  readonly selected: readonly string[];
  readonly error?: string;
  readonly onToggle: (tariffId: string, checked: boolean) => void;
  readonly onRetry: () => void;
}) {
  if (state.status === "forbidden") return null;
  let body: ReactNode;
  if (state.status === "idle") {
    body = <p className="novo-processo-note">Escolha o perfil e o pátio no passo 2 para ver os itens sugeridos.</p>;
  } else if (state.status === "loading") {
    body = <Skeleton lines={2} />;
  } else if (state.status === "error") {
    body = (
      <Alert title="Não foi possível calcular a prévia" tone="warning">
        <span>O processo pode ser salvo sem os itens. </span>
        <Button type="button" variant="secondary" onClick={onRetry}>
          Tentar de novo
        </Button>
      </Alert>
    );
  } else {
    const { preview } = state;
    const warnings = preview.warnings.map((warning) => warning.message);
    const missingItemNote =
      preview.items.length > 0 && !preview.items.some((item) => selected.includes(item.tariffId)) ? (
        <p className="novo-processo-warning" role="status">A entrada precisa deste item. Marque de novo para salvar o processo.</p>
      ) : null;
    if (preview.items.length === 0 && !preview.daily) {
      const emptyDetail = showValues ? "Os itens podem ser lançados depois, na aba de cobrança." : "O processo pode ser salvo sem itens.";
      body = <StatePanel tone="empty" title="Nenhum item sugerido para este perfil e tipo de veículo" detail={warnings.join(" ") || emptyDetail} />;
    } else if (!showValues) {
      body = (
        <>
          {preview.items.map((item) => (
            <Checkbox
              key={item.tariffId}
              label="Remoção, conforme a tabela do pátio"
              checked={selected.includes(item.tariffId)}
              onChange={(event) => onToggle(item.tariffId, event.target.checked)}
            />
          ))}
          {missingItemNote}
        </>
      );
    } else {
      body = (
        <>
          <div className="ui-table-wrap">
            <table className="ui-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Cobrança</th>
                  <th className="novo-processo-money-cell">Qtd.</th>
                  <th className="novo-processo-money-cell">Valor</th>
                </tr>
              </thead>
              <tbody>
                {preview.items.map((item) => (
                  <tr key={item.tariffId}>
                    <td>
                      <Checkbox
                        label={`${item.serviceCatalogName} — sugerido pelo perfil`}
                        checked={selected.includes(item.tariffId)}
                        onChange={(event) => onToggle(item.tariffId, event.target.checked)}
                      />
                    </td>
                    <td>{item.billingModeLabel}</td>
                    <td className="novo-processo-money-cell">{item.quantity.replace(".", ",")}</td>
                    <td className="novo-processo-money-cell">{formatMoney(item.totalAmount, preview.currency)}</td>
                  </tr>
                ))}
                {preview.daily ? (
                  <tr>
                    <td>
                      {preview.daily.serviceCatalogName} — sugerido pelo tipo de veículo <Badge tone="info">prévia</Badge>
                    </td>
                    <td>{preview.daily.billingModeLabel}</td>
                    <td className="novo-processo-money-cell">{preview.daily.quantity.replace(".", ",")}</td>
                    <td className="novo-processo-money-cell">{formatMoney(preview.daily.unitAmount, preview.daily.currency)}</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {missingItemNote}
          <p className="novo-processo-note">A diária é só prévia: ela é lançada dia a dia depois da recepção, com a tarifa da data de entrada.</p>
          {warnings.length > 0 ? <p className="novo-processo-warning" role="status">{warnings.join(" ")}</p> : null}
        </>
      );
    }
  }
  return (
    <section className="novo-processo-charges" aria-label="Itens de cobrança da entrada">
      <h3 className="novo-processo-section-title novo-processo-section-title--charges">Itens de cobrança da entrada</h3>
      {body}
      {error ? <small className="form-error">{error}</small> : null}
    </section>
  );
}

function keepOption(id: string, options: EntryOptions["yards"]): string {
  return options.some((option) => option.id === id) ? id : "";
}

function formatEntryDate(value: string): string {
  const parsed = new Date(value);
  if (!value || Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function Field({ children, error, tag }: { readonly children: ReactNode; readonly error?: ReactNode; readonly tag?: ReactNode }) {
  return (
    <div>
      {children}
      {tag ? <div className="novo-processo-tag-row">{tag}</div> : null}
      {error ?? null}
    </div>
  );
}

function Summary({ label, value }: { readonly label: string; readonly value: string | undefined }) {
  return (
    <>
      <dt className="novo-processo-summary-label">{label}</dt>
      <dd style={{ margin: 0 }}>{value && value.trim() ? value : "—"}</dd>
    </>
  );
}

export default NovoProcessoModal;

/** As janelas de processo usam o Modal da biblioteca e mantêm o foco durante a edição. */
export function ProcessFormModal({ title, onClose, children }: {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    container.current?.querySelector<HTMLButtonElement>('button[aria-label="Fechar"]')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const fields = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type="hidden"]), select, textarea, [tabindex]',
    )).filter((element) => element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length > 0);
    const first = fields[0];
    const last = fields.at(-1);
    if (!first || !last) return;
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  return (
    <div ref={container} onKeyDown={handleKeyDown}>
      <Modal title={title} open onClose={onClose} size="lg">{children}</Modal>
    </div>
  );
}
