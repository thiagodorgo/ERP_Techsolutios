import type { FormEvent } from "react";
import { useEffect, useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, PasswordInput, Select } from "../../../components/ui";
import type { ProviderApiContext, ProviderWebhookKeyProposal } from "../provider-connections.service";
import type { ProviderConnection, ProviderCredentialKind, ProviderKind } from "../provider-connections.types";
import { actionError, CREDENTIAL_LABELS, ENVIRONMENT_LABELS, KIND_LABELS, PROVIDERS } from "./integrations.presentation";

// A janela única das ações (paisagem, botão sempre visível). O que ela pede depende da ação; quem grava é a página.
export type ModalValues = {
  readonly kind: ProviderKind;
  readonly provider: string;
  readonly label: string;
  readonly credentialKind: ProviderCredentialKind;
  readonly value: string;
  readonly reason: string;
  readonly yardIds: readonly string[];
};

export type ModalSpec = {
  /** Ação + registro: é a chave da janela, para o que foi digitado num registro não passar a outro. */
  readonly record: string;
  readonly title: string;
  readonly confirm: string;
  readonly note?: string;
  readonly fields: readonly ("connection" | "credential" | "yards" | "reason")[];
  /** Mudança protegida: o motivo tem de 10 a 500 caracteres. */
  readonly protectedChange?: boolean;
  readonly connection?: ProviderConnection;
  readonly environment?: keyof typeof ENVIRONMENT_LABELS;
} & (
  | { readonly submit: (values: ModalValues) => Promise<void>; readonly webhookScope?: never }
  | {
      readonly webhookScope: string;
      readonly generateWebhookKey: (context: ProviderApiContext) => Promise<ProviderWebhookKeyProposal>;
      readonly confirmWebhookKey: (context: ProviderApiContext, confirmationId: string) => Promise<unknown>;
    }
);

export type YardOption = { readonly id: string; readonly name: string };

