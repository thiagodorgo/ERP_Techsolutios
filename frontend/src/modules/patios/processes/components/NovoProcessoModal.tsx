import type { CSSProperties, FormEvent, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Alert, Badge, Button, Checkbox, EmptyState, ErrorState, Input, Modal, Select, StepList } from "../../../../components/ui";
import { AddressFields, type AddressValue } from "../../../../components/patterns/AddressFields";
import { ApiError } from "../../../../services/api/client";
import { listProfilesFromApi } from "../../profiles/profiles.service";
import type { ProfileItem } from "../../profiles/profiles.types";
import { listYardsFromApi } from "../../yards/yards.service";
import type { YardItem } from "../../yards/yards.types";
import { listVehicleTypesFromApi } from "../../../registry/vehicle-types/vehicle-types.service";
import type { VehicleTypeItem } from "../../../registry/vehicle-types/vehicle-types.types";
import {
  firstStepWithError,
  processCreateFieldStep,
  processCreateServerField,
  processCreateServerMessage,
  removalTimesWarning,
  validateProcessCreate,
} from "../processes.adapter";
import {
  EMPTY_PROCESS_DRAFT,
  clearProcessDraft,
  processDraftKey,
  readProcessDraft,
  writeProcessDraft,
  type ProcessDraft,
} from "../processes.draft";
import { createProcess, listProcessBranchOptions } from "../processes.service";
import type {
  ProcessBranchOptions,
  ProcessCreateField,
  ProcessCreatePayload,
  ProcessCreateWarning,
  ProcessDetail,
  ProcessesApiContext,
} from "../processes.types";

