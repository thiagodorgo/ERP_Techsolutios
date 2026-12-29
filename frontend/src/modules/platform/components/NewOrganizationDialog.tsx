import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert, Button, Modal, StepList } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { toInvitationStatus } from "../../users/users.adapter";
import { groupRefusal } from "../group-refusals";
import { createPlatformTenant, createTenantAdminUser, getPlatformTenantById, listPlatformEconomicGroups, listPlatformPlans } from "../platform.service";
import type { CreatePlatformOrganizationResult, CreateTenantInput, PlatformCatalogPlan, PlatformEconomicGroup, PlatformOrganization, PlatformPlan } from "../platform.types";
import { OrganizationSetupDialog } from "./OrganizationSetupDialog";
import { OrganizationAdminDialog } from "./OrganizationAdminDialog";
import { OrganizationSetupMissing } from "./OrganizationDetailPanel";
import { useAdminInvitationResend } from "./useAdminInvitationResend";

type CatalogState = "loading" | "ready" | "forbidden" | "error";

const CREATE_ADMIN = "platform:users:create_admin";

/** A frase da recusa e a etapa do campo que ela pede para corrigir (F20: o grupo novo nasce com o administrador). */
function creationRefusal(error: unknown): { readonly message: string; readonly step: number } {
  const reason = error instanceof ApiError ? error.reason : undefined;
  if (reason === "organization_name_conflict") return { message: "Já existe uma organização com esse nome dentro do grupo escolhido.", step: 1 };
  if (reason === "invalid_field") return { message: "Confira os nomes e o e-mail do administrador.", step: 3 };
  const sentence = groupRefusal(reason);
  if (sentence) return { message: sentence, step: reason === "first_account_required" ? 3 : 0 };
  if (error instanceof ApiError && error.status === 409) return { message: "Já existe uma organização com esse nome dentro do grupo escolhido.", step: 1 };
  return { message: "Não foi possível criar a organização. Revise os dados e tente novamente.", step: 3 };
}

/** A organização nasceu, o grupo não: o motivo do servidor e o que fazer agora. */
function groupFailure(reason: string | undefined): string {
  const cause = reason === "first_account_required" ? "O administrador não pôde ser criado, e sem ele o grupo não nasce." : `O grupo não foi criado. ${groupRefusal(reason) ?? ""}`.trim();
  return `${cause} A organização ficou sem grupo. Quando ela tiver um administrador, crie o grupo em “Custo da nuvem”, no botão “Novo grupo”, e escolha esta organização.`;
}

export function pendingProvisioningSteps(result: CreatePlatformOrganizationResult): string[] {
  return (["costCenter", "profile", "subscription", "admin"] as const).filter((key) => result.provisioning[key].status !== "done");
}

