import { AlertTriangle, Clock, Eye, Info } from "lucide-react";
import type { CSSProperties } from "react";
import { useState } from "react";

import { Switch } from "../../../components/ui";
import {
  ORGANIZATION_VIEW_DESCRIPTION,
  ORGANIZATION_VIEW_ROLE,
  hasOrganizationView,
  interpretOrganizationViewError,
  organizationViewEffect,
  organizationViewSessionNote,
  profileRoles,
  roleLabel,
  type OrganizationViewFeedback,
} from "../users.adapter";
import { setOrganizationView } from "../users.service";
import type { User, UsersApiContext } from "../users.types";

// B-USERS-CONCESSAO-PAINEL (F5b) — o controle "Visão da organização" da opção A aprovada (interruptor: um clique salva;
// PUT liga, DELETE desliga) e o selo da linha. Tela-modelo: a própria tela de Usuários de hoje (Q3 = (a) do dono); as 3
// aparências da tela inteira vêm no bloco próprio `B-APAR-USUARIOS`. Quem pode usar o controle é a tela que decide
// (`users:grant_organization_view`); o servidor continua sendo a autoridade (403 vira frase).

/** O selo da linha (nunca um chip de perfil): só o ícone, para caber nas três aparências; o nome vai para o leitor de tela e o detalhe. O texto ao passar o ponteiro diz o efeito para aquele perfil. */
export function OrganizationViewBadge({ roles }: { readonly roles: readonly string[] }) {
  const effect = organizationViewEffect(roles, true);
  return (
    <span className="pat-ov-badge ondas-organizationviewcontrol-1"  title={`${roleLabel(ORGANIZATION_VIEW_ROLE)}: ${effect}`} data-selo="visao-da-organizacao">
      <Eye size={12} aria-hidden="true" />
      <span className="sr-only">{roleLabel(ORGANIZATION_VIEW_ROLE)}</span>
    </span>
  );
}

export type OrganizationViewControlProps = {
  readonly user: User;
  readonly context: UsersApiContext;
  /** O próprio usuário da sessão (muda o texto: "você não precisa entrar de novo"). */
  readonly isSelf: boolean;
  /** A situação mostrada veio de uma carga que depois falhou ao atualizar. */
  readonly stale?: boolean;
  readonly onSaved: (user: User, granted: boolean) => void;
};

export function OrganizationViewControl({ user, context, isSelf, stale = false, onSaved }: OrganizationViewControlProps) {
  const current = hasOrganizationView(user.roles);
  const [pending, setPending] = useState<boolean | null>(null);
  const [failure, setFailure] = useState<{ readonly granted: boolean; readonly feedback: OrganizationViewFeedback } | null>(null);
  const shown = pending ?? current;
  const descriptionId = `ov-desc-${user.id}`;

  async function save(granted: boolean) {
    setPending(granted);
    setFailure(null);
    try {
      const saved = await setOrganizationView(context, user.id, granted);
      const roles = saved ? saved.roles : granted ? [...profileRoles(user.roles), ORGANIZATION_VIEW_ROLE] : profileRoles(user.roles);
      onSaved(saved ?? { ...user, roles }, granted);
    } catch (error) {
      setFailure({ granted, feedback: interpretOrganizationViewError(error) });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className={shown ? "ondas-visao-org ondas-visao-org--ativa" : "ondas-visao-org"} data-controle="visao-da-organizacao">
      <Switch
        checked={shown}
        busy={pending !== null}
        onToggle={() => void save(!current)}
        title="Visão da organização"
        icon={<Eye size={14} aria-hidden="true" />}
        description={ORGANIZATION_VIEW_DESCRIPTION}
        descriptionId={descriptionId}
      />
      <div className="ondas-organizationviewcontrol-2" >
        <p className="ondas-organizationviewcontrol-3" >
          <Info size={13} aria-hidden="true" className="ondas-visao-org-icone" />
          <span>{organizationViewEffect(user.roles, shown)}</span>
        </p>
        <p className="ondas-organizationviewcontrol-3" >
          <Clock size={13} aria-hidden="true" className="ondas-visao-org-icone" />
          <span>{organizationViewSessionNote(isSelf)}</span>
        </p>
        {stale ? (
          <p className="ondas-organizationviewcontrol-3" >
            <AlertTriangle size={13} aria-hidden="true" className="ondas-visao-org-icone" />
            <span>A situação mostrada vem da última carga; ao salvar, vale a resposta do servidor.</span>
          </p>
        ) : null}
      </div>
      {failure ? (
        <div role="alert" className="ondas-organizationviewcontrol-4" >
          <AlertTriangle size={14} aria-hidden="true" />
          <span style={{ flex: "1 1 200px" }}>{failure.feedback.message}</span>
          {failure.feedback.retryable ? (
            <button type="button" className="pat-link" onClick={() => void save(failure.granted)}>
              Tentar de novo
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
