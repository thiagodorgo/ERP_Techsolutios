// B-CONFIGURACOES-USUARIO (F4) — "Minhas configurações": o que é SÓ da pessoa. Não pede permissão: todo usuário entra.
// Tela-modelo: modules/settings/pages/TenantSettingsPage.tsx (cabeçalho, estados e cartões); o desenho é o da maquete
// aprovada em 22/12. Só as seções que funcionam aparecem.
import { CircleUserRound, Palette, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Modal, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { ROLE_SUBTITLE, roleKindFor } from "../../../layouts/appSidebarNav";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import {
  applyThemeColor,
  chooseThemeColor,
  readAppliedThemeColor,
  readPersonalThemeColor,
  type ThemeColor,
} from "../../appearance/theme.storage";
import { ACCOUNT_PAGE_TITLE, LOCAL_ONLY_SCHEME_NOTICE, SAVED_NOTICE } from "../account.labels";
import { announceAccountChanged, patchAccountPreferences, saveColorScheme, type SidebarStart } from "../account.service";
import { AppearanceSection } from "../components/AppearanceSection";
import { ProfileSection } from "../components/ProfileSection";
import { useAccount } from "../useAccount";

export type AccountSection = "perfil" | "aparencia";

const SECTIONS: readonly (readonly [AccountSection, string, LucideIcon])[] = [
  ["perfil", "Meu perfil", CircleUserRound],
  ["aparencia", "Aparência", Palette],
];

export type AccountScope = "tenant" | "platform";

export function AccountSettingsPage({ scope = "tenant", initialSection = "perfil" }: { readonly scope?: AccountScope; readonly initialSection?: AccountSection }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // Outra pessoa ou outra organização: a tela recomeça, sem rascunho da anterior.
  return <AccountSettings key={`${session?.user?.id}:${activeContext?.tenantId}`} scope={scope} initialSection={initialSection} />;
}

function AccountSettings({ scope, initialSection }: { readonly scope: AccountScope; readonly initialSection: AccountSection }) {
  const { session } = useAuth();
  const { account, preferences, photoUrl, failure, loadedAt, context, userId, reload } = useAccount();
  useAutoRefresh(reload, { enabled: Boolean(context.tenantId) });
  const [section, setSection] = useState<AccountSection>(initialSection);
  const [nicknameDraft, setNicknameDraft] = useState<string | null>(null);
  const [schemeDraft, setSchemeDraft] = useState<ThemeColor | null>(null);
  const [startDraft, setStartDraft] = useState<SidebarStart | null>(null);
  const [saving, setSaving] = useState(false);
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [leavingTo, setLeavingTo] = useState<AccountSection | null>(null);

  // A cor que estava na tela ao abrir: a prévia muda a da tela, e não pode virar a "guardada".
  const [openedScheme] = useState(readAppliedThemeColor);
  const savedScheme = preferences?.colorScheme ?? readPersonalThemeColor(userId) ?? openedScheme;
  const savedNickname = account?.nickname ?? "";
  const savedStart = preferences?.sidebarStart ?? "open";
  const nickname = nicknameDraft ?? savedNickname;
  const scheme = schemeDraft ?? savedScheme;
  const sidebarStart = startDraft ?? savedStart;
  const dirty = section === "perfil" ? nickname.trim() !== savedNickname : scheme !== savedScheme || sidebarStart !== savedStart;

  // Saiu da tela com a prévia na tela: a cor volta à guardada.
  const revert = useRef<ThemeColor | null>(null);
  revert.current = schemeDraft !== null && schemeDraft !== savedScheme ? savedScheme : null;
  useEffect(
    () => () => {
      if (revert.current) applyThemeColor(revert.current);
    },
    [],
  );

  function previewScheme(next: ThemeColor) {
    setNotice(null);
    setSchemeDraft(next);
    applyThemeColor(next);
  }

  function discard() {
    if (schemeDraft !== null) applyThemeColor(savedScheme);
    setNicknameDraft(null);
    setSchemeDraft(null);
    setStartDraft(null);
    setNicknameError(null);
    setSaveError(null);
  }

  // Manda só o que mudou em relação ao que a pessoa abriu.
  async function save(): Promise<boolean> {
    const trimmed = nickname.trim();
    if (section === "perfil" && trimmed.length === 1) {
      setNicknameError("Use pelo menos 2 letras.");
      return false;
    }
    setSaving(true);
    setSaveError(null);
    setNicknameError(null);
    let message = SAVED_NOTICE;
    try {
      if (section === "perfil") {
        await patchAccountPreferences(context, { nickname: trimmed || null });
      } else {
        if (sidebarStart !== savedStart) await patchAccountPreferences(context, { sidebarStart });
        if (scheme !== savedScheme) {
          if ((await saveColorScheme(context, scheme)) === "local-only") message = LOCAL_ONLY_SCHEME_NOTICE;
          chooseThemeColor(userId, scheme);
          revert.current = null;
        }
      }
      await reload();
      announceAccountChanged();
      setNicknameDraft(null);
      setSchemeDraft(null);
      setStartDraft(null);
      setNotice(message);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.reason === "nickname_not_allowed") setNicknameError("Escolha outro apelido.");
      else setSaveError("Não foi possível salvar. Nada do que você escolheu foi perdido; tente de novo.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  function goTo(next: AccountSection) {
    if (next === section) return;
    if (dirty) return setLeavingTo(next);
    setNotice(null);
    setSection(next);
  }

  function leave() {
    if (leavingTo) setSection(leavingTo);
    setLeavingTo(null);
    setNotice(null);
  }

  return (
    <section className="page-stack cfg-pagina">
      <PageHeader kicker="MINHA CONTA" title={ACCOUNT_PAGE_TITLE} subtitle="Valem só para você, em qualquer computador em que entrar." />

      {!account && !failure ? (
        <div role="status" aria-label="Carregando">
          <Skeleton lines={6} />
        </div>
      ) : null}

      {!account && failure === "error" ? (
        <StatePanel
          tone="error"
          title="Não foi possível abrir suas configurações"
          detail="Confira a internet e tente de novo."
          actions={<StatePanelAction label="Tentar de novo" onClick={() => void reload()} />}
        />
      ) : null}
      {!account && failure === "forbidden" ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Saia do sistema e entre de novo para abrir suas configurações." />
      ) : null}
      {!account && failure === "not-found" ? (
        <StatePanel tone="empty" title="Conta não encontrada" detail="Fale com quem administra os usuários da sua organização." />
      ) : null}

      {account ? (
        <>
          {failure ? <StaleDataBanner lastUpdatedAt={loadedAt} onRetry={() => void reload()} /> : null}
          <div className="cfg">
            <nav className="cfg__menu" aria-label="Seções das configurações">
              {SECTIONS.map(([key, label, Icon]) => (
                <button key={key} type="button" aria-current={section === key ? "true" : undefined} onClick={() => goTo(key)}>
                  <Icon size={18} aria-hidden="true" />
                  {label}
                </button>
              ))}
            </nav>
            <div className="cfg__corpo">
              {section === "perfil" ? (
                <ProfileSection
                  account={account}
                  photoUrl={photoUrl}
                  context={context}
                  roleLabel={scope === "platform" ? "Admin Plataforma" : ROLE_SUBTITLE[roleKindFor(session?.user?.roles ?? [])]}
                  showYards={scope !== "platform"}
                  nickname={nickname}
                  nicknameError={nicknameError}
                  onNicknameChange={(value) => {
                    setNotice(null);
                    setNicknameError(null);
                    setNicknameDraft(value);
                  }}
                />
              ) : (
                <AppearanceSection
                  scheme={scheme}
                  sidebarStart={sidebarStart}
                  onSchemeChange={previewScheme}
                  onSidebarStartChange={(value) => {
                    setNotice(null);
                    setStartDraft(value);
                  }}
                />
              )}
              {saveError ? <p className="cfg__erro" role="alert">{saveError}</p> : null}
              {notice ? <p className="cfg__aviso" role="status">{notice}</p> : null}
              {dirty ? (
                <div className="cfg__salvar">
                  <p>{section === "aparencia" ? "Você está vendo a prévia. Salve para manter." : "Há mudanças que ainda não foram salvas."}</p>
                  <button type="button" className="pat-btn" disabled={saving} onClick={discard}>Cancelar</button>
                  <button type="button" className="pat-btn pat-btn--primary" disabled={saving} onClick={() => void save()}>
                    {saving ? "Salvando…" : "Salvar"}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </>
      ) : null}

      <Modal title="Salvar as mudanças?" open={leavingTo !== null} onClose={() => setLeavingTo(null)}>
        <p>Você mudou algo nesta seção e ainda não salvou.</p>
        <div className="cfg__acoes">
          <button type="button" className="pat-btn" autoFocus onClick={() => setLeavingTo(null)}>Continuar aqui</button>
          <button type="button" className="pat-btn" onClick={() => { discard(); leave(); }}>Descartar</button>
          <button
            type="button"
            className="pat-btn pat-btn--primary"
            disabled={saving}
            onClick={() => void save().then((ok) => (ok ? leave() : setLeavingTo(null)))}
          >
            Salvar
          </button>
        </div>
      </Modal>
    </section>
  );
}

export default AccountSettingsPage;