export function NewOrganizationResultView({ result, onClose, permissions = [], adminEmail = "" }: { readonly result: CreatePlatformOrganizationResult; readonly onClose: () => void; readonly permissions?: readonly string[]; readonly adminEmail?: string }) {
  const [copied, setCopied] = useState(false);
  const [setup, setSetup] = useState<"plan" | "profile" | null>(null);
  const [admin, setAdmin] = useState(false);
  const [organization, setOrganization] = useState<PlatformOrganization | null>(null);
  const pending = pendingProvisioningSteps(result);
  const invitationStatus = toInvitationStatus(result.invitation?.status);
  const invite = useAdminInvitationResend({ tenantId: result.organization.id, userId: result.adminUserId, email: adminEmail, status: invitationStatus && invitationStatus !== "disabled" ? invitationStatus : null });
  const invitation = invite.outcome;
  const refreshOrganization = useCallback(async () => {
    const fresh = await getPlatformTenantById(result.organization.id);
    setOrganization(fresh);
  }, [result.organization.id]);
  useEffect(() => { void refreshOrganization().catch(() => undefined); }, [refreshOrganization]);
  async function copyPassword() {
    if (!result.temporaryPassword || !globalThis.navigator?.clipboard?.writeText) return;
    await globalThis.navigator.clipboard.writeText(result.temporaryPassword);
    setCopied(true);
  }
  if (setup && organization) return <OrganizationSetupDialog organization={organization} item={setup} permissions={permissions} onClose={() => setSetup(null)} onChanged={refreshOrganization} />;
  if (admin && organization) return <OrganizationAdminDialog key={organization.id} organization={organization} onClose={() => setAdmin(false)} onConfirm={(input) => createTenantAdminUser(organization.id, input)} onDone={() => { setAdmin(false); void refreshOrganization(); }} />;
  return <>
    <div className="ui-alert ui-alert--info"><strong>Organização criada.</strong> Os complementos abaixo refletem o retorno real da provisão.</div>
    <ul>{(["group", "costCenter", "profile", "subscription", "admin"] as const).map((key) => <li key={key}>{key === "group" ? "Grupo" : key === "costCenter" ? "Centro de custo padrão" : key === "profile" ? "Dados da empresa" : key === "subscription" ? "Plano" : "Administrador"}: {result.provisioning[key].status === "done" ? "Concluído" : result.provisioning[key].status === "failed" ? "Falhou" : "Pendente"}</li>)}</ul>
    {result.provisioning.group.status === "failed" ? <div role="alert"><Alert title="Atenção" tone="warning">{groupFailure(result.provisioning.group.reason)}</Alert></div> : null}
    {invitation ? (invitation.resend
      ? <div role="alert"><Alert title="Atenção" tone="warning">{invitation.message}</Alert>{invite.resend ? <Button type="button" onClick={invite.resend} disabled={invite.sending}>{invite.sending ? "Reenviando…" : "Reenviar convite"}</Button> : null}</div>
      : <p role="status">{invitation.message}</p>) : null}
    {result.temporaryPassword ? <div className="platform-organizations__temporary-password"><p>A senha provisória aparece somente agora.</p><code aria-label="Senha provisória">{result.temporaryPassword}</code><button type="button" className="pat-btn" onClick={() => void copyPassword()}>{copied ? "Copiada" : "Copiar"}</button></div> : null}
    {organization ? <OrganizationSetupMissing organization={organization} permissions={permissions} actionsAllowed onAction={(action) => { if (action === "setup-plan") setSetup("plan"); else if (action === "setup-profile") setSetup("profile"); else if (action === "admin") setAdmin(true); }} /> : null}
    <div className="platform-organizations__dialog-actions">
      <button type="button" className="pat-btn" onClick={onClose}>Fechar</button>
    </div>
  </>;
}

