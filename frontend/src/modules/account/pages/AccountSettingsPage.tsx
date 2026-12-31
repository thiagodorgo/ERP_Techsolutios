// B-CONFIGURACOES-USUARIO (F4) — "Minhas configurações": o que é SÓ da pessoa. Não pede permissão: todo usuário entra.
// Tela-modelo: modules/settings/pages/TenantSettingsPage.tsx (cabeçalho, estados e cartões); o desenho é o da maquete
// aprovada em 22/12. Só as seções que funcionam aparecem.
import { Bell, CircleHelp, CircleUserRound, Palette, ShieldCheck, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Modal, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { roleSubtitleFor } from "../../../layouts/appSidebarNav";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { ApiError } from "../../../services/api/client";
import {
  applyThemeColor,
  chooseThemeColor,
  readAppliedThemeColor,
  readPersonalThemeColor,
  type ThemeColor,
} from "../../appearance/theme.storage";
import { ACCOUNT_PAGE_TITLE, LOCAL_ONLY_SCHEME_NOTICE, SAVED_NOTICE } from "../account.labels";
import { announceAccountChanged, patchAccountPreferences, saveColorScheme, type ListDensity, type PageSize, type SidebarStart, type TextSize } from "../account.service";
import { AppearanceSection } from "../components/AppearanceSection";
import { HelpSection } from "../components/HelpSection";
import { NOTIFICATION_SUBJECTS, NotificationSection } from "../components/NotificationSection";
import { ProfileSection } from "../components/ProfileSection";
import { SecuritySection } from "../components/SecuritySection";
import { WorkSection } from "../components/WorkSection";
import { useAccount, type AccountScope } from "../useAccount";
import { useYardOptions } from "../useYardOptions";

export type AccountSection = "perfil" | "aparencia" | "seguranca" | "trabalho" | "ajuda" | "notificacoes";

const SECTIONS: readonly (readonly [AccountSection, string, LucideIcon])[] = [
  ["perfil", "Meu perfil", CircleUserRound],
  ["aparencia", "Aparência", Palette],
  ["seguranca", "Segurança", ShieldCheck],
  ["trabalho", "Preferências de trabalho", SlidersHorizontal],
  ["notificacoes", "Notificações", Bell],
  ["ajuda", "Ajuda", CircleHelp],
];

export type { AccountScope } from "../useAccount";

export function AccountSettingsPage({ scope = "tenant", initialSection = "perfil" }: { readonly scope?: AccountScope; readonly initialSection?: AccountSection }) {
  const source = useAccount(scope);
  const location = useLocation();
  // Quem volta da troca de senha cai de novo em Segurança.
  const returning = (location.state as { readonly secao?: unknown } | null)?.secao;
  const section = returning === "seguranca" ? "seguranca" : initialSection;
  // Outra pessoa ou outra organização: a tela recomeça, sem rascunho da anterior.
  return <AccountSettings key={source.key} scope={scope} initialSection={section} source={source} />;
}

function AccountSettings({
  scope,
  initialSection,
  source,
}: {
  readonly scope: AccountScope;
  readonly initialSection: AccountSection;
  readonly source: ReturnType<typeof useAccount>;
}) {
  const { session } = useAuth();
  const { can, hasAny } = usePermissions();
  const { account, preferences, photoUrl, failure, loadedAt, context, userId, reload } = source;
  useAutoRefresh(reload, { enabled: Boolean(context.tenantId) });
  const [selectedSection, setSection] = useState<AccountSection>(initialSection);
  const notificationSubjects = scope === "tenant" && can("notifications:read")
    ? NOTIFICATION_SUBJECTS.filter(({ permissions }) => hasAny(permissions))
    : [];
  const showNotifications = notificationSubjects.length > 0;
  const section = selectedSection === "notificacoes" && !showNotifications ? "perfil" : selectedSection;
  const [nicknameDraft, setNicknameDraft] = useState<string | null>(null);
  const [schemeDraft, setSchemeDraft] = useState<ThemeColor | null>(null);
  const [startDraft, setStartDraft] = useState<SidebarStart | null>(null);
  // `""` é "a mais indicada para o meu perfil".
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [textSizeDraft, setTextSizeDraft] = useState<TextSize | null>(null);
  const [densityDraft, setDensityDraft] = useState<ListDensity | null>(null);
  const [sizeDraft, setSizeDraft] = useState<PageSize | null>(null);
  // `""` é "todos os meus pátios".
  const [yardDraft, setYardDraft] = useState<string | null>(null);
  const [mutedDraft, setMutedDraft] = useState<readonly string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [leavingTo, setLeavingTo] = useState<AccountSection | null>(null);

  // A cor que estava na tela ao abrir: a prévia muda a da tela, e não pode virar a "guardada".
  const [openedScheme] = useState(readAppliedThemeColor);
  const savedScheme = preferences?.colorScheme ?? readPersonalThemeColor(userId) ?? openedScheme;
  const savedNickname = account?.nickname ?? "";
  const savedTextSize = preferences?.textSize ?? "default";
  const textSize = textSizeDraft ?? savedTextSize;
  const savedDensity = preferences?.listDensity ?? "comfortable";
  const listDensity = densityDraft ?? savedDensity;
  const savedStart = preferences?.sidebarStart ?? "open";
  const nickname = nicknameDraft ?? savedNickname;
  const scheme = schemeDraft ?? savedScheme;
  const sidebarStart = startDraft ?? savedStart;
  const savedPage = preferences?.startPage ?? "";
  const savedSize = preferences?.pageSize ?? 20;
  const startPage = pageDraft ?? savedPage;
  const pageSize = sizeDraft ?? savedSize;
  const savedYard = preferences?.defaultYard ?? "";
  const defaultYard = yardDraft ?? savedYard;
  const yards = useYardOptions(context, account?.access ?? null, scope === "tenant" && section === "trabalho");
  const savedMuted = preferences?.mutedNotifications ?? [];
  const muted = mutedDraft ?? savedMuted;
  const dirty =
    (section === "perfil" && nickname.trim() !== savedNickname) ||
    (section === "aparencia" && (scheme !== savedScheme || sidebarStart !== savedStart || textSize !== savedTextSize || listDensity !== savedDensity)) ||
    (section === "trabalho" && (startPage !== savedPage || pageSize !== savedSize || defaultYard !== savedYard)) ||
    (section === "notificacoes" && notificationSubjects.some(({ key }) => muted.includes(key) !== savedMuted.includes(key)));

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

  function setNotificationPreference(key: string, receive: boolean) {
    setNotice(null);
    setMutedDraft((current) => {
      const next = new Set(current ?? savedMuted);
      if (receive) next.delete(key);
      else next.add(key);
      return [...next];
    });
  }

  function discard() {
    if (schemeDraft !== null) applyThemeColor(savedScheme);
    setNicknameDraft(null);
    setSchemeDraft(null);
    setStartDraft(null);
    setTextSizeDraft(null);
    setDensityDraft(null);
    setPageDraft(null);
    setSizeDraft(null);
    setYardDraft(null);
    setMutedDraft(null);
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
      } else if (section === "trabalho") {
        await patchAccountPreferences(context, {
          ...(startPage !== savedPage ? { startPage: startPage || null } : {}),
          ...(scope === "tenant" && pageSize !== savedSize ? { pageSize } : {}),
          ...(scope === "tenant" && defaultYard !== savedYard ? { defaultYard: defaultYard || null } : {}),
        });
      } else if (section === "notificacoes") {
        // Mudar um assunto visível preserva escolhas guardadas que a pessoa não pode editar nesta sessão.
        const next = new Set(savedMuted);
        for (const { key } of notificationSubjects) {
          if (muted.includes(key)) next.add(key);
          else next.delete(key);
        }
        await patchAccountPreferences(context, { mutedNotifications: [...next] });
      } else {
        // Num pedido só: ou tudo entra, ou nada. A cor vai à parte, porque pode ficar só neste navegador.
        const patch = {
          ...(textSize !== savedTextSize ? { textSize: textSize === "default" ? null : textSize } : {}),
          ...(listDensity !== savedDensity ? { listDensity: listDensity === "comfortable" ? null : listDensity } : {}),
          ...(sidebarStart !== savedStart ? { sidebarStart } : {}),
        };
        const saveContext = { ...context };
        if (Object.keys(patch).length > 0) await patchAccountPreferences(saveContext, patch);
        if (scheme !== savedScheme) {
          if ((await saveColorScheme(saveContext, scheme)) === "local-only") message = LOCAL_ONLY_SCHEME_NOTICE;
          chooseThemeColor(userId, scheme);
          revert.current = null;
        }
      }
      await reload();
      announceAccountChanged();
      setNicknameDraft(null);
      setSchemeDraft(null);
      setStartDraft(null);
      setTextSizeDraft(null);
      setDensityDraft(null);
      setPageDraft(null);
      setSizeDraft(null);
      setYardDraft(null);
      setMutedDraft(null);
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
              {SECTIONS.filter(([key]) => key !== "notificacoes" || showNotifications).map(([key, label, Icon]) => (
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
                  roleLabel={scope === "platform" ? "Admin Plataforma" : roleSubtitleFor(session?.user?.roles ?? [], session?.user?.backendRoles)}
                  tenantScope={scope !== "platform"}
                  userId={userId}
                  nickname={nickname}
                  nicknameError={nicknameError}
                  onNicknameChange={(value) => {
                    setNotice(null);
                    setNicknameError(null);
                    setNicknameDraft(value);
                  }}
                />
              ) : null}
              {section === "seguranca" ? <SecuritySection context={context} scope={scope} /> : null}
              {section === "trabalho" ? (
                <WorkSection
                  scope={scope}
                  startPage={startPage}
                  pageSize={pageSize}
                  onStartPageChange={(value) => {
                    setNotice(null);
                    setPageDraft(value);
                  }}
                  onPageSizeChange={(value) => {
                    setNotice(null);
                    setSizeDraft(value);
                  }}
                  defaultYard={defaultYard}
                  yards={yards}
                  onDefaultYardChange={(value) => {
                    setNotice(null);
                    setYardDraft(value);
                  }}
                />
              ) : null}
              {section === "ajuda" ? <HelpSection context={context} showFaq={scope !== "platform"} /> : null}
              {section === "notificacoes" ? <NotificationSection subjects={notificationSubjects} muted={muted} onChange={setNotificationPreference} /> : null}
              {section === "aparencia" ? (
                <AppearanceSection
                  textSize={textSize}
                  onTextSizeChange={(value) => {
                    setNotice(null);
                    setTextSizeDraft(value);
                  }}
                  listDensity={listDensity}
                  onListDensityChange={(value) => {
                    setNotice(null);
                    setDensityDraft(value);
                  }}
                  scheme={scheme}
                  sidebarStart={sidebarStart}
                  onSchemeChange={previewScheme}
                  onSidebarStartChange={(value) => {
                    setNotice(null);
                    setStartDraft(value);
                  }}
                />
              ) : null}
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