export function IntegrationModal({ spec, context, yards, yardsProblem, onClose }: {
  readonly spec: ModalSpec;
  readonly context: ProviderApiContext;
  readonly yards: readonly YardOption[];
  readonly yardsProblem: string | null;
  readonly onClose: () => void;
}) {
  const [values, setValues] = useState<ModalValues>({ kind: "payment", provider: "", label: "", credentialKind: "api_token", value: "", reason: "", yardIds: [] });
  const [proposal, setProposal] = useState<ProviderWebhookKeyProposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyAction = "generateWebhookKey" in spec ? spec : null;
  const canClose = !keyAction || !busy;
  const closeReason = "Aguarde o fim da troca para fechar a janela.";
  useEffect(() => setError(null), [spec]);
  const patch = (next: Partial<ModalValues>) => setValues((current) => ({ ...current, ...next }));
  const has = (field: ModalSpec["fields"][number]) => spec.fields.includes(field);

  function invalid(): string | null {
    if (has("connection") && (!values.provider || !values.label.trim())) return "Escolha o provedor e dê um nome à conexão.";
    if (has("credential") && !values.value.trim()) return "Cole a chave que o provedor forneceu.";
    if (has("yards") && values.yardIds.length === 0) return "Marque ao menos um pátio.";
    if (has("reason")) {
      const length = values.reason.trim().length;
      if (length === 0) return "Escreva o motivo.";
      if (spec.protectedChange && (length < 10 || length > 500)) return "O motivo do pedido precisa ter de 10 a 500 caracteres.";
    }
    return null;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const problem = invalid();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if ("generateWebhookKey" in spec) {
        setProposal(await spec.generateWebhookKey(context));
        setBusy(false);
        return;
      }
      await spec.submit({ ...values, label: values.label.trim(), value: values.value.trim(), reason: values.reason.trim() });
      onClose();
    } catch (failure) {
      setError(actionError(failure));
      setBusy(false);
    }
  }

  async function confirmCopy() {
    if (!keyAction || !proposal || busy) return;
    setBusy(true);
    setError(null);
    try {
      await keyAction.confirmWebhookKey(context, proposal.confirmationId);
      onClose();
    } catch (failure) {
      setError(actionError(failure));
      setBusy(false);
    }
  }

  const cancel = <Button type="button" variant="ghost" disabled={!canClose} onClick={onClose}>Cancelar</Button>;
  const waiting = !canClose ? <p className="pat-form-intro" role="status">{closeReason}</p> : null;
  const errorNotice = error ? <div role="alert"><Alert tone="danger" title="Não foi possível concluir">{error}</Alert></div> : null;

  if (proposal) {
    return (
      <Modal title="Chave de avisos gerada" open onClose={canClose ? onClose : undefined} size="lg">
        <p className="pat-form-intro">Copie a chave. A anterior continua válida até você confirmar a cópia.</p>
        <Input label="Chave de avisos" value={proposal.webhookKey} readOnly onFocus={event => event.currentTarget.select()} />
        {waiting}
        {errorNotice}
        <div className="pat-form-acoes">
          {cancel}
          <Button type="button" disabled={busy} onClick={() => void confirmCopy()}>{busy ? "Confirmando..." : "Confirmar cópia"}</Button>
        </div>
      </Modal>
    );
  }

  const credentialKinds: readonly ProviderCredentialKind[] = spec.connection?.kind === "payment" ? ["api_token", "webhook_secret"] : ["api_token"];

  return (
    <Modal title={spec.title} open onClose={canClose ? onClose : undefined} size="lg">
      <form onSubmit={(event) => void submit(event)} noValidate autoComplete="off">
        {spec.note ? <p className="pat-form-intro">{spec.note}</p> : null}
        {has("connection") ? (
          <div className="pat-form-colunas">
            <Select label="Tipo" value={values.kind} onChange={(event) => patch({ kind: event.target.value as ProviderKind, provider: "" })}>
              {(Object.keys(KIND_LABELS) as ProviderKind[]).map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
            </Select>
            <Select label="Provedor" value={values.provider} onChange={(event) => patch({ provider: event.target.value })}>
              <option value="">Selecione</option>
              {PROVIDERS.filter((provider) => provider.kind === values.kind).map((provider) => <option key={provider.value} value={provider.value}>{provider.label}</option>)}
            </Select>
            <Input label="Nome da conexão" maxLength={80} value={values.label} placeholder="Ex.: conta do grupo" onChange={(event) => patch({ label: event.target.value })} />
          </div>
        ) : null}
        {has("credential") ? (
          <div className="pat-form-colunas">
            <Select label="Qual chave" value={values.credentialKind} onChange={(event) => patch({ credentialKind: event.target.value as ProviderCredentialKind })}>
              {credentialKinds.map((kind) => <option key={kind} value={kind}>{CREDENTIAL_LABELS[kind]}</option>)}
            </Select>
            <div className="pat-form-colunas__dupla">
              <PasswordInput label="Valor da chave" autoComplete="new-password" value={values.value} onChange={(event) => patch({ value: event.target.value })} />
            </div>
          </div>
        ) : null}
        {has("yards") ? (
          yardsProblem ? (
            <Alert tone="warning" title="Pátios indisponíveis">{yardsProblem}</Alert>
          ) : (
            <fieldset className="pat-form-marcas">
              <legend className="pat-form-nota">Pátios ({values.yardIds.length} marcados)</legend>
              {yards.map((yard) => (
                <Checkbox
                  key={yard.id}
                  label={yard.name}
                  checked={values.yardIds.includes(yard.id)}
                  onChange={(event) => patch({ yardIds: event.target.checked ? [...values.yardIds, yard.id] : values.yardIds.filter((id) => id !== yard.id) })}
                />
              ))}
            </fieldset>
          )
        ) : null}
        {has("reason") ? <Input label="Motivo" maxLength={500} value={values.reason} onChange={(event) => patch({ reason: event.target.value })} /> : null}
        {waiting}
        {errorNotice}
        <div className="pat-form-acoes">
          {cancel}
          <Button type="submit" disabled={busy}>{busy ? "Enviando..." : spec.confirm}</Button>
        </div>
      </form>
    </Modal>
  );
}