export function NewOrganizationDialog({ onClose, onCreated, groups: suppliedGroups, plans: suppliedPlans, permissions = [] }: { readonly onClose: () => void; readonly onCreated: () => void; readonly groups?: readonly PlatformEconomicGroup[]; readonly plans?: readonly PlatformCatalogPlan[]; readonly permissions?: readonly string[] }) {
  const [step, setStep] = useState(0);
  const [groups, setGroups] = useState<readonly PlatformEconomicGroup[]>(suppliedGroups ?? []);
  const [plans, setPlans] = useState<readonly PlatformCatalogPlan[]>(suppliedPlans ?? []);
  const [groupState, setGroupState] = useState<CatalogState>(suppliedGroups ? "ready" : "loading");
  const [planState, setPlanState] = useState<CatalogState>(suppliedPlans ? "ready" : "loading");
  const [groupMode, setGroupMode] = useState<"existing" | "new">("existing");
  const [groupId, setGroupId] = useState("");
  const [groupName, setGroupName] = useState("");
  const [name, setName] = useState("");
  const [planCode, setPlanCode] = useState<PlatformPlan | "">("");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminChecked, setAdminChecked] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CreatePlatformOrganizationResult | null>(null);

  useEffect(() => {
    if (!suppliedGroups) void listPlatformEconomicGroups().then((value) => { setGroups(value); setGroupState("ready"); }).catch((item: unknown) => setGroupState(item instanceof ApiError && item.status === 403 ? "forbidden" : "error"));
    if (!suppliedPlans) void listPlatformPlans().then((value) => { setPlans(value.filter((plan) => plan.active && plan.currentVersion)); setPlanState("ready"); }).catch((item: unknown) => setPlanState(item instanceof ApiError && item.status === 403 ? "forbidden" : "error"));
  }, [suppliedGroups, suppliedPlans]);

  const validGroup = groupMode === "existing" ? Boolean(groupId) : Boolean(groupName.trim());
  const canCreateGroup = permissions.includes(CREATE_ADMIN);
  const newGroup = groupMode === "new";
  // Em tela baixa os campos da última etapa ficariam atrás do rodapé fixo: ao chegar nela, eles vêm para o meio da janela.
  const adminFields = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (step === 3) adminFields.current?.scrollIntoView?.({ block: "center" });
  }, [step]);
  // A primeira conta é obrigatória em toda organização nova; o que falta aparece no próprio campo ao tentar criar.
  const nameProblem = adminName.trim() ? null : "Informe o nome do administrador.";
  const emailProblem = !adminEmail.trim() ? "Informe o e-mail do administrador." : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail.trim()) ? null : "Digite um e-mail válido.";
  const nameField = useRef<HTMLInputElement | null>(null);
  const emailField = useRef<HTMLInputElement | null>(null);
  const canSubmit = validGroup && Boolean(name.trim()) && !sending;
  const canEditSteps = !sending;
  const input = useMemo<CreateTenantInput | null>(() => canSubmit ? {
    name: name.trim(),
    group: groupMode === "existing" ? { id: groupId } : { name: groupName.trim() },
    ...(planCode ? { plan: { code: planCode } } : {}),
    admin: { name: adminName.trim(), email: adminEmail.trim() },
  } : null, [adminEmail, adminName, canSubmit, groupId, groupMode, groupName, name, planCode]);

  async function create() {
    if (!input || sending) return;
    if (nameProblem || emailProblem) { setAdminChecked(true); (nameProblem ? nameField : emailField).current?.focus?.(); return; }
    setSending(true); setError(null);
    try { const created = await createPlatformTenant(input); setResult(created); onCreated(); }
    catch (item) { const refusal = creationRefusal(item); setError(refusal.message); setStep(refusal.step); setSending(false); }
  }

  function goToStep(index: number) {
    if (!canEditSteps) return;
    setStep(index);
  }

  const stepNames = ["Grupo (matriz)", "Filial", "Plano", "Administrador"] as const;
  const stepBodies = [
    <section key="group"><p>Obrigatório.</p><h3>Grupo obrigatório</h3><label><input type="radio" checked={groupMode === "existing"} onChange={() => setGroupMode("existing")} />Grupo existente</label>{canCreateGroup ? <label><input type="radio" checked={newGroup} onChange={() => setGroupMode("new")} />Novo grupo</label> : <p>Seu perfil não pode criar grupo novo. Use um grupo existente.</p>}{groupMode === "existing" ? <label className="ui-field"><span>Grupo</span><select className="ui-input" value={groupId} onChange={(event) => setGroupId(event.currentTarget.value)} disabled={groupState !== "ready"}><option value="">Selecione</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label> : <label className="ui-field"><span>Nome do novo grupo</span><input className="ui-input" value={groupName} onChange={(event) => setGroupName(event.currentTarget.value)} maxLength={120} /><small>O grupo novo nasce com o administrador desta organização, pedido na etapa 4.</small></label>}{groupState === "loading" ? <p>Carregando grupos…</p> : groupState === "forbidden" ? <p>Seu perfil não consulta grupos existentes.{canCreateGroup ? " Ainda é possível criar um novo grupo." : ""}</p> : groupState === "error" ? <p>Não foi possível carregar os grupos.</p> : groups.length === 0 ? <p>Nenhum grupo existente.</p> : null}</section>,
    <section key="organization"><p>Obrigatório.</p><h3>Organização</h3><label className="ui-field"><span>Nome da organização</span><input className="ui-input" value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={160} /></label><p>O nome precisa ser único somente dentro do grupo escolhido.</p></section>,
    <section key="plan"><h3>Plano opcional</h3><label className="ui-field"><span>Plano</span><select className="ui-input" value={planCode} onChange={(event) => setPlanCode(event.currentTarget.value as PlatformPlan | "")} disabled={planState !== "ready"}><option value="">Concluir depois</option>{plans.map((plan) => <option key={plan.id} value={plan.code}>{plan.name}</option>)}</select></label>{planState === "loading" ? <p>Carregando planos…</p> : planState === "forbidden" ? <p>Seu perfil não consulta planos. A organização pode ser criada sem plano.</p> : planState === "error" ? <p>Não foi possível carregar os planos. A organização pode ser criada sem plano.</p> : plans.length === 0 ? <p>Nenhum plano ativo disponível.</p> : null}</section>,
    <section key="admin"><h3>Administrador</h3><p>{newGroup ? "Obrigatório em grupo novo: esta primeira conta vira a gestora do grupo." : "Obrigatório: esta é a primeira conta da organização, com o perfil Administrador."}</p><div className="exit-process-fields" data-modal="nova-organizacao" ref={adminFields}><label className="ui-field"><span>Nome</span><input className="ui-input" ref={nameField} required aria-invalid={adminChecked && nameProblem ? true : undefined} value={adminName} onChange={(event) => setAdminName(event.currentTarget.value)} />{adminChecked && nameProblem ? <small role="alert">{nameProblem}</small> : null}</label><label className="ui-field"><span>E-mail</span><input className="ui-input" ref={emailField} type="email" required aria-invalid={adminChecked && emailProblem ? true : undefined} value={adminEmail} onChange={(event) => setAdminEmail(event.currentTarget.value)} />{adminChecked && emailProblem ? <small role="alert">{emailProblem}</small> : null}</label></div></section>,
  ] as const;
  const stepSummaries = [
    groupMode === "existing" ? groups.find((group) => group.id === groupId)?.name ?? "Grupo não selecionado" : groupName.trim(),
    name.trim(),
    plans.find((plan) => plan.code === planCode)?.name ?? "Concluir depois",
    `${adminName.trim()} · ${adminEmail.trim()}`,
  ] as const;

  return <Modal title="Nova organização" open onClose={onClose} size="lg">
    {result ? <NewOrganizationResultView key={result.organization.id} result={result} onClose={onClose} permissions={permissions} adminEmail={adminEmail.trim()} /> : <>
      <StepList label="Criação da organização" steps={stepNames.map((name, index) => ({
        key: name,
        state: index < step ? "done" : index === step ? "current" : "future",
        heading: `Etapa ${index + 1} de 4 · ${name}`,
        doneLabel: index < step ? "feito" : undefined,
        futureNote: index === 3 ? "obrigatório" : index === 2 ? "pode ficar para depois" : undefined,
        futureTitle: name,
        action: index < step ? <button type="button" className="ui-steps__action" disabled={!canEditSteps} onClick={() => goToStep(index)}>Alterar</button> : undefined,
        children: index < step ? <p className="ui-steps__resumo">{stepSummaries[index]}</p> : stepBodies[index],
      }))} />
      {error ? <div role="alert" className="form-error">{error}</div> : null}
      <div className="exit-process-footer"><button type="button" className="pat-btn" onClick={onClose}>Cancelar</button>{step > 0 ? <button type="button" className="pat-btn" disabled={sending} onClick={() => goToStep(step - 1)}>Voltar</button> : null}{step < 3 ? <button type="button" className="pat-btn pat-btn--primary" onClick={() => goToStep(step + 1)}>Continuar</button> : <button type="button" className="pat-btn pat-btn--primary" disabled={!canSubmit} onClick={() => void create()}>{sending ? "Criando…" : "Criar organização"}</button>}</div>
    </>}
  </Modal>;
}
