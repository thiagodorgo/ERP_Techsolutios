import { useState } from "react";
import { Modal } from "../../../components/ui";
import { InvitationResultDialog } from "../../users/components/InvitationResultDialog";
import { TemporaryPasswordDialog } from "../../users/components/TemporaryPasswordDialog";
import { toInvitationStatus } from "../../users/users.adapter";
import { ApiError } from "../../../services/api/client";
import type { CreateTenantAdminInput, CreateTenantAdminResult, PlatformOrganization } from "../platform.types";
import { useAdminInvitationResend } from "./useAdminInvitationResend";

export function OrganizationAdminDialog({ organization, onClose, onConfirm, onDone }: { readonly organization: PlatformOrganization; readonly onClose: () => void; readonly onConfirm: (input: CreateTenantAdminInput) => Promise<CreateTenantAdminResult>; readonly onDone: () => void }) {
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [sending, setSending] = useState(false); const [result, setResult] = useState<CreateTenantAdminResult | null>(null); const [error, setError] = useState<string | null>(null);
  async function save() { if (!name.trim() || !email.trim() || sending) return; setSending(true); setError(null); try { const next = await onConfirm({ name: name.trim(), email: email.trim() }); if (next.invitation) { setResult(next); return; } if (next.temporaryPassword) setResult(next); else onDone(); } catch (caught) { const message = caught instanceof ApiError && caught.reason === "inactive_tenant" ? "A organização não está ativa. Reative-a para criar o administrador." : caught instanceof ApiError && caught.status < 500 ? "Não foi possível criar o administrador. Nada foi criado." : "Não foi possível confirmar se o administrador foi criado. Atualize os dados antes de tentar de novo."; setError(message); setSending(false); } }
  const invitation = toInvitationStatus(result?.invitation?.status);
  const invite = useAdminInvitationResend({ tenantId: organization.id, userId: result?.user.id, email: result?.user.email ?? "", status: invitation && invitation !== "disabled" ? invitation : null });
  if (invite.outcome) return <InvitationResultDialog outcome={invite.outcome} onResend={invite.resend} onClose={onDone} />;
  if (result?.temporaryPassword) return <TemporaryPasswordDialog key={result.user.id} userName={result.user.name} temporaryPassword={result.temporaryPassword} onClose={onDone} />;
  return <Modal title={`Criar administrador em ${organization.name}`} open onClose={onClose}><p>Perfil definido: <strong>Administrador</strong>.</p><label className="ui-field"><span>Nome</span><input className="ui-input" value={name} onChange={(event) => setName(event.currentTarget.value)} /></label><label className="ui-field"><span>E-mail</span><input className="ui-input" type="email" value={email} onChange={(event) => setEmail(event.currentTarget.value)} /></label>{error ? <div role="alert" className="form-error">{error}</div> : null}<div className="platform-organizations__dialog-actions"><button type="button" className="pat-btn" onClick={onClose}>Cancelar</button><button type="button" className="pat-btn pat-btn--primary" disabled={!name.trim() || !email.trim() || sending} onClick={() => void save()}>Criar administrador</button></div></Modal>;
}
