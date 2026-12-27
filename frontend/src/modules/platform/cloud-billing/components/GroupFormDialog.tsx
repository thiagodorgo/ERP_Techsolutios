import { Shield } from "lucide-react";
import { useEffect, useState } from "react";

import { groupRefusal } from "../../group-refusals";
import { getTenantOverview } from "../cloud-billing.service";
import { CloseButton, DialogFrame, NoticeBox, Sending, type DialogProps, type Notice, type Phase } from "./dialog.shared";

// B-ASS-10b (T5) · janelas "Novo grupo econômico" e "Renomear grupo" (plano v2 §6.4.2). Uma escrita por confirmação:
// `POST /economic-groups` ou `PATCH /economic-groups/:id`. Nome de 1 a 120 caracteres; nome repetido → 409.
// F20: ao criar, a primeira organização é obrigatória — a primeira conta dela vira a gestora do grupo (o servidor decide).

type Organization = { readonly id: string; readonly name: string };
type Organizations = { readonly state: "loading" | "error" } | { readonly state: "ready"; readonly items: readonly Organization[] };
/** Recusas que são da organização escolhida: a frase sai embaixo do campo dela. */
const ORGANIZATION_REASONS = new Set(["first_organization_required", "invalid_tenant_ids", "group_without_account", "first_account_inactive", "first_account_not_admin", "platform_organization", "tenant_in_another_group", "tenant_not_found", "membership_conflict"]);

