import type { CSSProperties, FormEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { Alert, Button, Checkbox, EmptyState, ErrorState, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { getEntryOptions, type EntryOptions } from "../entry-options.service";
import { describeProcessCreateFailure, validateProcessCreate } from "../processes.adapter";
import { EMPTY_PROCESS_DRAFT, clearProcessDraft, processDraftKey, readProcessDraft, writeProcessDraft, type ProcessDraft } from "../processes.draft";
import { newImpoundActionId } from "../processes.service";
import type { ProcessCreateField, ProcessCreatePayload, ProcessesApiContext } from "../processes.types";
import { createSimplePreentry } from "../service-order-link.service";
import { OpenNoticeAlert, type OpenNotice } from "./NovoProcessoModal";

// B-LEG-M10-03 (03c) — pré-entrada simples: os dados mínimos do veículo que está a caminho, numa janela só, em paisagem. O
// processo nasce "Em remoção", sem cobrança e sem OS; a recepção e o vínculo com a OS vêm depois, na ficha. Os campos, o
// rascunho e os avisos de reenvio são os mesmos do "Novo processo"; a chave do envio não muda numa queda de rede.
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-12)" };

export function preentryDraftKey(tenantId: string | undefined, userId?: string): string {
  return `${processDraftKey(tenantId, userId)}:pre-entrada`;
}

type LoadState = "loading" | "ready" | "error";

export function PreEntradaModal({
  context,
  userId,
  onClose,
  onCreated,
  onOpenProcess,
  canOpenProcess,
}: {
  readonly context: ProcessesApiContext;
  readonly userId?: string;
  readonly onClose: () => void;
  /** Sem número de processo na resposta, a lista só é relida. */
  readonly onCreated: (processId: string | null) => void;
  readonly onOpenProcess: (processId: string) => void;
  readonly canOpenProcess: boolean;
}) {
  const draftKey = preentryDraftKey(context.tenantId, userId);
  const [form, setForm] = useState<ProcessDraft>(() => {
    const draft = readProcessDraft(draftKey) ?? EMPTY_PROCESS_DRAFT;
    return { ...draft, actionId: draft.actionId || newImpoundActionId() };
  });
  const [options, setOptions] = useState<EntryOptions>({ yards: [], profiles: [], vehicleTypes: [] });
  const [optionsState, setOptionsState] = useState<LoadState>("loading");
  const [optionsNonce, setOptionsNonce] = useState(0);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProcessCreateField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [notice, setNotice] = useState<OpenNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const saved = useRef(false);

  const set = <K extends keyof ProcessDraft>(field: K, value: ProcessDraft[K]) => setForm((current) => ({ ...current, [field]: value }));

  useEffect(() => {
    if (!saved.current) writeProcessDraft(draftKey, form);
  }, [draftKey, form]);

  useEffect(() => {
    let active = true;
    setOptionsState("loading");
    getEntryOptions(context)
      .then((data) => {
        if (!active) return;
        const keep = (id: string, list: EntryOptions["yards"]) => (list.some((item) => item.id === id) ? id : "");
        setOptions(data);
        setOptionsState("ready");
        // Escolha guardada que saiu do acesso volta vazia; com um pátio só, ele já vem escolhido.
        setForm((current) => ({
          ...current,
          yardId: keep(current.yardId, data.yards) || (data.yards.length === 1 ? data.yards[0]!.id : ""),
          profileId: keep(current.profileId, data.profiles),
          vehicleTypeId: keep(current.vehicleTypeId, data.vehicleTypes),
        }));
      })
      .catch(() => {
        if (active) setOptionsState("error");
      });
    return () => {
      active = false;
    };
  }, [context, optionsNonce]);

  function cancel() {
    saved.current = true;
    clearProcessDraft(draftKey);
    onClose();
  }

  async function send(actionId: string) {
    if (busy.current) return;
    setServerError(null);
    setNotice(null);
    const payload = payloadOf(form, actionId);
    const errors = validateProcessCreate(payload);
    setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])));
    if (errors.length > 0) return;
    busy.current = true;
    setSaving(true);
    try {
      const result = await createSimplePreentry(context, payload);
      saved.current = true;
      clearProcessDraft(draftKey);
      onCreated(result.process?.id ?? null);
    } catch (error) {
      if (error instanceof ApiError && error.reason === "client_action_conflict") {
        setNotice({ kind: "conflict", processes: error.processes ?? [] });
      } else if (error instanceof ApiError && error.reason === "open_process_voided") {
        setNotice({ kind: "voided" });
      } else if (error instanceof ApiError && error.status === 401) {
        setServerError(error.message);
      } else if (error instanceof ApiError && error.status < 500) {
        const failure = describeProcessCreateFailure({ status: error.status, reason: error.reason, field: error.field }, { singlePage: true });
        if (failure.field) setFieldErrors({ [failure.field]: failure.message });
        setServerError(failure.message);
      } else {
        setNotice({ kind: "uncertain" });
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(form.actionId);
  }

  // A pessoa disse que é outro veículo: a chave nova vai ao rascunho antes do envio.
  function sendAsNew() {
    const actionId = newImpoundActionId();
    writeProcessDraft(draftKey, { ...form, actionId });
    set("actionId", actionId);
    void send(actionId);
  }

  if (optionsState === "error" || (optionsState === "ready" && options.yards.length === 0)) {
    return (
      <Modal title="Pré-entrada" open onClose={onClose} size="lg">
        <div className="pre-entrada">
          {optionsState === "error" ? (
            <div role="alert"><ErrorState title="Não foi possível carregar os pátios e os perfis" detail="O que você já digitou está guardado neste navegador." /></div>
          ) : (
            <EmptyState title="Nenhum pátio liberado para o seu acesso" detail="Peça ao administrador." />
          )}
          <footer style={footerStyle}>
            <Button type="button" variant="ghost" onClick={onClose}>Fechar</Button>
            {optionsState === "error" ? <Button type="button" onClick={() => setOptionsNonce((value) => value + 1)}>Tentar novamente</Button> : null}
          </footer>
        </div>
      </Modal>
    );
  }

  const loading = optionsState === "loading";
  const invalid = (field: ProcessCreateField) => (fieldErrors[field] ? true : undefined);
  const cell = (field: ProcessCreateField, control: ReactNode, className?: string) => (
    <div className={className}>
      {control}
      {fieldErrors[field] ? <small className="form-error">{fieldErrors[field]}</small> : null}
    </div>
  );
  const choice = (field: "yardId" | "profileId" | "vehicleTypeId", label: string, list: EntryOptions["yards"], missing: string) =>
    cell(field, (
      <>
        <Select label={label} value={form[field]} disabled={loading} onChange={(event) => set(field, event.target.value)} aria-invalid={invalid(field)}>
          <option value="">{loading ? "Carregando…" : "Selecione…"}</option>
          {list.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
        {!loading && list.length === 0 ? <small>{missing}</small> : null}
      </>
    ));

  return (
    <Modal title="Pré-entrada" open onClose={saving ? undefined : onClose} size="lg">
      <form className="pre-entrada" onSubmit={submit} noValidate>
        <p className="pre-entrada__nota">Para o veículo que ainda está a caminho. Ele fica “Em remoção” até a recepção, sem cobrança. A OS pode ser vinculada depois, na ficha do processo.</p>
        {serverError ? <div role="alert"><Alert title="Não foi possível registrar" tone="danger">{serverError}</Alert></div> : null}
        <h3>Veículo</h3>
        <div className="pre-entrada__campos">
          {cell("vehiclePlate", <Input label={form.unidentified ? "Placa do registro *" : "Placa *"} value={form.plate} maxLength={10} autoComplete="off" onChange={(event) => set("plate", event.target.value.toUpperCase())} aria-invalid={invalid("vehiclePlate")} />)}
          {choice("vehicleTypeId", "Tipo de veículo *", options.vehicleTypes, "Nenhum tipo cadastrado. Peça ao administrador.")}
          {cell("vehicleBrand", <Input label="Fabricante *" value={form.brand} maxLength={80} onChange={(event) => set("brand", event.target.value)} aria-invalid={invalid("vehicleBrand")} />)}
          {cell("vehicleModel", <Input label="Modelo *" value={form.model} maxLength={80} onChange={(event) => set("model", event.target.value)} aria-invalid={invalid("vehicleModel")} />)}
          {cell("vehicleColor", <Input label="Cor *" value={form.color} maxLength={40} onChange={(event) => set("color", event.target.value)} aria-invalid={invalid("vehicleColor")} />)}
          {cell("ownerName", <Input label="Nome do proprietário *" value={form.ownerName} maxLength={160} onChange={(event) => set("ownerName", event.target.value)} aria-invalid={invalid("ownerName")} />, "pre-entrada__dobro")}
          <div className="pre-entrada__marca"><Checkbox label="Sem placa legível no veículo" checked={form.unidentified} onChange={(event) => set("unidentified", event.target.checked)} /></div>
          {form.unidentified ? cell("unidentifiedReason", <Input label="Por que o veículo não pôde ser identificado? *" value={form.unidentifiedReason} maxLength={400} onChange={(event) => set("unidentifiedReason", event.target.value)} aria-invalid={invalid("unidentifiedReason")} />, "pre-entrada__linha") : null}
        </div>
        <h3>Remoção</h3>
        <div className="pre-entrada__campos">
          {choice("yardId", "Pátio *", options.yards, "")}
          {choice("profileId", "Perfil normativo *", options.profiles, "Nenhum perfil ativo. Peça ao gestor.")}
          {cell("originAuthority", <Input label="Autoridade solicitante *" value={form.originAuthority} maxLength={200} onChange={(event) => set("originAuthority", event.target.value)} aria-invalid={invalid("originAuthority")} />)}
          {cell("removalDocumentNumber", <Input label="Documento de remoção *" value={form.removalDocumentNumber} maxLength={80} autoComplete="off" onChange={(event) => set("removalDocumentNumber", event.target.value)} aria-invalid={invalid("removalDocumentNumber")} />)}
        </div>
        {notice ? (
          <div role="alert">
            <OpenNoticeAlert notice={notice} saving={saving} onOpenProcess={canOpenProcess ? onOpenProcess : undefined} onSendAsNew={sendAsNew} onConfirm={() => undefined} />
          </div>
        ) : null}
        <footer className="exit-process-footer" style={footerStyle}>
          <Button type="button" variant="ghost" onClick={cancel} disabled={saving}>Cancelar</Button>
          <Button type="submit" disabled={saving || loading}>{saving ? "Salvando…" : "Salvar pré-entrada"}</Button>
        </footer>
      </form>
    </Modal>
  );
}

function payloadOf(form: ProcessDraft, actionId: string): ProcessCreatePayload {
  const value = (raw: string) => raw.trim() || undefined;
  return {
    actionId,
    profileId: form.profileId,
    originAuthority: form.originAuthority.trim(),
    yardId: value(form.yardId),
    vehicleUnidentified: form.unidentified || undefined,
    unidentifiedReason: form.unidentified ? value(form.unidentifiedReason) : undefined,
    vehiclePlate: value(form.plate),
    vehicleTypeId: value(form.vehicleTypeId),
    vehicleBrand: value(form.brand),
    vehicleModel: value(form.model),
    vehicleColor: value(form.color),
    ownerName: value(form.ownerName),
    removalDocumentNumber: value(form.removalDocumentNumber),
  };
}

export default PreEntradaModal;
