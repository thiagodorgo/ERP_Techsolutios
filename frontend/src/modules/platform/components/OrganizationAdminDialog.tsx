import { useState } from "react";
import { Modal } from "../../../components/ui";
import { InvitationResultDialog } from "../../users/components/InvitationResultDialog";
import { TemporaryPasswordDialog } from "../../users/components/TemporaryPasswordDialog";
import { toInvitationStatus } from "../../users/users.adapter";
import { ApiError } from "../../../services/api/client";
import type { CreateTenantAdminInput, CreateTenantAdminResult, PlatformOrganization } from "../platform.types";
import { useAdminInvitationResend } from "./useAdminInvitationResend";

const NOTHING_CREATED = "Não foi possível criar o administrador. Nada foi criado.";

/** A frase de cada recusa. Sem resposta clara (falha do servidor ou da rede), não se afirma que nada foi criado. */
function creationRefusal(caught: unknown): string {
  if (!(caught instanceof ApiError) || caught.status >= 500) return "Não foi possível confirmar se o administrador foi criado. Atualize os dados antes de tentar de novo.";
  if (caught.reason === "inactive_tenant") return "A organização não está ativa. Reative-a para criar o administrador.";
  if (caught.reason === "access_scope_required") return "Marque o alcance do administrador antes de criar. Nada foi criado.";
  if (caught.reason === "user_email_conflict") return "Já existe um usuário com este e-mail nesta organização. Nada foi criado.";
  if (caught.status === 403) return "Seu perfil não permite criar administrador. Nada foi criado.";
  return NOTHING_CREATED;
}

export function OrganizationAdminDialog({ organization, onClose, onConfirm, onDone }: { readonly organization: PlatformOrganization; readonly onClose: () => void; readonly onConfirm: (input: CreateTenantAdminInput) => Promise<CreateTenantAdminResult>; readonly onDone: () => void }) {
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [wholeOrganization, setWholeOrganization] = useState(false); const [sending, setSending] = useState(false); const [result, setResult] = useState<CreateTenantAdminResult | null>(null); const [error, setError] = useState<string | null>(null);
  const ready = Boolean(name.trim()) && Boolean(email.trim()) && wholeOrganization;
  async function save() { if (!ready || sending) return; setSending(true); setError(null); try { const next = await onConfirm({ name: name.trim(), email: email.trim(), accessScope: "ORGANIZATION" }); if (next.invitation) { setResult(next); return; } if (next.temporaryPassword) setResult(next); else onDone(); } catch (caught) { setError(creationRefusal(caught)); setSending(false); } }
  const invitation = toInvitationStatus(result?.invitation?.status);
  const invite = useAdminInvitationResend({ tenantId: organization.id, userId: result?.user.id, email: result?.user.email ?? "", status: invitation && invitation !== "disabled" ? invitation : null });
  if (invite.outcome) return <InvitationResultDialog outcome={invite.outcome} onResend={invite.resend} onClose={onDone} />;
  if (result?.temporaryPassword) return <TemporaryPasswordDialog key={result.user.id} userName={result.user.name} temporaryPassword={result.temporaryPassword} onClose={onDone} />;
  return <Modal title={`Criar administrador em ${organization.name}`} open onClose={onClose} size="lg">
    <div className="platform-admin-janela">
      <p>Perfil definido: <strong>Administrador</strong>.</p>
      <div className="platform-admin-janela__campos">
        <label className="ui-field"><span>Nome</span><input className="ui-input" value={name} onChange={(event) => setName(event.currentTarget.value)} /></label>
        <label className="ui-field"><span>E-mail</span><input className="ui-input" type="email" value={email} onChange={(event) => setEmail(event.currentTarget.value)} /></label>
      </div>
      <fieldset className="platform-admin-janela__alcance">
        <legend>Alcance do acesso (obrigatório)</legend>
        <label>
          <input type="radio" name="alcance-do-administrador" required checked={wholeOrganization} onChange={() => setWholeOrganization(true)} />
          <span><strong>Organização inteira</strong><small>Vê e administra todos os pátios, usuários e dados desta organização.</small></span>
        </label>
      </fieldset>
      {error ? <div role="alert" className="form-error">{error}</div> : null}
      <div className="platform-organizations__dialog-actions"><button type="button" className="pat-btn" onClick={onClose}>Cancelar</button><button type="button" className="pat-btn pat-btn--primary" disabled={!ready || sending} onClick={() => void save()}>{sending ? "Criando…" : "Criar administrador"}</button></div>
    </div>
  </Modal>;
}