// Entrada manual (R3, impound:create). B-LEG-M12-12b (Tela 4 do lote Cadastros, aprovada pelo dono em 03/12): três
// passos — Veículo e proprietário · Origem e remoção · Conferir e salvar —, rascunho guardado no navegador, pátio
// obrigatório (pré-escolhido quando o acesso tem um só), setor e UOP do recorte com os padrões do servidor, lacre,
// nº do motor e os dados da remoção. A UI só molda e confere antes de enviar; o servidor exige o mínimo (B-LEG-M12-12)
// e, se recusar, a tela volta ao passo do campo apontado. Ficam fora deste bloco: data de entrada e itens de cobrança
// (B-LEG-M12-12C), auto socorro (PR #709), CPF/CNPJ do proprietário (PRs #708/#712) e a financeira com inclusão
// rápida (componente do B-LEG-M12-07b).
const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-12)" };
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const sectionTitle: CSSProperties = { gridColumn: "1 / -1", margin: "var(--space-8) 0 0", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--text-secondary)" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };
const noteStyle: CSSProperties = { margin: "0 0 var(--space-12)", fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const summaryGrid: CSSProperties = { display: "grid", gridTemplateColumns: "minmax(0, 160px) minmax(0, 1fr)", gap: "var(--space-8) var(--space-12)", margin: 0 };
const summaryLabel: CSSProperties = { color: "var(--text-secondary)", fontSize: "var(--text-sm)" };
const warningStyle: CSSProperties = { display: "block", margin: "var(--space-4) 0 0", fontSize: "var(--text-sm)", color: "var(--color-status-warning)" };
const tagRow: CSSProperties = { display: "flex", gap: "var(--space-8)", alignItems: "center", marginTop: "var(--space-4)" };

const STEP_NAMES = ["Veículo e proprietário", "Origem e remoção", "Conferir e salvar"] as const;

type LoadState = "loading" | "ready" | "error";

export function NovoProcessoModal({
  context,
  onClose,
  onCreated,
}: {
  readonly context: ProcessesApiContext;
  readonly onClose: () => void;
  readonly onCreated: (created: ProcessDetail | null, warnings: readonly ProcessCreateWarning[]) => void;
}) {
  const draftKey = processDraftKey(context.tenantId);
  const [form, setForm] = useState<ProcessDraft>(() => readProcessDraft(draftKey) ?? EMPTY_PROCESS_DRAFT);
  const [profiles, setProfiles] = useState<ProfileItem[]>([]);
  const [yards, setYards] = useState<YardItem[]>([]);
  const [yardState, setYardState] = useState<LoadState>("loading");
  const [vehicleTypes, setVehicleTypes] = useState<VehicleTypeItem[]>([]);
  const [branchOptions, setBranchOptions] = useState<ProcessBranchOptions>({ sectors: [], uops: [], defaultBranchId: null, defaultUopId: null });
  const [branchState, setBranchState] = useState<LoadState>("loading");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProcessCreateField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saved = useRef(false);
  const step = Math.min(Math.max(form.step, 0), 2);

  const set = <K extends keyof ProcessDraft>(field: K, value: ProcessDraft[K]) => setForm((current) => ({ ...current, [field]: value }));

  // Rascunho: cada mudança fica guardada neste navegador até salvar ou cancelar.
  useEffect(() => {
    if (!saved.current) writeProcessDraft(draftKey, form);
  }, [draftKey, form]);

  useEffect(() => {
    let active = true;
    void listProfilesFromApi(context, { limit: 100 }).then((data) => {
      if (active) setProfiles(data.items);
    });
    void listYardsFromApi(context, { limit: 100 }).then((data) => {
      if (!active) return;
      setYards(data.items);
      setYardState(data.source === "fallback" ? "error" : "ready");
    });
    void listVehicleTypesFromApi(context, { limit: 100, isActive: "active" }).then((data) => {
      if (active) setVehicleTypes(data.items);
    });
    return () => {
      active = false;
    };
  }, [context]);

  // Acesso com um pátio só: ele já vem escolhido (o servidor também o herdaria).
  useEffect(() => {
    if (yardState === "ready" && yards.length === 1 && !form.yardId) set("yardId", yards[0].id);
  }, [yardState, yards, form.yardId]);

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

  const payload = useMemo<ProcessCreatePayload>(
    () => ({
      profileId: form.profileId,
      originAuthority: form.originAuthority.trim(),
      yardId: form.yardId || undefined,
      branchId: form.branchId || undefined,
      uopId: form.uopId || undefined,
      vehicleUnidentified: form.unidentified || undefined,
      unidentifiedReason: form.unidentified ? form.unidentifiedReason.trim() || undefined : undefined,
      vehiclePlate: !form.unidentified ? form.plate.trim() || undefined : undefined,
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
    }),
    [form],
  );

  function goTo(next: number) {
    setServerError(null);
    if (next > step) {
      const errors = validateProcessCreate(payload).filter((error) => processCreateFieldStep(error.field) < next);
      const firstStep = firstStepWithError(errors);
      if (firstStep !== null) {
        setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])));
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
    setServerError(null);
    const errors = validateProcessCreate(payload);
    const firstStep = firstStepWithError(errors);
    if (firstStep !== null) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])));
      set("step", firstStep);
      return;
    }
    setFieldErrors({});
    setSaving(true);
    try {
      const result = await createProcess(context, payload);
      saved.current = true;
      clearProcessDraft(draftKey);
      onCreated(result.process, result.warnings);
    } catch (error) {
      const field = error instanceof ApiError ? processCreateServerField(error.field) : null;
      if (field) {
        // O servidor recusou um campo: volta ao passo dele, com o campo marcado. Nada foi gravado.
        setFieldErrors({ [field]: processCreateServerMessage(field) });
        setServerError(`${processCreateServerMessage(field)} Volte ao passo ${processCreateFieldStep(field) + 1}: o campo com problema fica marcado. Nada foi gravado.`);
        set("step", processCreateFieldStep(field));
      } else if (error instanceof ApiError && error.status === 409) {
        setServerError("Já existe um processo com estes dados nesta organização.");
      } else if (error instanceof ApiError && (error.status === 400 || error.status === 422)) {
        setServerError("Dados do processo inválidos. Revise os campos e tente novamente.");
      } else if (error instanceof ApiError && error.status === 404) {
        setServerError("O pátio, o setor ou a UOP escolhidos não estão no seu acesso. Revise o passo 2.");
      } else {
        setServerError(error instanceof Error ? error.message : "Não foi possível registrar o processo.");
      }
    } finally {
      setSaving(false);
    }
  }

  // Carregando os pátios: o formulário já aparece (o passo 1 não depende deles) e o campo Pátio espera a lista.
  if (yardState === "error") {
    return (
      <Modal title="Novo processo" open onClose={onClose} size="lg">
        <ErrorState title="Não foi possível carregar os pátios" detail="O que você já digitou está guardado neste navegador. Feche e tente de novo em instantes." />
        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose}>Fechar</Button>
        </footer>
      </Modal>
    );
  }
  if (yardState === "ready" && yards.length === 0) {
    return (
      <Modal title="Novo processo" open onClose={onClose} size="lg">
        <EmptyState
          title="Nenhum pátio no seu acesso"
          detail="Para lançar um processo, a administração precisa liberar ao menos um pátio para você."
        />
        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose}>Fechar</Button>
        </footer>
      </Modal>
    );
  }

  const fieldError = (field: ProcessCreateField) => (fieldErrors[field] ? <small className="form-error">{fieldErrors[field]}</small> : null);
  const invalid = (field: ProcessCreateField) => (fieldErrors[field] ? true : undefined);
  const yardName = yards.find((yard) => yard.id === form.yardId)?.name ?? "";
  const sectorName = branchOptions.sectors.find((sector) => sector.id === form.branchId)?.name ?? "";
  const uopName = branchOptions.uops.find((uop) => uop.id === form.uopId)?.name ?? "";
  const profile = profiles.find((item) => item.id === form.profileId);
  const timesWarning = removalTimesWarning(form.removalCalledTime, form.removalArrivalTime);

  const vehicleStep = (
    <div style={gridStyle}>
      <h3 style={sectionTitle}>Veículo</h3>
      <div style={fullWidth}>
        <Checkbox label="Bem não identificado (sem placa, chassi e RENAVAM legíveis)" checked={form.unidentified} onChange={(event) => set("unidentified", event.target.checked)} />
      </div>
      {form.unidentified ? (
        <div style={fullWidth}>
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
      ) : (
        <>
          <div>
            <Input
              label="Placa"
              value={form.plate}
              maxLength={10}
              autoComplete="off"
              onChange={(event) => set("plate", event.target.value.toUpperCase())}
              aria-invalid={invalid("vehiclePlate")}
              helper="Sem placa, chassi e RENAVAM legíveis: marque “Bem não identificado” e justifique."
            />
            {fieldError("vehiclePlate")}
          </div>
          <Input label="Chassi" value={form.chassis} maxLength={40} autoComplete="off" onChange={(event) => set("chassis", event.target.value.toUpperCase())} />
          <Input label="RENAVAM" value={form.renavam} maxLength={40} inputMode="numeric" autoComplete="off" onChange={(event) => set("renavam", event.target.value)} />
        </>
      )}
      <Select label="Tipo de veículo" value={form.vehicleTypeId} onChange={(event) => set("vehicleTypeId", event.target.value)}>
        <option value="">Definir depois</option>
        {vehicleTypes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Select>
      <Field error={fieldError("vehicleBrand")}>
        <Input label="Fabricante *" value={form.brand} maxLength={80} onChange={(event) => set("brand", event.target.value)} aria-invalid={invalid("vehicleBrand")} />
      </Field>
      <Field error={fieldError("vehicleModel")}>
        <Input label="Modelo *" value={form.model} maxLength={80} placeholder="Ex.: Strada" onChange={(event) => set("model", event.target.value)} aria-invalid={invalid("vehicleModel")} />
      </Field>
      <Field error={fieldError("vehicleColor")}>
        <Input label="Cor *" value={form.color} maxLength={40} onChange={(event) => set("color", event.target.value)} aria-invalid={invalid("vehicleColor")} />
      </Field>
      <Input label="Ano" value={form.year} type="number" min={1900} max={2200} onChange={(event) => set("year", event.target.value)} />
      <Input label="Lacre" value={form.sealNumber} maxLength={80} placeholder="Nº do lacre" autoComplete="off" onChange={(event) => set("sealNumber", event.target.value)} />
      <Input label="Nº do motor" value={form.engineNumber} maxLength={120} placeholder="Como está no documento" autoComplete="off" onChange={(event) => set("engineNumber", event.target.value.toUpperCase())} />

      <h3 style={sectionTitle}>Proprietário</h3>
      <div style={fullWidth}>
        <Input label="Nome do proprietário" value={form.ownerName} maxLength={160} onChange={(event) => set("ownerName", event.target.value)} />
      </div>
      <AddressFields value={form.ownerAddress} onChange={(value: AddressValue) => set("ownerAddress", value)} context={context} />
    </div>
  );

  const originStep = (
    <div style={gridStyle}>
      <h3 style={sectionTitle}>Quem pediu a remoção</h3>
      <Field error={fieldError("profileId")}>
        <Select label="Perfil normativo *" value={form.profileId} onChange={(event) => set("profileId", event.target.value)} aria-invalid={invalid("profileId")}>
          <option value="">Selecione o perfil…</option>
          {profiles.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · {item.scopeLabel}
            </option>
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
          helper="Órgão que originou a solicitação de remoção."
        />
      </Field>
      <Field error={fieldError("removalDocumentNumber")}>
        <Input label="Documento de remoção *" value={form.removalDocumentNumber} maxLength={80} autoComplete="off" onChange={(event) => set("removalDocumentNumber", event.target.value)} aria-invalid={invalid("removalDocumentNumber")} />
      </Field>
      <Input label="Nº do procedimento/auto" value={form.caseNumber} maxLength={60} placeholder="Opcional" autoComplete="off" onChange={(event) => set("caseNumber", event.target.value)} />
      <div style={fullWidth}>
        <Input label="Fundamento legal" value={form.legalBasis} maxLength={200} autoComplete="off" onChange={(event) => set("legalBasis", event.target.value)} helper="Ex.: CTB art. 271." />
      </div>

      <h3 style={sectionTitle}>Onde o veículo fica</h3>
      <Field
        error={fieldError("yardId")}
        tag={yards.length === 1 && form.yardId === yards[0].id ? <Badge tone="info">do seu recorte</Badge> : null}
      >
        <Select label="Pátio *" value={form.yardId} onChange={(event) => set("yardId", event.target.value)} disabled={yardState !== "ready"} aria-invalid={invalid("yardId")}>
          <option value="">{yardState === "loading" ? "Carregando pátios…" : "Selecione o pátio…"}</option>
          {yards.map((yard) => (
            <option key={yard.id} value={yard.id}>{yard.name}</option>
          ))}
        </Select>
      </Field>
      <Field
        error={fieldError("branchId")}
        tag={form.branchId && form.branchId === branchOptions.defaultBranchId ? <Badge tone="info">do seu recorte</Badge> : null}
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
        tag={branchOptions.uops.length === 1 && form.uopId === branchOptions.uops[0].id ? <Badge tone="default">única do pátio</Badge> : null}
      >
        <Select
          label="UOP"
          value={form.uopId}
          onChange={(event) => set("uopId", event.target.value)}
          disabled={branchState !== "ready" || !form.yardId}
          aria-invalid={invalid("uopId")}
        >
          <option value="">{!form.yardId ? "Escolha o pátio primeiro" : branchOptions.uops.length === 0 ? "Este pátio não tem UOP" : "Sem UOP"}</option>
          {branchOptions.uops.map((uop) => (
            <option key={uop.id} value={uop.id}>{uop.name}</option>
          ))}
        </Select>
      </Field>
      <p style={{ ...noteStyle, ...fullWidth }}>
        {branchState === "error"
          ? "Não foi possível carregar setores e UOPs. O processo pode seguir sem eles; o servidor herda o que o seu acesso permitir."
          : "Só os setores do seu acesso e só as UOPs do pátio escolhido. Trocar o pátio limpa a UOP."}
      </p>

      <h3 style={sectionTitle}>Remoção</h3>
      <div style={fullWidth}>
        <Input label="Motorista" value={form.driverName} maxLength={160} onChange={(event) => set("driverName", event.target.value)} />
      </div>
      <Field error={fieldError("removalCalledTime")}>
        <Input label="Hora do chamado" type="time" value={form.removalCalledTime} onChange={(event) => set("removalCalledTime", event.target.value)} aria-invalid={invalid("removalCalledTime")} />
      </Field>
      <Field error={fieldError("removalArrivalTime") ?? (timesWarning ? <small style={warningStyle} role="status">{timesWarning}</small> : null)}>
        <Input label="Chegada ao local" type="time" value={form.removalArrivalTime} onChange={(event) => set("removalArrivalTime", event.target.value)} aria-invalid={invalid("removalArrivalTime")} />
      </Field>
      <Field error={fieldError("removalDistanceKm")}>
        <Input label="Km percorrido (só ida)" value={form.removalDistanceKm} inputMode="decimal" maxLength={13} placeholder="0" onChange={(event) => set("removalDistanceKm", event.target.value)} aria-invalid={invalid("removalDistanceKm")} />
      </Field>
      <div />
      <Input label="Cidade de origem" value={form.removalOriginCity} maxLength={160} onChange={(event) => set("removalOriginCity", event.target.value)} />
      <Input label="Cidade de destino" value={form.removalDestinationCity} maxLength={160} onChange={(event) => set("removalDestinationCity", event.target.value)} />
    </div>
  );

  const vehicleSummary = [[form.brand, form.model].filter(Boolean).join(" "), form.color, form.year].filter((part) => part && String(part).trim()).join(" · ");
  const reviewStep = (
    <dl style={summaryGrid}>
      <Summary label="Placa" value={form.unidentified ? "Bem não identificado" : form.plate || form.chassis || form.renavam} />
      <Summary label="Veículo" value={vehicleSummary} />
      <Summary label="Lacre · Motor" value={[form.sealNumber, form.engineNumber].filter(Boolean).join(" · ")} />
      <Summary label="Proprietário" value={form.ownerName} />
      <Summary label="Pedido por" value={[profile?.name, form.originAuthority].filter(Boolean).join(" · ")} />
      <Summary label="Documento de remoção" value={form.removalDocumentNumber} />
      <Summary label="Pátio · Setor · UOP" value={[yardName, sectorName, uopName].filter(Boolean).join(" · ")} />
      <Summary label="Remoção" value={[
        form.driverName,
        form.removalCalledTime ? `chamado ${form.removalCalledTime}` : "",
        form.removalArrivalTime ? `chegada ${form.removalArrivalTime}` : "",
        form.removalDistanceKm ? `${form.removalDistanceKm} km` : "",
        [form.removalOriginCity, form.removalDestinationCity].filter(Boolean).join(" → "),
      ].filter(Boolean).join(" · ")} />
    </dl>
  );

  const bodies = [vehicleStep, originStep, reviewStep];
  const summaries = [
    [form.unidentified ? "Bem não identificado" : form.plate || form.chassis || form.renavam, vehicleSummary].filter(Boolean).join(" · "),
    [form.removalDocumentNumber, yardName, sectorName, uopName].filter(Boolean).join(" · "),
    "",
  ];

  return (
    <Modal title="Novo processo" open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        <p style={noteStyle}>Rascunho guardado neste navegador: se a página cair, o que você digitou volta.</p>
        {serverError ? (
          <Alert title="Não foi possível registrar" tone="danger">
            {serverError}
          </Alert>
        ) : null}
        <StepList
          label="Novo processo"
          steps={STEP_NAMES.map((name, index) => ({
            key: name,
            state: index < step ? "done" : index === step ? "current" : "future",
            heading: `Passo ${index + 1} de 3 · ${name}`,
            doneLabel: index < step ? "feito" : undefined,
            futureTitle: name,
            action: index < step ? (
              <button type="button" className="ui-steps__action" disabled={saving} onClick={() => goTo(index)}>
                Alterar
              </button>
            ) : undefined,
            children: index < step ? <p className="ui-steps__resumo">{summaries[index] || "—"}</p> : bodies[index],
          }))}
        />
        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={cancel} disabled={saving}>
            Cancelar
          </Button>
          {step > 0 ? (
            <Button type="button" variant="secondary" onClick={() => goTo(step - 1)} disabled={saving}>
              Voltar
            </Button>
          ) : null}
          <Button type="submit" disabled={saving}>
            {step < 2 ? "Próximo" : saving ? "Salvando…" : "Salvar processo"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

function Field({ children, error, tag }: { readonly children: ReactNode; readonly error?: ReactNode; readonly tag?: ReactNode }) {
  return (
    <div>
      {children}
      {tag ? <div style={tagRow}>{tag}</div> : null}
      {error ?? null}
    </div>
  );
}

function Summary({ label, value }: { readonly label: string; readonly value: string | undefined }) {
  return (
    <>
      <dt style={summaryLabel}>{label}</dt>
      <dd style={{ margin: 0 }}>{value && value.trim() ? value : "—"}</dd>
    </>
  );
}

export default NovoProcessoModal;