export function GroupFormDialog({ model, actions, onClose, onDone, groupId, initialName = "", initialNotes = "" }: DialogProps & { readonly groupId?: string; readonly initialName?: string; readonly initialNotes?: string }) {
  const creating = groupId === undefined;
  const [name, setName] = useState(initialName);
  const [notes, setNotes] = useState(initialNotes);
  const [phase, setPhase] = useState<Phase>("form");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [organizations, setOrganizations] = useState<Organizations>({ state: "loading" });
  const [organizationId, setOrganizationId] = useState("");
  const [organizationError, setOrganizationError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!creating) return undefined;
    let alive = true;
    setOrganizations({ state: "loading" });
    getTenantOverview(model.currentMonth).then(
      (overview) => {
        if (!alive) return;
        const items = overview.lines
          .filter((line) => line.groupId === null && line.subscriptionSkipReason !== "platform_organization")
          .map((line) => ({ id: line.tenantId, name: line.tenantName }))
          .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
        setOrganizations({ state: "ready", items });
      },
      () => {
        if (alive) setOrganizations({ state: "error" });
      },
    );
    return () => {
      alive = false;
    };
  }, [creating, model.currentMonth, attempt]);

  const items = organizations.state === "ready" ? organizations.items.filter((item) => !model.currentGroupByTenant[item.id]) : [];

  async function confirm() {
    if (phase !== "form") return;
    const trimmed = name.trim();
    const nameError = !trimmed || trimmed.length > 120 ? "Digite um nome de 1 a 120 caracteres." : null;
    const organization = items.find((item) => item.id === organizationId);
    const missingOrganization = creating && !organization ? "Escolha a primeira organização do grupo." : null;
    setFieldError(nameError);
    setOrganizationError(missingOrganization);
    if (nameError || missingOrganization) return;
    setNotice(null);
    setPhase("sending");
    const cleanNotes = notes.trim() ? notes.trim() : null;
    const result = creating ? await actions.createGroup(trimmed, cleanNotes, organizationId) : await actions.renameGroup(groupId, trimmed, cleanNotes);
    if (!result.ok) {
      setPhase("form");
      const sentence = groupRefusal(result.reason);
      if (sentence && (result.reason === "group_name_exists" || result.reason === "name_invalid")) setFieldError(sentence);
      else if (creating && sentence && ORGANIZATION_REASONS.has(result.reason)) setOrganizationError(sentence);
      else if (creating && sentence) setNotice({ tone: "danger", title: sentence });
      else if (result.reason === "platform_permission_required") setNotice({ tone: "danger", title: "Seu perfil não administra grupos." });
      else if (result.reason === "group_not_found") setNotice({ tone: "danger", title: "O grupo não existe mais.", detail: "Feche a janela; a tela relê a lista." });
      else if (result.reason === "sem_permissao") setNotice({ tone: "danger", title: "Seu perfil não administra grupos." });
      else setNotice({ tone: "danger", title: "Não foi possível salvar o grupo.", detail: "Nada mudou. Tente de novo." });
      return;
    }
    setPhase("final");
    setNotice(
      creating
        ? { tone: "ok", title: `Grupo “${result.value.name}” criado com ${organization?.name ?? "a primeira organização"}.`, detail: "A primeira conta dela é a gestora do grupo. Para incluir outras organizações, use “Editar membros”, no grupo." }
        : { tone: "ok", title: "Nome salvo.", detail: "A lista e o histórico já mostram o nome novo." },
    );
    onDone();
  }

  const nameField = (
    <label className="ui-field">
      <span>Nome do grupo</span>
      <input className="ui-input" maxLength={120} value={name} aria-invalid={fieldError !== null} disabled={phase !== "form"} onChange={(event) => setName(event.currentTarget.value)} data-nome="" data-autofoco="" />
      <small>De 1 a 120 caracteres. Dois grupos não podem ter o mesmo nome.</small>
      {fieldError ? <strong className="form-error" role="alert">{fieldError}</strong> : null}
    </label>
  );
  const notesField = (
    <label className="ui-field">
      <span>Observações</span>
      <textarea className="ui-input" rows={3} value={notes} disabled={phase !== "form"} onChange={(event) => setNotes(event.currentTarget.value)} />
    </label>
  );

  return (
    <DialogFrame
      title={creating ? "Novo grupo econômico" : "Renomear grupo"}
      onClose={onClose}
      size={creating ? "lg" : "md"}
      footer={
        phase === "final" ? (
          <CloseButton onClose={onClose} />
        ) : (
          <>
            <CloseButton onClose={onClose} label="Cancelar" />
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => void confirm()} disabled={phase === "sending" || (creating && organizations.state !== "ready")}>
              {creating ? "Criar grupo" : "Salvar nome"}
            </button>
          </>
        )
      }
    >
      {creating && phase === "final" ? null : creating ? (
        <>
          <div className="exit-process-fields">
            {nameField}
            <label className="ui-field">
              <span>Primeira organização (obrigatória)</span>
              <select className="ui-input" value={organizationId} disabled={phase !== "form" || organizations.state !== "ready"} aria-invalid={organizationError !== null} onChange={(event) => setOrganizationId(event.currentTarget.value)} data-primeira-org="">
                <option value="">{organizations.state === "loading" ? "Carregando…" : "Escolha a organização"}</option>
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <small>A primeira conta criada nela vira a gestora do grupo.</small>
              {organizationError ? <strong className="form-error" role="alert">{organizationError}</strong> : null}
            </label>
            {notesField}
          </div>
          {organizations.state === "error" ? (
            <>
              <NoticeBox notice={{ tone: "danger", title: "Não foi possível carregar as organizações." }} />
              <div>
                <button type="button" className="pat-btn" onClick={() => setAttempt((value) => value + 1)}>
                  Tentar de novo
                </button>
              </div>
            </>
          ) : null}
          {organizations.state === "ready" && items.length === 0 ? <NoticeBox notice={{ tone: "warning", title: "Nenhuma organização sem grupo.", detail: "Crie uma organização nova ou tire uma do grupo atual primeiro." }} /> : null}
        </>
      ) : (
        <>
          {nameField}
          {notesField}
        </>
      )}
      <div className="ui-alert ui-alert--info cb-notice">
        <Shield size={16} aria-hidden="true" />
        <span>
          <b>O grupo junta as organizações de um mesmo cliente.</b> Serve para cobrança e para a visão de custo da plataforma. Ele não dá a uma filial acesso aos dados de outra. A matriz assina pelo grupo.
        </span>
      </div>
      {phase === "sending" ? <Sending text="Salvando…" /> : null}
      <NoticeBox notice={notice} />
    </DialogFrame>
  );
}
