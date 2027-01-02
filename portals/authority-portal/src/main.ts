import "./styles.css";
import {
  lookupCep,
  acceptLocationNotice,
  confirmRemovalArrival,
  decideApproval,
  downloadMonthly,
  getDashboard,
  getMonthly,
  getLocationNotice,
  getRemovalTracking,
  listApprovals,
  listPresentations,
  listQueue,
  listRemovalYards,
  listRepairPhotos,
  downloadRepairPhoto,
  uploadRepairPhoto,
  listQueues,
  listRemovalCalls,
  login,
  redeemAccessLink,
  requestRemoval,
  type DecideInput,
  type LoginOutcome,
  type MonthlyMode,
  type MonthlyPage,
  type MonthlyQuery,
  type MonthlyRow,
  type PendingApprovalItem,
  type PortalCall,
  type PortalCallsPage,
  type PortalCallSituation,
  type PortalDashboardEntry,
  type PortalPage,
  type PortalPresentationItem,
  type PortalQueueItem,
  type PortalQueueMeta,
  type ReadOutcome,
  type TrackingView,
  type RemovalInput,
  type PortalYards,
  type RepairPhoto,
  type RepairTarget,
  listCustodyDocuments,
  downloadCustodyDocument,
  uploadCustodyDocument,
  type CustodyDocument,
  lookupAddress,
  uploadRemovalPhoto,
  type DevicePosition,
} from "./api.js";
import type { PortalMap } from "./map.js";

// Ω5P PR-18a/b — shell do authority-portal (PWA mobile-first, white-label, PT-BR). LOGIN (18a) + SOLICITAR REMOÇÃO
// (18b: placa → local → fundamento → confirmação). A SESSÃO (JWE) vive só em MEMÓRIA (nunca persistida); expira em
// ~30min → 401 devolve ao login. Alvos de toque ≥44px; estados loading/vazio/erro/sessão-expirada/offline.
// White-label: "autoridade solicitante/órgão/pátio", NUNCA "polícia".

const root = document.querySelector<HTMLDivElement>("#app");

// Sessão da autoridade (efêmera, em memória). Emitida no login OK; consumida pela solicitar-remoção (18b).
let authoritySession: string | null = null;
let authorityName: string | null = null;

// B-LEG-M09-02 (fatia 3) — filas do órgão DESCOBERTAS em GET /queues (nunca lista fixa). null = ainda não lidas
// (ou a leitura não concluiu); [] = credencial sem unidade vinculada (falha fechada no servidor).
let portalQueues: readonly PortalQueueMeta[] | null = null;

type YardsState = { readonly kind: "loading" } | { readonly kind: "failed" } | { readonly kind: "ok"; readonly value: PortalYards };
let removalYards: YardsState = { kind: "loading" };
// Endereços temporários das fotos abertas: liberados ao sair da tela ou da sessão.
let photoUrls: string[] = [];

function releasePhotoUrls(): void {
  for (const url of photoUrls) URL.revokeObjectURL(url);
  photoUrls = [];
}

function forgetSessionData(): void {
  removalYards = { kind: "loading" };
  releasePhotoUrls();
  forgetRemovalPhotos();
  closeMap();
  lastPlace = null;
}

// ── ÍCONES (traço de 24 px, na cor do texto) ─────────────────────────────────────────────────────────────────────
const ICONS = {
  casa: "M4 11.5 12 5l8 6.5V20h-5.5v-5h-5v5H4z",
  pedir: "M3 6h11v9H3zM14 9h4l3 3v3h-7zM7 18a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM17 18a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z",
  lista: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  ok: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12l3 3 5-6",
  mes: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  patio: "M4 20V9l8-5 8 5v11M8 20v-6h8v6",
  saiu: "M9 5H5v14h4M13 8l4 4-4 4M17 12H9",
  destino: "M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  lei: "M12 4v16M7 20h10M5 8h14M5 8l-2 6h4zM19 8l-2 6h4z",
  ver: "M4 7h4l2-2h4l2 2h4v12H4zM12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  painel: "M5 20V11M12 20V5M19 20v-6",
  mais: "M5 12h.01M12 12h.01M19 12h.01",
  mira: "M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM12 3v4M12 17v4M3 12h4M17 12h4",
  olho: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  olhoFechado: "M4 4l16 16M9.9 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.3 7.5A16.5 16.5 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.3-1.1M10 10a3 3 0 0 0 4 4",
  sair: "M14 5h5v14h-5M10 8l-4 4 4 4M6 12h9",
} as const;
type IconName = keyof typeof ICONS;

// O desenho de cada fila que o servidor conhece; fila nova ganha o ícone de lista.
const QUEUE_ICONS: Readonly<Record<string, IconName>> = {
  "impound-queue": "patio",
  released: "saiu",
  "other-destinations": "destino",
  "official-justice": "lei",
  presentations: "ver",
  dashboard: "painel",
};

function icon(name: IconName): Node {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const attributes = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": name === "mais" ? "3" : "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

// O campo de senha com o olho: nasce escondido; o botão mostra ou esconde o que foi digitado.
function withEye(input: HTMLInputElement): HTMLElement {
  const eye = el("button", { class: "password-eye", type: "button", ariaLabel: "Mostrar senha", title: "Mostrar senha" }, [icon("olho")]);
  eye.addEventListener("click", () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    const label = show ? "Ocultar senha" : "Mostrar senha";
    eye.setAttribute("aria-label", label);
    eye.title = label;
    eye.replaceChildren(icon(show ? "olhoFechado" : "olho"));
  });
  return el("div", { class: "password-field" }, [input, eye]);
}

// Guarda contra resposta atrasada: cada tela pedida incrementa o contador; a resposta de uma tela que o usuário já
// deixou é descartada (troca rápida de aba não mostra a fila errada).
let viewSeq = 0;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: className, ...rest } = props;
  if (className) node.className = className;
  Object.assign(node, rest);
  for (const child of children) node.append(typeof child === "string" ? document.createTextNode(child) : child);
  return node;
}

// Toda tela nova começa por aqui: o mapa do Início sai junto com a tela anterior, e o menu só volta se a tela o pedir.
function header(): HTMLElement {
  closeMap();
  if (root) root.className = "";
  return el("header", { class: "topbar" }, [
    el("div", { class: "brand" }, [
      el("span", { class: "brand-mark", ariaHidden: "true" }),
      el("span", { class: "brand-text" }, [el("b", {}, ["Pátio Sul"]), el("span", {}, ["Portal da autoridade"])]),
    ]),
  ]);
}

// Ω5P PR-19 — navegação entre "Solicitar remoção" (18b) e "Aprovações pendentes" (19), só quando autenticado.
// B-LEG-M09-02 (fatia 3) — mais uma aba por fila DESCOBERTA em GET /queues, na ordem e com o rótulo do servidor.
// Sem filas lidas (ou credencial sem unidade) fica uma aba "Filas do órgão", que lê de novo e explica o vazio.
type NavKey = "home" | "removal" | "calls" | "monthly" | "approvals" | "queues" | `queue:${string}`;

/** `short` é o nome na barra do celular; sem ele, a tela fica dentro de "Mais". */
function navTab(label: string, name: IconName, key: NavKey, active: NavKey, onclick: () => void, short = ""): HTMLButtonElement {
  const classes = ["nav-tab", ...(short ? [] : ["nav-rest"]), ...(key === active ? ["nav-tab-active"] : [])];
  const button = el("button", { class: classes.join(" "), type: "button", onclick }, [icon(name), el("span", { class: "nav-label" }, [label])]);
  if (short) button.setAttribute("data-short", short);
  button.setAttribute("aria-current", key === active ? "page" : "false");
  return button;
}

function nav(active: NavKey): HTMLElement {
  if (active !== "calls") stopTracking(); // saiu dos chamados: a consulta do guincho para
  if (root) root.className = "with-nav";
  const main = [
    navTab("Início", "casa", "home", active, () => renderHome(), "Início"),
    navTab("Solicitar remoção", "pedir", "removal", active, () => renderRemovalForm(), "Pedir"),
    navTab("Meus chamados", "lista", "calls", active, () => renderRemovalCalls(), "Chamados"),
    navTab("Aprovações pendentes", "ok", "approvals", active, () => renderApprovals(), "Aprovar"),
  ];
  const rest = [navTab("Prestação mensal", "mes", "monthly", active, () => renderMonthly())];
  if (portalQueues && portalQueues.length > 0) {
    for (const meta of portalQueues) rest.push(navTab(meta.label, QUEUE_ICONS[meta.id] ?? "lista", `queue:${meta.id}`, active, () => openQueueEntry(meta)));
  } else {
    rest.push(navTab("Filas do órgão", "lista", "queues", active, () => renderQueuesHub()));
  }
  const inRest = !["home", "removal", "calls", "approvals"].includes(active);
  const more = el("button", { class: inRest ? "nav-more nav-more-active" : "nav-more", type: "button" }, [icon("mais"), "Mais"]);
  const bar = el("nav", { class: "nav-tabs", ariaLabel: "Navegação do portal" }, [
    ...main,
    more,
    el("div", { class: "nav-rest-list" }, [
      ...rest,
      el("button", { class: "nav-out", type: "button", onclick: () => signOut() }, [icon("sair"), el("span", {}, ["Sair"])]),
      themeSwitcher(),
    ]),
  ]);
  const open = (value: boolean): void => {
    bar.className = value ? "nav-tabs nav-open" : "nav-tabs";
    more.setAttribute("aria-expanded", String(value));
  };
  open(false);
  more.addEventListener("click", () => open(bar.className === "nav-tabs"));
  bar.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || bar.className === "nav-tabs") return;
    open(false);
    more.focus();
  });
  return bar;
}

// ── LOGIN ────────────────────────────────────────────────────────────────────────────────────────────────────────
function renderLogin(prefillUsername = "", success = ""): void {
  if (!root) return;
  viewSeq += 1;
  portalQueues = null; // fora da sessão nenhuma fila do órgão fica em memória
  forgetSessionData();
  root.replaceChildren();

  const usernameInput = el("input", {
    class: "field-input", id: "username", name: "username", type: "text", autocomplete: "username",
    inputMode: "text", maxLength: 64, placeholder: "usuario.orgao", value: prefillUsername,
  });
  usernameInput.setAttribute("aria-label", "Usuário");

  const passwordInput = el("input", {
    class: "field-input", id: "password", name: "password", type: "password", autocomplete: "current-password",
    maxLength: 200, placeholder: "Sua senha",
  });
  passwordInput.setAttribute("aria-label", "Senha");

  const error = el("p", { class: "form-error", role: "alert" });
  const submit = el("button", { class: "btn-primary", type: "submit" }, ["Entrar"]);

  const form = el("form", { class: "card form", noValidate: true }, [
    el("label", { class: "field-label", htmlFor: "username" }, ["Usuário"]),
    usernameInput,
    el("label", { class: "field-label", htmlFor: "password" }, ["Senha"]),
    withEye(passwordInput),
    el("p", { class: "field-hint" }, ["Acesso restrito à autoridade solicitante credenciada. A verificação de segurança é automática."]),
    error,
    submit,
  ]);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (username.length < 3 || password.length < 1) {
      error.textContent = "Informe o usuário e a senha.";
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      renderMessage("Você está offline", "Conecte-se à internet para acessar o portal.", username);
      return;
    }
    error.textContent = "";
    runLogin(username, password);
  });

  root.append(
    header(),
    el("main", { class: "screen" }, [
      el("h1", { class: "screen-title" }, ["Acesso da autoridade"]),
      el("p", { class: "screen-lead" }, ["Entre com suas credenciais para solicitar a remoção de veículo e acompanhar os pátios do órgão."]),
      ...(success ? [el("p", { class: "form-success", role: "status" }, [success])] : []),
      form,
      el("p", { class: "legal-note" }, ["Acesso oficial e auditado. Uso exclusivo da autoridade solicitante credenciada."]),
    ]),
  );
}

// ── CRIAR SENHA PELO LINK (B-CRED-AUTORIDADE-LINK) ──────────────────────────────────────────────────────────────
// O e-mail traz o link com o código depois do "#", parte do endereço que o navegador não manda ao servidor. A tela tira o
// código do endereço ANTES de qualquer chamada e o guarda só na variável local do formulário: nada em armazenamento.
const ACCESS_LINK_PREFIX = "#criar-senha=";
const PASSWORD_MIN = 10;
const PASSWORD_MAX = 200;

function takeAccessLinkToken(): string | null {
  if (!location.hash.startsWith(ACCESS_LINK_PREFIX)) return null;
  const token = location.hash.slice(ACCESS_LINK_PREFIX.length);
  history.replaceState(null, "", location.pathname + location.search);
  return token;
}

/** true = havia um link no endereço e a tela de criar senha assumiu. */
function openAccessLink(): boolean {
  const token = takeAccessLinkToken();
  if (token === null) return false;
  signOut(); // quem abre o link começa do zero, mesmo com outro acesso aberto nesta aba
  if (token) renderCreatePassword(token);
  else renderInvalidLink();
  return true;
}

function passwordField(id: string, label: string): HTMLInputElement {
  return el("input", {
    class: "field-input", id, name: id, type: "password", autocomplete: "new-password", maxLength: PASSWORD_MAX, ariaLabel: label, required: true,
  });
}

function renderCreatePassword(token: string): void {
  if (!root) return;
  const seq = ++viewSeq;
  const password = passwordField("new-password", "Nova senha");
  const repeat = passwordField("repeat-password", "Repetir a senha");
  const error = el("p", { class: "form-error", role: "alert" });
  const submit = el("button", { class: "btn-primary", type: "submit" }, ["Criar senha"]);
  const form = el("form", { class: "card form", noValidate: true }, [
    el("label", { class: "field-label", htmlFor: "new-password" }, ["Nova senha"]),
    withEye(password),
    el("p", { class: "field-hint" }, ["10 caracteres ou mais, diferente do seu usuário."]),
    el("label", { class: "field-label", htmlFor: "repeat-password" }, ["Repetir a senha"]),
    withEye(repeat),
    error,
    submit,
  ]);
  const refuse = (message: string, field?: HTMLInputElement): void => {
    error.textContent = message;
    field?.focus();
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    if (password.value.length < PASSWORD_MIN) return refuse("A senha precisa ter 10 caracteres ou mais.", password);
    if (password.value !== repeat.value) return refuse("As duas senhas estão diferentes.", repeat);
    if (isOffline()) return refuse("Você está sem internet. Conecte-se e toque em Criar senha de novo.");
    error.textContent = "";
    submit.disabled = true;
    submit.textContent = "Criando a senha…";
    void redeemAccessLink(token, password.value).then((outcome) => {
      if (seq !== viewSeq) return;
      if (outcome.kind === "created") return renderLogin("", "Senha criada. Entre com seu usuário.");
      if (outcome.kind === "invalid_link") return renderInvalidLink();
      submit.disabled = false;
      submit.textContent = "Criar senha";
      if (outcome.kind === "invalid_password") return refuse("A senha precisa ter de 10 a 200 caracteres e ser diferente do seu usuário.", password);
      if (outcome.kind === "rate_limited") return refuse("Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente de novo.");
      return refuse("Não foi possível criar a senha agora. Verifique a conexão e tente de novo.");
    });
  });

  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("h1", { class: "screen-title" }, ["Criar senha"]),
      el("p", { class: "screen-lead" }, ["Escolha a senha do seu acesso ao portal. Este link vale uma vez só."]),
      form,
    ]),
  );
}

function renderInvalidLink(): void {
  renderMessage("Este link não vale mais", "Peça um novo ao pátio. Se você acabou de criar a senha, volte ao acesso e entre com ela.", "");
}

function runLogin(username: string, password: string): void {
  renderLoading("Verificando a segurança e autenticando…");
  void login(username, password).then((outcome) => onLogin(outcome, username));
}

function onLogin(outcome: LoginOutcome, username: string): void {
  if (outcome.kind === "authenticated") {
    authoritySession = outcome.session;
    authorityName = outcome.authorityName;
    portalQueues = null;
    forgetSessionData();
    noticeRequired = outcome.locationNoticeRequired;
    evaluateLocationGate();
    return;
  }
  if (outcome.kind === "rate_limited") {
    // Bloqueio genérico — NÃO revela se a conta está travada por lockout ou o IP por rate-limit.
    renderMessage("Muitas tentativas", "Foram feitas muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.", username);
    return;
  }
  if (outcome.kind === "error") {
    renderMessage("Não foi possível acessar", "Ocorreu um problema ao concluir o acesso. Verifique sua conexão e tente novamente.", username);
    return;
  }
  // invalid — mensagem UNIFORME (não revela se o usuário existe, se a senha errou ou se a conta está bloqueada).
  renderLoginError(username, "Usuário ou senha inválidos.");
}

// ── PORTÃO DE LOCALIZAÇÃO (B-GRAVE-LOC-GATE-AUTORIDADE) ─────────────────────────────────────────────────────────
// Depois do login, o portal só abre depois de (1) o SERVIDOR confirmar o aceite do aviso vigente (JWE/credencial) e
// (2) o APARELHO conceder a permissão de localização. Nesta etapa a coordenada é DESCARTADA no callback. Ela só sai do
// aparelho depois do portão, no Início, para mostrar o mapa e buscar o endereço; o servidor não a guarda.
// permissionStatus.onchange ≠ granted volta ao bloqueio.

type GeoState = "granted" | "prompt" | "denied" | "unknown";
type ThemeKey = "light" | "dark" | "contrast";

let noticeVersion = "";
let noticeText = "";
let noticeRequired = false;
let locationState: GeoState = "unknown";
let gateActive = false;

const THEME_STORAGE_KEY = "authority-portal-theme";

function currentTheme(): ThemeKey {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark" || saved === "contrast") return saved;
  } catch {
    // armazenamento indisponível (navegação privada) — segue o padrão de fábrica
  }
  return "light";
}

function applyTheme(theme: ThemeKey): void {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // sem armazenamento: o tema vale só nesta navegação
  }
}

async function geoPermission(): Promise<GeoState> {
  if (typeof navigator === "undefined" || !("permissions" in navigator)) return "unknown";
  try {
    const status = await navigator.permissions.query({ name: "geolocation" });
    if (status.state === "granted" || status.state === "denied" || status.state === "prompt") return status.state;
  } catch {
    // alguns navegadores não expõem o estado — tratado como "perguntar"
  }
  return "unknown";
}

function watchLocationPermission(): void {
  if (typeof navigator === "undefined" || !("permissions" in navigator)) return;
  void navigator.permissions.query({ name: "geolocation" }).then((status) => {
    status.onchange = () => {
      const next = status.state;
      if (next !== "granted" && next !== "denied" && next !== "prompt") return;
      locationState = next;
      if (!authoritySession) return;
      if (next === "granted") {
        if (gateActive && !noticeRequired) renderGateStep();
        return;
      }
      // prompt ou denied ⇒ bloqueio (ou atualiza o estado do portão aberto)
      if (gateActive) renderGateStep();
      else void evaluateLocationGate();
    };
  }).catch(() => undefined);
}

function evaluateLocationGate(): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  gateActive = true;
  const seq = ++viewSeq;
  renderGateLoading();
  void Promise.all([getLocationNotice(authoritySession), geoPermission()]).then(([notice, permission]) => {
    if (seq !== viewSeq) return;
    if (notice.kind === "session_expired") {
      expireSession();
      return;
    }
    if (notice.kind !== "ok") {
      if (isOffline()) renderGateOffline();
      else renderGateError();
      return;
    }
    noticeVersion = notice.value.version;
    noticeText = notice.value.notice;
    noticeRequired = notice.value.locationNoticeRequired;
    locationState = permission;
    renderGateStep();
  });
}

function renderGateStep(): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  gateActive = true;
  if (noticeRequired) {
    renderNoticeGate();
    return;
  }
  if (locationState === "granted") {
    gateActive = false;
    renderAuthenticated();
    return;
  }
  if (locationState === "denied") {
    renderPermissionGate(true);
    return;
  }
  renderPermissionGate(false);
}

function gateNotice(): HTMLElement {
  const text = noticeText || "As operações realizadas neste portal são registradas e auditadas em nome da autoridade de trânsito credenciada.";
  return el("div", { class: "gate-notice", role: "note" }, [
    el("p", { class: "gate-notice-title" }, ["Aviso de localização em vigor"]),
    el("p", { class: "gate-notice-body" }, [text]),
  ]);
}

function gateStatus(line: string, support = ""): HTMLElement {
  const children: (Node | string)[] = [el("span", { class: "gate-status-line" }, [line])];
  if (support) children.push(el("span", { class: "gate-status-support" }, [support]));
  return el("div", { class: "gate-status", role: "status" }, children);
}

function gateActions(primaryLabel: string, primaryAction: () => void): HTMLElement {
  return el("div", { class: "gate-actions" }, [
    el("button", { class: "btn-primary", type: "button", onclick: primaryAction }, [primaryLabel]),
    el("button", { class: "btn-secondary", type: "button", onclick: () => signOut() }, ["Sair"]),
  ]);
}

function themeSwitcher(): HTMLElement {
  const active = currentTheme();
  const group = el("div", { class: "theme-switch", role: "group", ariaLabel: "Aparência" }, [
    themeButton("Claro", "light", active),
    themeButton("Escuro", "dark", active),
    themeButton("Alto contraste", "contrast", active),
  ]);
  group.prepend(el("span", { class: "theme-switch-label", ariaHidden: "true" }, ["Aparência:"]));
  return group;
}

function themeButton(label: string, key: ThemeKey, active: ThemeKey): HTMLButtonElement {
  const button = el("button", {
    class: active === key ? "theme-btn theme-btn-active" : "theme-btn",
    type: "button",
    onclick: () => {
      applyTheme(key);
      if (gateActive) return renderGateStep();
      // Com o portal aberto a troca não redesenha a tela: nada do que a pessoa digitou se perde.
      for (const other of button.parentElement?.querySelectorAll<HTMLButtonElement>("button") ?? []) {
        other.className = other === button ? "theme-btn theme-btn-active" : "theme-btn";
        other.setAttribute("aria-pressed", String(other === button));
      }
    },
  }, [label]);
  button.setAttribute("aria-pressed", active === key ? "true" : "false");
  return button;
}

function gateShell(title: string, lead: string, body: Node[]): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    el("main", { class: "screen gate" }, [
      el("h1", { class: "screen-title" }, [title]),
      el("p", { class: "screen-lead" }, [lead]),
      ...body,
      themeSwitcher(),
    ]),
  );
}

function renderNoticeGate(): void {
  gateActive = true;
  gateShell(
    "Aviso de localização",
    "Para usar o portal da autoridade, leia e aceite o aviso de localização vigente.",
    [
      gateNotice(),
      gateStatus("Falta aceitar o aviso de localização.", "O aceite fica registrado em nome da autoridade credenciada, com a versão e a hora."),
      gateActions("Li e aceito", () => runAcceptNotice()),
      el("p", { class: "gate-help" }, ["A sua posição mostra onde você está no mapa e busca o endereço. Ela não fica guardada; o endereço só entra no pedido que você enviar."]),
    ],
  );
}

function renderPermissionGate(denied: boolean): void {
  gateActive = true;
  gateShell(
    "Localização do aparelho",
    "Para entrar, permita a localização deste aparelho.",
    [
      gateStatus(
        denied ? "A localização está bloqueada para este portal." : "Falta permitir a localização neste aparelho.",
        denied
          ? "Libere a localização para este site nas configurações do navegador e toque em «Verificar de novo»."
          : "Na pergunta do navegador, toque em «Permitir». A posição busca o endereço de onde você está e não fica guardada.",
      ),
      gateActions(denied ? "Verificar de novo" : "Permitir a localização", () => (denied ? refreshPermission() : runRequestLocation())),
      el("p", { class: "gate-help" }, ["A localização é condição para entrar no portal: ela confirma que a autoridade está atuando no local da operação."]),
    ],
  );
}

function runAcceptNotice(): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  const seq = ++viewSeq;
  renderGateLoading();
  void acceptLocationNotice(authoritySession, noticeVersion).then((outcome) => {
    if (seq !== viewSeq) return;
    if (outcome.kind === "accepted") {
      noticeRequired = false;
      locationState = "unknown";
      evaluateLocationGate();
      return;
    }
    if (outcome.kind === "session_expired") {
      expireSession();
      return;
    }
    if (outcome.kind === "version_mismatch") {
      // o texto/versão mudou: recarrega e o portão reavalia
      noticeVersion = "";
      noticeText = "";
      evaluateLocationGate();
      return;
    }
    renderGateError();
  });
}

function runRequestLocation(): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    locationState = "denied";
    renderGateStep();
    return;
  }
  const seq = ++viewSeq;
  renderGateLoading();
  // Aqui só interessa a permissão: o callback de sucesso IGNORA a posição, que não é lida nem enviada nesta etapa.
  navigator.geolocation.getCurrentPosition(
    () => {
      void geoPermission().then((permission) => {
        if (seq !== viewSeq) return;
        locationState = permission === "unknown" ? "granted" : permission;
        renderGateStep();
      });
    },
    () => {
      void geoPermission().then((permission) => {
        if (seq !== viewSeq) return;
        locationState = permission === "unknown" ? "denied" : permission;
        renderGateStep();
      });
    },
    { enableHighAccuracy: false, timeout: 10_000, maximumAge: 0 },
  );
}

function refreshPermission(): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  const seq = ++viewSeq;
  renderGateLoading();
  void geoPermission().then((permission) => {
    if (seq !== viewSeq) return;
    locationState = permission;
    renderGateStep();
  });
}

function renderGateLoading(): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    el("main", { class: "screen gate" }, [
      el("div", { class: "card loading", role: "status", ariaLive: "polite" }, [
        el("div", { class: "spinner", ariaHidden: "true" }),
        el("p", { class: "loading-text" }, ["Conferindo as condições de acesso…"]),
      ]),
    ]),
  );
}

function renderGateMessage(title: string, body: string, retry: (() => void) | null): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    el("main", { class: "screen gate" }, [
      el("div", { class: "card message", role: "alert" }, [
        el("h2", { class: "message-title" }, [title]),
        el("p", { class: "message-body" }, [body]),
      ]),
      ...(retry ? [el("button", { class: "btn-primary", type: "button", onclick: retry }, ["Tentar novamente"])] : []),
      el("button", { class: "btn-secondary", type: "button", onclick: () => signOut() }, ["Sair"]),
    ]),
  );
}

function renderGateOffline(): void {
  renderGateMessage("Você está offline", "Conecte-se à internet para conferir o aviso de localização e entrar.", () => evaluateLocationGate());
}

function renderGateError(): void {
  renderGateMessage("Não foi possível conferir", "Não foi possível confirmar o aviso de localização. Verifique sua conexão e tente novamente.", () => evaluateLocationGate());
}

// Sucesso do login → tela de SOLICITAR REMOÇÃO (18b). Guarda de sessão: sem a JWE em memória, volta ao login.
// B-LEG-M09-02 (fatia 3) — antes, descobre as filas do órgão (GET /queues) para montar as abas. Se a leitura não
// concluir, segue para a remoção com a aba "Filas do órgão", que tenta de novo; sessão inválida volta ao login.
function renderAuthenticated(): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  const seq = ++viewSeq;
  renderLoading("Carregando o portal do órgão…");
  void listQueues(authoritySession).then((outcome) => {
    if (seq !== viewSeq) return;
    if (outcome.kind === "session_expired") {
      expireSession();
      return;
    }
    portalQueues = outcome.kind === "ok" ? outcome.value : null;
    renderHome();
  });
}

// ── INÍCIO ───────────────────────────────────────────────────────────────────────────────────────────────────────
// Onde o aparelho está, o pedido a um toque e os três últimos chamados. Nada aqui trava o pedido: sem posição, sem mapa
// ou sem endereço, o local se digita no formulário.
const MAP_KEY = typeof __AUTHORITY_MAP_KEY__ === "string" ? __AUTHORITY_MAP_KEY__ : "";
const MAP_REGION = typeof __AUTHORITY_MAP_REGION__ === "string" ? __AUTHORITY_MAP_REGION__ : "";
const HOME_CALLS = 3;
// Cada consulta de endereço é paga. O último resultado (inclusive "indisponível") vale enquanto o aparelho não andar mais
// de 50 m nem passarem 15 minutos; tocar em centralizar consulta de novo. Fica só na memória e some ao sair.
const SAME_PLACE_METERS = 50;
const SAME_PLACE_MS = 15 * 60_000;

let openedMap: PortalMap | null = null;
let lastPlace: { readonly position: DevicePosition; readonly at: number; readonly address: string | null } | null = null;
let placeLookup: Promise<unknown> | null = null;

function closeMap(): void {
  openedMap?.remove();
  openedMap = null;
}

function metersBetween(a: DevicePosition, b: DevicePosition): number {
  const perDegree = 111_320;
  const north = (a.latitude - b.latitude) * perDegree;
  const east = (a.longitude - b.longitude) * perDegree * Math.cos((a.latitude * Math.PI) / 180);
  return Math.hypot(north, east);
}

type PlaceOutcome = Awaited<ReturnType<typeof lookupAddress>>;

/** O endereço da posição, com uma consulta por vez: quem chega no meio de outra espera e aproveita o resultado dela. */
async function placeAt(session: string, position: DevicePosition, again: boolean, wanted: () => boolean): Promise<PlaceOutcome> {
  while (placeLookup) {
    await placeLookup;
    again = false;
  }
  if (!wanted() || session !== authoritySession) return { kind: "unavailable" };
  if (!again && lastPlace && Date.now() - lastPlace.at < SAME_PLACE_MS && metersBetween(lastPlace.position, position) <= SAME_PLACE_METERS) {
    return lastPlace.address === null ? { kind: "unavailable" } : { kind: "ok", address: lastPlace.address };
  }
  const lookup = lookupAddress(session, position).then((outcome) => {
    placeLookup = null;
    if (session === authoritySession && (outcome.kind === "ok" || outcome.kind === "unavailable")) {
      lastPlace = { position, at: Date.now(), address: outcome.kind === "ok" ? outcome.address : null };
    }
    return outcome;
  });
  placeLookup = lookup;
  return lookup;
}

function renderHome(): void {
  if (!root) return;
  const seq = ++viewSeq;
  if (!authoritySession) {
    renderLogin();
    return;
  }
  const mapNode = el("div", { class: "ini-map" });
  const mapNote = el("p", { class: "ini-map-note" });
  const center = el("button", { class: "ini-center", type: "button", ariaLabel: "Centralizar na minha posição" }, [icon("mira")]);
  const placeLabel = el("span", {}, ["Você está aqui"]);
  const placeText = el("b", {});
  const place = el("div", { class: "ini-place", role: "status" }, [placeLabel, placeText]);
  const calls = el("div", { class: "ini-calls" });
  let address = "";

  const say = (label: string, text: string): void => {
    placeLabel.textContent = label;
    placeText.textContent = text;
  };
  const showAddress = async (position: DevicePosition, again: boolean): Promise<void> => {
    const session = authoritySession;
    if (!session) return;
    address = "";
    say("Você está aqui", "Buscando o endereço…");
    const outcome = await placeAt(session, position, again, () => seq === viewSeq);
    if (seq !== viewSeq) return;
    if (outcome.kind === "session_expired") return expireSession();
    if (outcome.kind === "notice_required") return evaluateLocationGate();
    if (outcome.kind === "ok") address = outcome.address;
    say("Você está aqui", address || "Endereço indisponível. Digite o local ou o CEP no pedido.");
  };
  const showMap = (position: DevicePosition): void => {
    if (openedMap) {
      openedMap.show(position);
      return;
    }
    if (!MAP_KEY) {
      mapNote.textContent = "Mapa indisponível";
      return;
    }
    mapNote.textContent = "Carregando o mapa…";
    void import("./map.js")
      .then((module) => module.openMap(mapNode, position, { key: MAP_KEY, region: MAP_REGION }))
      .then((map) => {
        if (seq !== viewSeq || openedMap) return map.remove();
        openedMap = map;
        mapNote.textContent = "";
      })
      .catch(() => {
        if (seq === viewSeq) mapNote.textContent = "Mapa indisponível";
      });
  };
  const locate = (again: boolean): void => {
    if (isOffline()) {
      if (!openedMap) mapNote.textContent = "Sem internet";
      say("Você está sem internet", "O mapa e o endereço voltam com a conexão.");
      return;
    }
    if (!navigator.geolocation) {
      mapNote.textContent = "Posição indisponível";
      say("Posição indisponível", "Digite o local no pedido.");
      return;
    }
    center.disabled = true;
    say("Sua posição", "Buscando a sua posição…");
    if (!openedMap) mapNote.textContent = "Buscando a sua posição…";
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (seq !== viewSeq) return;
        center.disabled = false;
        const position = { latitude: coords.latitude, longitude: coords.longitude };
        showMap(position);
        void showAddress(position, again);
      },
      (failure) => {
        if (seq !== viewSeq) return;
        center.disabled = false;
        if (!openedMap) mapNote.textContent = "Posição indisponível";
        if (failure.code === 1) say("Localização sem permissão", "Libere a localização nas configurações do navegador.");
        else say("Posição indisponível", "Toque na mira para tentar de novo ou digite o local no pedido.");
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };
  center.addEventListener("click", () => locate(true));

  root.replaceChildren(
    header(),
    nav("home"),
    el("main", { class: "screen" }, [
      screenTitle("Início"),
      el("div", { class: "ini-grid" }, [
        el("section", { class: MAP_KEY ? "card ini-card" : "card ini-card ini-no-map", ariaLabel: "Minha posição" }, [
          el("div", { class: "ini-view" }, [mapNode, mapNote, center]),
          place,
        ]),
        el("div", { class: "ini-side" }, [
          el("button", {
            class: "btn-primary ini-ask", type: "button",
            onclick: () => renderRemovalForm("", address ? { plate: "", location: address } : undefined),
          }, [icon("pedir"), "Pedir remoção aqui"]),
          el("h2", {}, ["Meus chamados"]),
          calls,
        ]),
      ]),
    ]),
  );
  locate(false);
  loadHomeCalls(calls, seq);
}

function loadHomeCalls(node: HTMLElement, seq: number): void {
  const session = authoritySession;
  if (!session) return;
  const failed = (text: string): void => {
    node.replaceChildren(
      el("p", { class: "ini-note", role: "status" }, [text]),
      el("button", { class: "btn-secondary", type: "button", onclick: () => loadHomeCalls(node, seq) }, ["Tentar novamente"]),
    );
  };
  if (isOffline()) return failed("Sem internet.");
  node.replaceChildren(el("p", { class: "ini-note", role: "status" }, ["Carregando os chamados…"]));
  void listRemovalCalls(session, { limit: HOME_CALLS, offset: 0 }, null).then((outcome) => {
    if (seq !== viewSeq) return;
    if (outcome.kind === "session_expired") return expireSession();
    if (outcome.kind === "notice_required") return evaluateLocationGate();
    if (outcome.kind !== "ok") return failed("Não foi possível carregar os chamados.");
    if (outcome.value.items.length === 0) {
      node.replaceChildren(el("p", { class: "ini-note" }, ["Nenhuma remoção pedida até agora."]));
      return;
    }
    node.replaceChildren(...outcome.value.items.slice(0, HOME_CALLS).map((call) => el("button", {
      class: "ini-call", type: "button",
      onclick: () => renderRemovalCalls({ situation: null, offset: 0, openCall: call.callId }),
    }, [
      el("b", {}, [plateLabel(call.plate)]),
      el("span", { class: `ini-tag ini-tag-${call.situation}` }, [callSituation(call).text]),
    ])));
  });
}

// ── FOTOS DO PEDIDO ──────────────────────────────────────────────────────────────────────────────────────────────
// Até quatro, escolhidas antes de enviar. O pedido é registrado primeiro; as fotos vão em seguida, cada uma com o seu
// identificador, e a que falhar fica na tela para tentar de novo. Formato, tamanho e permissão quem decide é o servidor.
const REMOVAL_PHOTOS_MAX = 4;
type RemovalPhoto = { readonly file: File; readonly url: string; readonly clientActionId: string };
type RemovalDraft = RemovalInput & { readonly photos?: readonly RemovalPhoto[] };
let removalPhotos: RemovalPhoto[] = [];

function forgetRemovalPhotos(): void {
  for (const photo of removalPhotos) URL.revokeObjectURL(photo.url);
  removalPhotos = [];
}

function photoImage(photo: RemovalPhoto, index: number): HTMLImageElement {
  return el("img", { src: photo.url, alt: `Foto ${index + 1} do veículo` });
}

function photoChoice(): { readonly node: HTMLElement; readonly paint: () => void } {
  const node = el("div", { class: "photos field-wide", hidden: true });
  const strip = el("div", { class: "photo-strip" });
  const input = el("input", { id: "photos", type: "file", accept: "image/jpeg,image/png", multiple: true, class: "photo-input" });
  const add = el("label", { class: "photo-add", htmlFor: "photos" }, [icon("ver"), "Adicionar foto"]);
  const note = el("p", { class: "field-hint", role: "status" });
  const draw = (): void => {
    strip.replaceChildren(...removalPhotos.map((photo, index) => el("div", { class: "photo" }, [
      photoImage(photo, index),
      el("button", {
        class: "photo-remove", type: "button", ariaLabel: `Retirar a foto ${index + 1}`,
        onclick: () => {
          URL.revokeObjectURL(photo.url);
          removalPhotos = removalPhotos.filter((item) => item !== photo);
          note.textContent = "";
          draw();
          input.focus();
        },
      }, ["×"]),
    ])));
    const full = removalPhotos.length >= REMOVAL_PHOTOS_MAX;
    input.disabled = full;
    add.hidden = full;
  };
  input.addEventListener("change", () => {
    const chosen = [...(input.files ?? [])];
    const room = REMOVAL_PHOTOS_MAX - removalPhotos.length;
    for (const file of chosen.slice(0, room)) {
      removalPhotos.push({ file, url: URL.createObjectURL(file), clientActionId: crypto.randomUUID() });
    }
    note.textContent = chosen.length > room ? "São até 4 fotos por pedido." : "";
    input.value = "";
    draw();
  });
  node.append(el("span", { class: "field-label" }, ["Fotos (opcional)"]), strip, input, add, note);
  draw();
  return {
    node,
    paint: () => {
      node.hidden = removalYards.kind !== "ok" || !removalYards.value.canUploadPhotos;
    },
  };
}

// As fotos do pedido que acabou de ser registrado. Enquanto vão, os botões da tela esperam: sair no meio esconderia uma falha.
function photoDelivery(targetRef: string | null, photos: readonly RemovalPhoto[], busy: (value: boolean) => void): HTMLElement {
  const status = el("p", { class: "loading-text", role: "status" });
  const list = el("ul", { class: "photo-results" });
  const node = el("section", { class: "card photo-delivery", ariaLabel: "Fotos do pedido" }, [status, list]);
  const results = new Map<RemovalPhoto, { readonly text: string; readonly failed: boolean; readonly retry: boolean }>();
  const draw = (): void => {
    list.replaceChildren(...photos.map((photo, index) => {
      const result = results.get(photo);
      return el("li", { class: result?.failed ? "photo-result photo-failed" : "photo-result" }, [
        photoImage(photo, index),
        el("span", {}, [el("b", {}, [`Foto ${index + 1}`]), el("span", {}, [result?.text ?? "Enviando…"])]),
      ]);
    }));
  };
  const send = async (pending: readonly RemovalPhoto[]): Promise<void> => {
    const session = authoritySession;
    busy(true);
    for (const photo of pending) results.delete(photo);
    status.textContent = pending.length === 1 ? "Enviando a foto…" : `Enviando ${pending.length} fotos…`;
    draw();
    for (const photo of pending) {
      const outcome = session && targetRef
        ? await uploadRemovalPhoto(session, targetRef, photo)
        : { kind: "refused", message: "Não foi possível enviar.", retry: false } as const;
      if (session !== authoritySession) return; // saiu no meio: a tela já é outra
      results.set(photo, outcome.kind === "stored" ? { text: "Enviada", failed: false, retry: false } : { text: outcome.message, failed: true, retry: outcome.retry });
      draw();
    }
    busy(false);
    const failures = photos.filter((photo) => results.get(photo)?.failed);
    const again = failures.filter((photo) => results.get(photo)?.retry);
    status.textContent = failures.length === 0
      ? (photos.length === 1 ? "Foto enviada." : "Fotos enviadas.")
      : `O pedido está registrado, mas ${failures.length === 1 ? "1 foto não foi" : `${failures.length} fotos não foram`}.`;
    if (again.length === 0) return;
    const retry = el("button", { class: "btn-secondary", type: "button" }, ["Tentar de novo"]);
    retry.addEventListener("click", () => {
      retry.remove();
      void send(again);
    });
    node.append(retry);
  };
  void send(photos);
  return node;
}


// ── SOLICITAR REMOÇÃO (18b) ──────────────────────────────────────────────────────────────────────────────────────
// Formulário: placa (opcional: a equipe completa) → local (opcional) → fundamento (opcional) → confirmação. A sessão JWE do login
// autoriza (Bearer); o órgão vem da credencial (nunca digitado aqui — anti-spoof).
function renderRemovalForm(error = "", typed?: RemovalDraft, refusal = ""): void {
  if (!root) return;
  viewSeq += 1;
  if (!authoritySession) {
    renderLogin();
    return;
  }

  if (!typed?.photos) forgetRemovalPhotos();
  const plateInput = el("input", {
    class: "field-input", id: "plate", name: "plate", type: "text", autocomplete: "off",
    inputMode: "text", maxLength: 10, placeholder: "ABC1D23",
  });
  plateInput.setAttribute("aria-label", "Placa do veículo");
  plateInput.style.textTransform = "uppercase";

  const locationInput = el("input", {
    class: "field-input", id: "location", name: "location", type: "text", autocomplete: "off",
    maxLength: 200, placeholder: "Endereço ou ponto de referência",
  });
  locationInput.setAttribute("aria-label", "Local do veículo");

  // O pedido não guarda CEP: ele só preenche o local, que continua editável.
  const cepInput = el("input", {
    class: "field-input", id: "cep", name: "cep", type: "text", autocomplete: "off",
    inputMode: "numeric", maxLength: 9, placeholder: "00000-000",
  });
  cepInput.setAttribute("aria-label", "CEP do local");
  const cepStatus = el("p", { class: "field-hint", role: "status" });
  cepStatus.setAttribute("aria-live", "polite");
  let wantedCep = "";
  let filledLocation = "";
  cepInput.addEventListener("input", () => {
    const digits = cepInput.value.replace(/\D/g, "");
    if (digits === wantedCep) return;
    wantedCep = digits;
    cepStatus.textContent = "";
    if (digits.length !== 8 || !authoritySession) return;
    cepStatus.textContent = "Buscando…";
    void lookupCep(authoritySession, digits).then((outcome) => {
      if (digits !== wantedCep) return;
      if (outcome.kind !== "found") {
        cepStatus.textContent = outcome.kind === "not_found" ? "CEP não encontrado." : "Não foi possível consultar o CEP. Digite o local à mão.";
        return;
      }
      const { logradouro, bairro, cidade, uf } = outcome.address;
      const line = [logradouro, bairro, [cidade, uf].filter(Boolean).join(" - ")].filter(Boolean).join(", ");
      if (!locationInput.value.trim() || locationInput.value === filledLocation) {
        filledLocation = line;
        locationInput.value = line;
        cepStatus.textContent = "Local preenchido pelo CEP. Acrescente o número.";
      } else {
        cepStatus.textContent = `CEP encontrado: ${line}. O local já digitado foi mantido.`;
      }
    });
  });

  const basisInput = el("textarea", {
    class: "field-input", id: "legalBasis", name: "legalBasis", maxLength: 240, rows: 3,
    placeholder: "Fundamento legal da remoção (opcional)",
  });
  basisInput.setAttribute("aria-label", "Fundamento legal");

  const photos = photoChoice();
  const yardField = yardChoice(typed, photos.paint);

  if (typed) {
    plateInput.value = typed.plate;
    locationInput.value = typed.location ?? "";
    basisInput.value = typed.legalBasis ?? "";
  }

  const errorNode = el("p", { class: "form-error field-wide", role: "alert" }, [error]);
  const submit = el("button", { class: "btn-primary form-primary field-wide", type: "submit" }, ["Solicitar remoção"]);
  const refusalNode = refusal ? notRegisteredNotice(refusal) : null;

  const field = (children: Node[], wide = false): HTMLElement => el("div", { class: wide ? "field field-wide" : "field" }, children);
  const form = el("form", { class: "card form form-pair", noValidate: true }, [
    field([
      el("label", { class: "field-label", htmlFor: "plate" }, ["Placa do veículo"]),
      plateInput,
      el("p", { class: "field-hint" }, ["Sem a placa o pedido também é aceito: a nossa equipe completa os dados depois."]),
    ]),
    field([el("label", { class: "field-label", htmlFor: "cep" }, ["CEP do local"]), cepInput, cepStatus]),
    field([el("label", { class: "field-label", htmlFor: "location" }, ["Local do veículo"]), locationInput, yardField.node]),
    field([el("label", { class: "field-label", htmlFor: "legalBasis" }, ["Fundamento legal"]), basisInput], true),
    photos.node,
    el("p", { class: "field-hint field-wide" }, ["A solicitação origina o atendimento e é registrada de forma auditada. O órgão é identificado pela sua credencial."]),
    errorNode,
    submit,
  ]);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const plate = plateInput.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      errorNode.textContent = "Você está offline. Conecte-se para enviar a solicitação.";
      return;
    }
    errorNode.textContent = "";
    runRemoval({
      plate,
      location: locationInput.value.trim() || undefined,
      legalBasis: (basisInput as HTMLTextAreaElement).value.trim() || undefined,
      yardId: yardField.chosen(),
      photos: photos.node.hidden ? [] : [...removalPhotos],
    });
  });

  root.replaceChildren(
    header(),
    nav("removal"),
    el("main", { class: "screen" }, [
      el("h1", { class: "screen-title" }, ["Solicitar remoção"]),
      el("p", { class: "screen-lead" }, [
        authorityName ? `${authorityName} — informe os dados do veículo a ser removido.` : "Informe os dados do veículo a ser removido.",
      ]),
      ...(refusalNode ? [refusalNode] : []),
      form,
      el("button", { class: "btn-secondary", type: "button", onclick: () => signOut() }, ["Sair"]),
    ]),
  );
  // Em tela baixa a mensagem ficaria abaixo da dobra, e a recusa passaria despercebida.
  if (error) errorNode.scrollIntoView({ block: "center" });
  refusalNode?.focus();
}

// ── PÁTIO DE DESTINO (B-LEG-M09-04b, 3B) ──────────────────────────────────────────────────────────────────────────
// Só aparecem os pátios que o servidor devolve para a unidade da credencial. Um só já vai escolhido, sem pergunta; com
// vários, o padrão da unidade vem marcado. Sem a lista, o pedido segue sem pátio e o servidor aplica o padrão.
function yardChoice(typed: RemovalInput | undefined, painted: () => void): { readonly node: HTMLElement; readonly chosen: () => string | undefined } {
  const node = el("div", { class: "yard-field" });
  let chosen: string | undefined = typed?.yardId;
  const paint = (): void => {
    painted();
    const title = el("span", { class: "field-label" }, ["Pátio de destino"]);
    if (removalYards.kind === "loading") {
      node.replaceChildren(title, el("p", { class: "field-hint", role: "status" }, ["Carregando os pátios…"]));
      return;
    }
    if (removalYards.kind === "failed") {
      chosen = undefined;
      const retry = el("button", { class: "btn-secondary yard-retry", type: "button", onclick: () => load() }, ["Carregar os pátios"]);
      node.replaceChildren(
        title,
        el("p", { class: "field-static" }, ["Sem pátio definido"]),
        el("p", { class: "field-hint", role: "status" }, [
          isOffline()
            ? "Você está sem internet. Conecte-se para carregar os pátios."
            : "Não foi possível carregar os pátios. Se enviar assim, vale o pátio padrão da sua unidade.",
        ]),
        retry,
      );
      return;
    }
    const { items, defaultYardId } = removalYards.value;
    if (items.length === 0) {
      chosen = undefined;
      node.replaceChildren(title, el("p", { class: "field-static" }, ["Sem pátio definido"]), el("p", { class: "field-hint" }, ["Sua unidade não tem pátio liberado para escolha."]));
      return;
    }
    if (items.length === 1) {
      chosen = items[0]!.id;
      node.replaceChildren(title, el("p", { class: "field-static" }, [items[0]!.name]));
      return;
    }
    if (chosen === undefined || !items.some((yard) => yard.id === chosen)) chosen = defaultYardId ?? undefined;
    const select = el("select", { class: "field-input", id: "yard", name: "yard" }, [
      ...(defaultYardId ? [] : [el("option", { value: "" }, ["Sem pátio definido"])]),
      ...items.map((yard) => el("option", { value: yard.id }, [yard.id === defaultYardId ? `${yard.name} (padrão)` : yard.name])),
    ]);
    select.value = chosen ?? "";
    select.setAttribute("aria-label", "Pátio de destino");
    select.addEventListener("change", () => {
      chosen = select.value || undefined;
    });
    node.replaceChildren(el("label", { class: "field-label", htmlFor: "yard" }, ["Pátio de destino"]), select);
  };
  const load = (): void => {
    const session = authoritySession;
    if (!session) return;
    const seq = viewSeq;
    removalYards = { kind: "loading" };
    paint();
    const request = isOffline() ? Promise.resolve({ kind: "error" } as const) : listRemovalYards(session);
    void request.then((outcome) => {
      if (seq !== viewSeq || session !== authoritySession) return;
      if (outcome.kind === "notice_required") {
        evaluateLocationGate();
        return;
      }
      // 401 aqui não derruba a sessão: o servidor usa o mesmo código para unidade sem pátio liberado.
      removalYards = outcome.kind === "ok" ? { kind: "ok", value: outcome.value } : { kind: "failed" };
      paint();
    });
  };
  // Formulário devolvido por recusa reaproveita a lista já lida; formulário novo lê de novo.
  if (typed && removalYards.kind === "ok") paint();
  else load();
  return { node, chosen: () => chosen };
}

// O pedido recusado é o mais importante da tela: quadro próprio, acima do formulário, com foco para o leitor de tela.
function notRegisteredNotice(detail: string): HTMLElement {
  const title = el("p", { class: "gate-notice-title" }, ["Pedido NÃO registrado"]);
  Object.assign(title.style, { color: "var(--danger)", fontSize: "18px", letterSpacing: "0", textTransform: "none" });
  const notice = el("div", { class: "gate-notice", role: "alert" }, [title, el("p", { class: "gate-notice-body" }, [detail])]);
  notice.tabIndex = -1;
  Object.assign(notice.style, { borderColor: "var(--danger)", marginBottom: "14px" });
  return notice;
}

function runRemoval(input: RemovalDraft): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  renderLoading("Registrando a solicitação de remoção…");
  void requestRemoval(authoritySession, input).then((outcome) => {
    if (outcome.kind === "received") {
      renderRemovalConfirmed(outcome.joined, input.plate.length >= 5, outcome.photoTargetRef, input.photos ?? []);
      return;
    }
    if (outcome.kind === "session_expired") {
      // Sessão expirada/revogada → volta ao login (a JWE em memória não vale mais).
      authoritySession = null;
      authorityName = null;
      renderLogin();
      const err = root?.querySelector<HTMLParagraphElement>(".form-error");
      if (err) err.textContent = "Sua sessão expirou. Entre novamente para continuar.";
      return;
    }
    if (outcome.kind === "not_registered") {
      renderRemovalForm("", input, outcome.message);
      return;
    }
    if (outcome.kind === "rate_limited") {
      renderRemovalForm("Muitas solicitações em pouco tempo. Aguarde alguns minutos e tente novamente.", input);
      return;
    }
    if (outcome.kind === "invalid") {
      renderRemovalForm("Verifique os dados informados e tente novamente.", input);
      return;
    }
    renderRemovalForm("Não foi possível enviar a solicitação. Verifique sua conexão e tente novamente.", input);
  });
}

function renderRemovalConfirmed(joined: boolean, hasPlate: boolean, photoTargetRef: string | null, photos: readonly RemovalPhoto[]): void {
  if (!root) return;
  const actions = [
    el("button", { class: "btn-primary", type: "button", onclick: () => renderRemovalCalls() }, ["Acompanhar em Meus chamados"]),
    el("button", { class: "btn-secondary", type: "button", onclick: () => renderRemovalForm() }, ["Nova solicitação"]),
    el("button", { class: "btn-secondary", type: "button", onclick: () => signOut() }, ["Sair"]),
  ];
  const busy = (value: boolean): void => {
    for (const action of actions) action.disabled = value;
  };
  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("div", { class: "card message" }, [
        el("span", { class: "confirm-icon", ariaHidden: "true" }, ["✓"]),
        el("h2", { class: "message-title" }, ["Solicitação registrada"]),
        el("p", { class: "message-body" }, [
          "A solicitação de remoção foi registrada e encaminhada para atendimento. Acompanhe o guincho em Meus chamados.",
        ]),
        ...(joined
          ? [el("p", { class: "message-body", role: "status" }, ["Já havia um pedido seu em andamento para esta placa. As informações foram juntadas a ele."])]
          : []),
        ...(hasPlate ? [] : [el("p", { class: "message-body" }, ["Sem a placa, a nossa equipe completa os dados depois."])]),
      ]),
      ...(photos.length > 0 ? [photoDelivery(photoTargetRef, photos, busy)] : []),
      ...actions,
    ]),
  );
}

// ── APROVAÇÕES PENDENTES (PR-19) ────────────────────────────────────────────────────────────────────────────────
// Lista → decisão (aprovar/rejeitar com motivo) → confirmação. Estados: loading/vazio/erro/sessão-expirada/offline.
function renderApprovals(): void {
  if (!root) return;
  if (!authoritySession) {
    renderLogin();
    return;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    renderApprovalsOffline();
    return;
  }
  const seq = ++viewSeq;
  renderApprovalsLoading();
  void listApprovals(authoritySession).then((outcome) => {
    if (seq !== viewSeq) return;
    if (outcome.kind === "ok") {
      renderApprovalsList(outcome.items);
      return;
    }
    if (outcome.kind === "session_expired") {
      authoritySession = null;
      authorityName = null;
      renderLogin();
      const err = root?.querySelector<HTMLParagraphElement>(".form-error");
      if (err) err.textContent = "Sua sessão expirou. Entre novamente para continuar.";
      return;
    }
    if (outcome.kind === "rate_limited") {
      renderApprovalsError("Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.");
      return;
    }
    renderApprovalsError("Não foi possível carregar as aprovações pendentes. Verifique sua conexão e tente novamente.");
  });
}

function renderApprovalsLoading(): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    nav("approvals"),
    el("main", { class: "screen" }, [
      el("div", { class: "card loading", role: "status", ariaLive: "polite" }, [
        el("div", { class: "spinner", ariaHidden: "true" }),
        el("p", { class: "loading-text" }, ["Carregando aprovações pendentes…"]),
      ]),
    ]),
  );
}

function renderApprovalsOffline(): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    nav("approvals"),
    el("main", { class: "screen" }, [
      el("div", { class: "card message" }, [
        el("h2", { class: "message-title" }, ["Você está offline"]),
        el("p", { class: "message-body" }, ["Conecte-se à internet para ver as aprovações pendentes."]),
      ]),
      el("button", { class: "btn-primary", type: "button", onclick: () => renderApprovals() }, ["Tentar novamente"]),
    ]),
  );
}

function renderApprovalsError(message: string): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    nav("approvals"),
    el("main", { class: "screen" }, [
      el("div", { class: "card message" }, [
        el("h2", { class: "message-title" }, ["Não foi possível carregar"]),
        el("p", { class: "message-body" }, [message]),
      ]),
      el("button", { class: "btn-primary", type: "button", onclick: () => renderApprovals() }, ["Tentar novamente"]),
    ]),
  );
}

function formatRequestedAt(iso: string): string {
  try {
    return new Date(iso).toLocaleString("pt-BR");
  } catch {
    return iso;
  }
}

function renderApprovalsList(items: readonly PendingApprovalItem[]): void {
  if (!root) return;
  if (items.length === 0) {
    root.replaceChildren(
      header(),
      nav("approvals"),
      el("main", { class: "screen" }, [
        el("h1", { class: "screen-title" }, ["Aprovações pendentes"]),
        el("div", { class: "card message" }, [
          el("p", { class: "message-body" }, ["Nenhuma liberação aguardando sua aprovação no momento."]),
        ]),
      ]),
    );
    return;
  }

  const cards = items.map((item) => renderApprovalCard(item));
  root.replaceChildren(
    header(),
    nav("approvals"),
    el("main", { class: "screen" }, [
      el("h1", { class: "screen-title" }, ["Aprovações pendentes"]),
      el("p", { class: "screen-lead" }, ["Só aparecem aqui os processos originados pela sua credencial."]),
      el("div", { class: "approvals-list" }, cards),
    ]),
  );
}

function renderApprovalCard(item: PendingApprovalItem): HTMLElement {
  const errorNode = el("p", { class: "form-error", role: "alert" });
  const noteInput = el("textarea", {
    class: "field-input", maxLength: 500, rows: 2, placeholder: "Motivo (obrigatório para rejeitar)",
  });
  noteInput.setAttribute("aria-label", "Motivo da decisão");
  const referenceInput = el("input", {
    class: "field-input", type: "text", maxLength: 120, placeholder: "Nº do ato/decisão (opcional)",
  });
  referenceInput.setAttribute("aria-label", "Referência do ato");

  const approveBtn = el("button", { class: "btn-primary", type: "button" }, ["Aprovar"]);
  const rejectBtn = el("button", { class: "btn-secondary", type: "button" }, ["Rejeitar"]);

  const submit = (decision: DecideInput["decision"]) => {
    errorNode.textContent = "";
    const note = (noteInput as HTMLTextAreaElement).value.trim() || undefined;
    if (decision === "REJECT" && !note) {
      errorNode.textContent = "Informe o motivo da rejeição.";
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      errorNode.textContent = "Você está offline. Conecte-se para enviar a decisão.";
      return;
    }
    runDecide(item.processId, { decision, reference: referenceInput.value.trim() || undefined, note });
  };
  approveBtn.addEventListener("click", () => submit("APPROVE"));
  rejectBtn.addEventListener("click", () => submit("REJECT"));

  return el("article", { class: "card approval-card" }, [
    el("h2", { class: "message-title" }, [item.vehiclePlate ?? "Placa não identificada"]),
    el("p", { class: "field-hint" }, [`Solicitado em ${formatRequestedAt(item.requestedAt)} · ${item.kind === "FOR_REPAIR" ? "Saída para reparo" : "Restituição"}`]),
    item.pendingRequirements.length > 0
      ? el("p", { class: "field-hint" }, [`Requisitos pendentes: ${item.pendingRequirements.join(", ")}`])
      : el("p", { class: "field-hint" }, ["Nenhum requisito pendente."]),
    el("label", { class: "field-label" }, ["Referência do ato (aprovação)"]),
    referenceInput,
    el("label", { class: "field-label" }, ["Motivo (rejeição)"]),
    noteInput,
    errorNode,
    el("div", { class: "approval-actions" }, [approveBtn, rejectBtn]),
  ]);
}

function runDecide(processId: string, input: DecideInput): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  renderApprovalsLoading();
  void decideApproval(authoritySession, processId, input).then((outcome) => {
    if (outcome.kind === "decided") {
      renderApprovalDecided(outcome.decision);
      return;
    }
    if (outcome.kind === "session_expired") {
      authoritySession = null;
      authorityName = null;
      renderLogin();
      const err = root?.querySelector<HTMLParagraphElement>(".form-error");
      if (err) err.textContent = "Sua sessão expirou. Entre novamente para continuar.";
      return;
    }
    // not_found/conflict/rate_limited/invalid/error → volta à lista atualizada com mensagem genérica.
    void listApprovals(authoritySession as string).then((listOutcome) => {
      if (listOutcome.kind === "ok") {
        renderApprovalsList(listOutcome.items);
        const hint = root?.querySelector<HTMLParagraphElement>(".screen-lead");
        if (hint) {
          const messages: Record<string, string> = {
            not_found: "Este processo não está mais disponível para decisão.",
            conflict: "Esta liberação já foi decidida.",
            rate_limited: "Muitas tentativas em pouco tempo. Aguarde alguns minutos.",
            invalid: "Verifique os dados informados.",
            error: "Não foi possível concluir a decisão. Tente novamente.",
          };
          hint.textContent = messages[outcome.kind] ?? messages.error;
        }
        return;
      }
      renderApprovalsError("Não foi possível concluir a decisão. Verifique sua conexão e tente novamente.");
    });
  });
}

function renderApprovalDecided(decision: "APPROVED" | "REJECTED"): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    nav("approvals"),
    el("main", { class: "screen" }, [
      el("div", { class: "card message" }, [
        el("span", { class: "confirm-icon", ariaHidden: "true" }, [decision === "APPROVED" ? "✓" : "✕"]),
        el("h2", { class: "message-title" }, [decision === "APPROVED" ? "Liberação aprovada" : "Liberação rejeitada"]),
        el("p", { class: "message-body" }, [
          decision === "APPROVED"
            ? "A liberação foi autorizada e a decisão foi registrada."
            : "A rejeição foi registrada com o motivo informado.",
        ]),
      ]),
      el("button", { class: "btn-primary", type: "button", onclick: () => renderApprovals() }, ["Ver aprovações pendentes"]),
      el("button", { class: "btn-secondary", type: "button", onclick: () => signOut() }, ["Sair"]),
    ]),
  );
}

// ── FILAS DO ÓRGÃO (B-LEG-M09-02, fatia 3) ────────────────────────────────────────────────────────────────────────
// 6 páginas SÓ LEITURA no recorte do órgão e das unidades filhas (o servidor aplica o escopo pela sessão): Em Pátio,
// Liberados, Outros Destinos, Oficial de Justiça (lista paginada), Veículos a Apresentar (prazo) e Dashboard (blocos
// clicáveis que abrem a fila). Modelo: Aprovações pendentes, acima (mesma moldura e os mesmos estados). As abas e as
// rotas vêm de GET /queues; a tela escolhe o desenho pelo id (painel, prazos ou lista) e nunca monta lista fixa.
// Linha de UMA linha (≤44px) sem botão de ação; clique, Enter ou Espaço abre o detalhe logo abaixo, um por vez; Esc
// fecha. Nada de identificador interno, organização ou dado do proprietário na tela.
const PAGE_SIZE = 20;

// Os mesmos rótulos do console (frontend/src/modules/patios/processes/processes.adapter.ts) — linguagem de negócio.
const STATUS_LABELS: Readonly<Record<string, string>> = {
  IN_REMOVAL: "Em remoção",
  RECEPTION: "Recepção",
  ACTIVE_CUSTODY: "Custódia ativa",
  RELEASE_IN_PROGRESS: "Liberação em andamento",
  RELEASED_FOR_REPAIR: "Liberado para reparo",
  RELEASED: "Liberado",
  AUCTION_ELIGIBLE: "Elegível a leilão",
  AUCTION_PREP: "Em preparação de leilão",
  LOTTED: "Loteado",
  AUCTIONED: "Arrematado",
  AUCTION_CLOSED: "Leilão encerrado",
  DIRECT_RECYCLING: "Reciclagem direta",
  JUDICIAL_HOLD: "Bloqueio judicial",
  TRANSFERRED_OUT: "Transferido",
  CLOSED: "Encerrado",
};

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? "Situação não informada";
}

function formatDate(iso: string | null, withTime: boolean): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return withTime
    ? date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function nowLabel(): string {
  return new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function plateLabel(plate: string | null): string {
  return plate ?? "Sem placa";
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

// 401 em qualquer leitura: a JWE em memória não vale mais → limpa a sessão e as filas e volta ao login (nenhum dado
// antigo fica na tela).
function expireSession(): void {
  forgetTracking();
  authoritySession = null;
  authorityName = null;
  portalQueues = null;
  noticeRequired = false;
  noticeVersion = "";
  noticeText = "";
  locationState = "unknown";
  gateActive = false;
  renderLogin();
  const err = root?.querySelector<HTMLParagraphElement>(".form-error");
  if (err) err.textContent = "Sua sessão expirou. Entre novamente para continuar.";
}

function screenTitle(text: string): HTMLHeadingElement {
  return el("h1", { class: "screen-title", tabIndex: -1 }, [text]);
}

function renderQueueScreen(active: NavKey, content: Node[], focusTitle = false): void {
  if (!root) return;
  const main = el("main", { class: "screen" }, content);
  root.replaceChildren(header(), nav(active), main);
  root.querySelector<HTMLElement>(".nav-tab-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (focusTitle) main.querySelector<HTMLElement>(".screen-title")?.focus();
}

function renderReadLoading(active: NavKey, text: string): void {
  renderQueueScreen(active, [
    el("div", { class: "card loading", role: "status", ariaLive: "polite" }, [
      el("div", { class: "spinner", ariaHidden: "true" }),
      el("p", { class: "loading-text" }, [text]),
    ]),
  ]);
}

function renderReadMessage(active: NavKey, title: string, body: string, retry: () => void): void {
  renderQueueScreen(active, [
    el("div", { class: "card message", role: "alert" }, [
      el("h2", { class: "message-title" }, [title]),
      el("p", { class: "message-body" }, [body]),
    ]),
    el("button", { class: "btn-primary", type: "button", onclick: retry }, ["Tentar novamente"]),
  ]);
}

// Leitura com os estados obrigatórios: offline, carregando, erro com nova tentativa, muitas consultas e sessão
// inválida (volta ao login). A resposta de uma tela que o usuário já deixou é descartada (viewSeq).
function loadRead<T>(
  active: NavKey,
  loadingText: string,
  what: string,
  retry: () => void,
  request: (session: string) => Promise<ReadOutcome<T>>,
  onOk: (value: T) => void,
): void {
  if (!authoritySession) {
    renderLogin();
    return;
  }
  const seq = ++viewSeq;
  if (isOffline()) {
    renderReadMessage(active, "Você está offline", `Conecte-se à internet para ver ${what}.`, retry);
    return;
  }
  renderReadLoading(active, loadingText);
  void request(authoritySession).then((outcome) => {
    if (seq !== viewSeq) return;
    if (outcome.kind === "ok") {
      onOk(outcome.value);
      return;
    }
    if (outcome.kind === "session_expired") {
      expireSession();
      return;
    }
    if (outcome.kind === "notice_required") {
      evaluateLocationGate();
      return;
    }
    if (outcome.kind === "rate_limited") {
      renderReadMessage(active, "Muitas consultas", "Muitas consultas em pouco tempo. Aguarde alguns minutos e tente novamente.", retry);
      return;
    }
    renderReadMessage(active, "Não foi possível carregar", `Não foi possível carregar ${what}. Verifique sua conexão e tente novamente.`, retry);
  });
}

// Credencial sem unidade vinculada: o servidor devolve vazio (falha fechada). A tela explica e não mostra nada.
function noUnitCard(): HTMLElement {
  return el("div", { class: "card message" }, [
    el("h2", { class: "message-title" }, ["Nenhuma fila disponível"]),
    el("p", { class: "message-body" }, [
      "Sua credencial ainda não está vinculada a uma unidade do órgão. Peça ao administrador do órgão para fazer o vínculo; até lá, nenhuma fila é exibida.",
    ]),
  ]);
}

// Aba "Filas do órgão" (filas ainda não lidas ou credencial sem unidade): lê GET /queues de novo e abre o painel.
function renderQueuesHub(): void {
  loadRead(
    "queues",
    "Carregando as filas do órgão…",
    "as filas do órgão",
    () => renderQueuesHub(),
    (session) => listQueues(session),
    (queues) => {
      portalQueues = queues;
      const first = queues.find((meta) => meta.id === "dashboard") ?? queues[0];
      if (!first) {
        renderQueueScreen("queues", [screenTitle("Filas do órgão"), noUnitCard()], true);
        return;
      }
      openQueueEntry(first);
    },
  );
}

function openQueueEntry(meta: PortalQueueMeta, offset = 0, fromDashboard = false): void {
  if (meta.id === "dashboard") renderDashboard(meta);
  else if (meta.id === "presentations") renderPresentations(meta, offset, fromDashboard);
  else renderQueuePage(meta, offset, fromDashboard);
}

function backToDashboard(): void {
  const dashboard = portalQueues?.find((meta) => meta.id === "dashboard");
  if (dashboard) renderDashboard(dashboard);
  else renderQueuesHub();
}

// ── Dashboard: um bloco clicável por fila, com o contador do servidor (o mesmo total da fila — T-009). ─────────────
function renderDashboard(meta: PortalQueueMeta): void {
  loadRead(
    `queue:${meta.id}`,
    "Carregando o painel do órgão…",
    "o painel do órgão",
    () => renderDashboard(meta),
    (session) => getDashboard(session, meta.endpoint),
    (entries) => renderDashboardCards(meta, entries),
  );
}

function countUnit(entry: PortalDashboardEntry): string {
  if (entry.id === "presentations") return entry.count === 1 ? "pendente" : "pendentes";
  return entry.count === 1 ? "veículo" : "veículos";
}

function renderDashboardCards(meta: PortalQueueMeta, entries: readonly PortalDashboardEntry[]): void {
  const active: NavKey = `queue:${meta.id}`;
  if (entries.length === 0) {
    renderQueueScreen(active, [screenTitle(meta.label), noUnitCard()], true);
    return;
  }
  const cards = entries.map((entry) => {
    const card = el("button", { class: "dash-card", type: "button", onclick: () => openQueueEntry(entry, 0, true) }, [
      el("span", { class: "dash-card-label" }, [entry.label]),
      el("span", { class: "dash-card-count" }, [entry.count.toLocaleString("pt-BR")]),
      el("span", { class: "dash-card-unit" }, [countUnit(entry)]),
    ]);
    card.setAttribute("aria-label", `${entry.label}: ${entry.count.toLocaleString("pt-BR")} ${countUnit(entry)}. Abrir a fila.`);
    return card;
  });
  const content: Node[] = [
    screenTitle(meta.label),
    el("p", { class: "screen-lead" }, ["Veículos por fila no órgão e nas unidades vinculadas. Toque num bloco para abrir a fila."]),
    el("div", { class: "dash-grid" }, cards),
  ];
  if (entries.every((entry) => entry.count === 0)) {
    content.push(el("div", { class: "card message" }, [el("p", { class: "message-body" }, ["Nenhum veículo nas filas do órgão no momento."])]));
  }
  content.push(
    el("p", { class: "pager-info" }, [`Atualizado às ${nowLabel()}.`]),
    el("button", { class: "btn-secondary", type: "button", onclick: () => renderDashboard(meta) }, ["Atualizar"]),
  );
  renderQueueScreen(active, content, true);
}

// ── Lista de uma linha com detalhe abaixo (D-PADRAO-BLOCOS-CLICAVEIS). ───────────────────────────────────────────
type RowTone = "neutral" | "ok" | "danger";

type RowSpec = {
  readonly cells: readonly string[];
  readonly badge: { readonly text: string; readonly tone: RowTone };
  readonly summary: string;
  readonly details: readonly (readonly [string, string])[];
  readonly extra?: readonly Node[] | (() => Node[]); // o que vem depois das propriedades, no detalhe (linha do tempo, ação)
  readonly startOpen?: boolean;
  readonly onToggle?: (open: boolean) => void;
};

let rowDetailSeq = 0;

function rowList(gridClass: string, columns: readonly string[], rows: readonly RowSpec[], openAt = -1): HTMLElement {
  const head = el("div", { class: `row-head ${gridClass}`, ariaHidden: "true" }, columns.map((column) => el("span", { class: "row-cell" }, [column])));
  let open: { readonly row: HTMLButtonElement; readonly detail: HTMLElement; readonly spec: RowSpec } | null = null;
  const close = (): void => {
    if (!open) return;
    open.row.setAttribute("aria-expanded", "false");
    open.row.classList.remove("row-open");
    open.detail.hidden = true;
    open.spec.onToggle?.(false);
    open = null;
  };
  const items = rows.map((spec, index) => {
    rowDetailSeq += 1;
    const detailId = `detalhe-${rowDetailSeq}`;
    const row = el("button", { class: `row ${gridClass}`, type: "button" }, [
      ...spec.cells.map((text) => el("span", { class: "row-cell", title: text }, [text])),
      el("span", { class: `badge badge-${spec.badge.tone}`, title: spec.badge.text }, [spec.badge.text]),
    ]);
    row.setAttribute("aria-expanded", "false");
    row.setAttribute("aria-controls", detailId);
    row.setAttribute("aria-label", spec.summary);
    const detail = el("div", { class: "row-detail", id: detailId, hidden: true }, [
      el("dl", { class: "detail-list" }, spec.details.flatMap(([term, value]) => [el("dt", {}, [term]), el("dd", {}, [value])])),
      ...(typeof spec.extra === "function" ? [] : spec.extra ?? []),
    ]);
    let extraShown = false;
    const show = (): void => {
      if (typeof spec.extra === "function" && !extraShown) {
        extraShown = true;
        detail.append(el("div", { class: "row-extra" }, spec.extra()));
      }
      row.setAttribute("aria-expanded", "true");
      row.classList.add("row-open");
      detail.hidden = false;
      open = { row, detail, spec };
    };
    row.addEventListener("click", () => {
      const wasOpen = open !== null && open.row === row;
      close();
      if (wasOpen) return;
      show();
      spec.onToggle?.(true);
    });
    if (spec.startOpen || index === openAt) show();
    return el("li", { class: "row-item" }, [row, detail]);
  });
  const list = el("ul", { class: "row-list" }, items);
  list.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !open) return;
    const row = open.row;
    close();
    row.focus();
  });
  return el("div", { class: "card row-card" }, [head, list]);
}

function pager(page: PortalPage<unknown>, go: (offset: number) => void): HTMLElement {
  const size = page.limit > 0 ? page.limit : PAGE_SIZE;
  const first = page.offset + 1;
  const last = page.offset + page.items.length;
  const prev = el("button", { class: "btn-secondary pager-btn", type: "button", disabled: page.offset === 0, onclick: () => go(Math.max(0, page.offset - size)) }, ["Anterior"]);
  const next = el("button", { class: "btn-secondary pager-btn", type: "button", disabled: last >= page.total, onclick: () => go(page.offset + size) }, ["Próxima"]);
  const refresh = el("button", { class: "btn-secondary pager-btn", type: "button", onclick: () => go(page.offset) }, ["Atualizar"]);
  return el("div", { class: "pager" }, [
    el("p", { class: "pager-info" }, [`${first}–${last} de ${page.total.toLocaleString("pt-BR")} · atualizado às ${nowLabel()}`]),
    el("div", { class: "pager-actions" }, [prev, next, refresh]),
  ]);
}

function filterChip(text: string, removeLabel: string, onRemove: () => void): HTMLElement {
  const remove = el("button", { class: "chip-remove", type: "button", onclick: onRemove }, ["✕"]);
  remove.setAttribute("aria-label", removeLabel);
  return el("div", { class: "chip" }, [el("span", { class: "chip-text" }, [text]), remove]);
}

function originChip(label: string): HTMLElement {
  return filterChip(`Aberto pelo painel: ${label}`, "Tirar o filtro e voltar ao painel", () => backToDashboard());
}

type RowsPage = {
  readonly meta: PortalQueueMeta;
  readonly lead: string;
  readonly emptyText: string;
  readonly gridClass: string;
  readonly columns: readonly string[];
  readonly rows: readonly RowSpec[];
  readonly page: PortalPage<unknown>;
  readonly fromDashboard: boolean;
  readonly go: (offset: number) => void;
};

function renderRowsPage(view: RowsPage): void {
  const content: Node[] = [screenTitle(view.meta.label)];
  if (view.fromDashboard) content.push(originChip(view.meta.label));
  content.push(el("p", { class: "screen-lead" }, [view.lead]));
  if (view.rows.length === 0) {
    const beyond = view.page.total > 0;
    content.push(
      el("div", { class: "card message" }, [
        el("p", { class: "message-body" }, [beyond ? "Esta página não tem mais itens." : view.emptyText]),
      ]),
      beyond
        ? el("button", { class: "btn-secondary", type: "button", onclick: () => view.go(0) }, ["Voltar à primeira página"])
        : el("button", { class: "btn-secondary", type: "button", onclick: () => view.go(0) }, ["Atualizar"]),
    );
  } else {
    content.push(rowList(view.gridClass, view.columns, view.rows), pager(view.page, view.go));
  }
  renderQueueScreen(`queue:${view.meta.id}`, content, true);
}

// ── Em Pátio · Liberados · Outros Destinos · Oficial de Justiça (A-6, A-7). ──────────────────────────────────────
function renderQueuePage(meta: PortalQueueMeta, offset: number, fromDashboard: boolean): void {
  const go = (nextOffset: number): void => renderQueuePage(meta, nextOffset, fromDashboard);
  loadRead(
    `queue:${meta.id}`,
    "Carregando a fila…",
    `a fila ${meta.label}`,
    () => go(offset),
    (session) => listQueue(session, meta.endpoint, { limit: PAGE_SIZE, offset }),
    (page) => renderRowsPage({
      meta,
      lead: "Veículos do órgão e das unidades vinculadas, só para consulta.",
      emptyText: "Nenhum veículo nesta fila no momento.",
      gridClass: "grid-queue",
      columns: ["Placa", "Veículo", "Entrada", "Pátio", "Situação"],
      rows: page.items.map((item) => queueRow(item, () => renderCustodyDocuments({
        processId: item.processId,
        plate: plateLabel(item.vehiclePlate),
        nav: `queue:${meta.id}`,
        backLabel: `Voltar para ${meta.label}`,
        back: () => go(offset),
      }))),
      page,
      fromDashboard,
      go,
    }),
  );
}

function documentsButton(open: () => void): HTMLButtonElement {
  return el("button", { class: "btn-secondary", type: "button", onclick: open }, ["Documentos"]);
}

function queueRow(item: PortalQueueItem, openDocuments: () => void): RowSpec {
  const plate = plateLabel(item.vehiclePlate);
  const vehicle = [item.vehicleBrand, item.vehicleModel].filter((part): part is string => !!part).join(" ") || "Não informado";
  const yard = item.yardName ?? "Não informado";
  const status = statusLabel(item.status);
  return {
    cells: [plate, vehicle, formatDate(item.enteredAt, false), yard],
    badge: { text: status, tone: "neutral" },
    summary: `${plate}, ${vehicle}, ${status}`,
    details: [
      ["Placa", plate],
      ["Marca e modelo", vehicle],
      ["Entrada no pátio", formatDate(item.enteredAt, true)],
      ["Pátio", yard],
      ["Situação", status],
    ],
    extra: () => [documentsButton(openDocuments)],
  };
}

// ── Veículos a Apresentar (A-8): prazo e situação (No prazo / Vencida, pelo servidor). ──────────────────────────
function renderPresentations(meta: PortalQueueMeta, offset: number, fromDashboard: boolean): void {
  const go = (nextOffset: number): void => renderPresentations(meta, nextOffset, fromDashboard);
  loadRead(
    `queue:${meta.id}`,
    "Carregando os veículos a apresentar…",
    "os veículos a apresentar",
    () => go(offset),
    (session) => listPresentations(session, meta.endpoint, { limit: PAGE_SIZE, offset }),
    (page) => renderRowsPage({
      meta,
      lead: "Apresentações pendentes nos processos do órgão e das unidades vinculadas.",
      emptyText: "Nenhum veículo a apresentar no momento.",
      gridClass: "grid-presentation",
      columns: ["Placa", "Prazo", "Situação"],
      rows: page.items.map((item) => presentationRow(
        item,
        page.canUploadPhotos ? () => renderRepairPhotos(meta, item, () => go(offset)) : null,
        () => renderCustodyDocuments({
          processId: item.processId!,
          plate: plateLabel(item.vehiclePlate),
          nav: `queue:${meta.id}`,
          backLabel: "Voltar aos veículos a apresentar",
          back: () => go(offset),
        }),
      )),
      page,
      fromDashboard,
      go,
    }),
  );
}

function presentationRow(item: PortalPresentationItem, openPhotos: (() => void) | null, openDocuments: () => void): RowSpec {
  const plate = plateLabel(item.vehiclePlate);
  const overdue = item.state === "OVERDUE";
  const situation = overdue ? "Vencida" : "No prazo";
  return {
    cells: [plate, formatDate(item.dueAt, false)],
    badge: { text: situation, tone: overdue ? "danger" : "ok" },
    summary: `${plate}, prazo ${formatDate(item.dueAt, false)}, ${situation}`,
    details: [
      ["Placa", plate],
      ["Prazo para apresentar", formatDate(item.dueAt, true)],
      ["Situação", overdue ? "Vencida: o prazo de apresentação já passou." : "No prazo: apresentação pendente dentro do prazo."],
    ],
    ...(item.processId
      ? { extra: () => [...(openPhotos ? [el("button", { class: "btn-primary", type: "button", onclick: openPhotos }, ["Fotos do reparo"])] : []), documentsButton(openDocuments)] }
      : {}),
  };
}

// ── FOTOS DO REPARO (B-RAP-REPARO-REAPRESENTACAO) ─────────────────────────────────────────────────────────────────
// As posições são as da etapa Reparos da vistoria (as mesmas do console do pátio). A autoridade vê cada posição, envia
// foto e vê a situação; o envio recusado mostra o motivo. Foto enviada não se apaga.
const REPAIR_POSITIONS = Array.from({ length: 18 }, (_, index) => ({
  code: `PHOTO_${String(index + 1).padStart(2, "0")}`,
  label: `Reparo ${index + 1}`,
}));

const REPAIR_UPLOAD_BLOCKED = {
  forbidden: "Sua credencial não permite enviar fotos. Fale com a empresa do pátio.",
  closed: "Esta reapresentação já foi encerrada. Não é possível enviar mais fotos.",
} as const;

type RepairFilter = "all" | "sent" | "missing";

type RepairUploadAttempt = { readonly file: File; readonly clientActionId: string; error?: string };

type RepairView = {
  readonly target: RepairTarget;
  readonly plate: string;
  readonly dueAt: string;
  readonly nav: NavKey;
  readonly back: () => void;
  photos: readonly RepairPhoto[];
  /** Arquivo e identificador do envio ficam juntos enquanto a pessoa está neste reparo. */
  readonly attempts: Map<string, RepairUploadAttempt>;
  uploading: boolean;
  /** Por que não se envia mais nada nesta tela (credencial sem permissão ou reapresentação encerrada). */
  blocked: string;
  filter: RepairFilter;
  notice: string;
};

function renderRepairPhotos(meta: PortalQueueMeta, item: PortalPresentationItem, back: () => void): void {
  const view: RepairView = {
    target: { processId: item.processId!, presentationId: item.presentationId },
    plate: plateLabel(item.vehiclePlate),
    dueAt: item.dueAt,
    nav: `queue:${meta.id}`,
    back,
    photos: [],
    attempts: new Map(),
    uploading: false,
    blocked: "",
    filter: "all",
    notice: "",
  };
  loadRepairPhotos(view);
}

function repairHeader(view: RepairView): Node[] {
  return [
    el("button", { class: "btn-secondary back-button", type: "button", onclick: () => { releasePhotoUrls(); view.back(); } }, ["Voltar aos veículos a apresentar"]),
    screenTitle("Fotos do reparo"),
    el("p", { class: "screen-lead" }, [`${view.plate} · apresentar até ${formatDate(view.dueAt, false)}`]),
  ];
}

function repairMessage(view: RepairView, title: string, body: string, retry: (() => void) | null): void {
  renderQueueScreen(view.nav, [
    ...repairHeader(view),
    el("div", { class: "card message", role: "alert" }, [el("h2", { class: "message-title" }, [title]), el("p", { class: "message-body" }, [body])]),
    ...(retry ? [el("button", { class: "btn-primary", type: "button", onclick: retry }, ["Tentar novamente"])] : []),
  ]);
}

function loadRepairPhotos(view: RepairView, openPosition = ""): void {
  const session = authoritySession;
  if (!session) {
    renderLogin();
    return;
  }
  const seq = ++viewSeq;
  releasePhotoUrls();
  const retry = (): void => loadRepairPhotos(view, openPosition);
  if (isOffline()) {
    repairMessage(view, "Você está offline", "Conecte-se à internet para ver e enviar as fotos do reparo.", retry);
    return;
  }
  renderQueueScreen(view.nav, [
    ...repairHeader(view),
    el("div", { class: "card loading", role: "status", ariaLive: "polite" }, [
      el("div", { class: "spinner", ariaHidden: "true" }),
      el("p", { class: "loading-text" }, ["Carregando as fotos do reparo…"]),
    ]),
  ]);
  void listRepairPhotos(session, view.target).then((outcome) => {
    if (seq !== viewSeq) return;
    if (outcome.kind === "ok") {
      view.photos = outcome.photos;
      view.blocked = outcome.uploadAvailability === "allowed" ? "" : REPAIR_UPLOAD_BLOCKED[outcome.uploadAvailability];
      if (view.blocked) view.attempts.clear();
      drawRepairPhotos(view, openPosition);
      return;
    }
    if (outcome.kind === "session_expired") expireSession();
    else if (outcome.kind === "notice_required") evaluateLocationGate();
    else if (outcome.kind === "not_found") repairMessage(view, "Acesso não permitido", "Só quem pediu a remoção deste veículo vê e envia as fotos do reparo.", null);
    else if (outcome.kind === "rate_limited") repairMessage(view, "Muitas consultas", "Muitas consultas em pouco tempo. Aguarde alguns minutos e tente novamente.", retry);
    else repairMessage(view, "Não foi possível carregar", "Não foi possível carregar as fotos do reparo. Confira a conexão e tente de novo.", retry);
  });
}

function drawRepairPhotos(view: RepairView, openPosition = ""): void {
  const byPosition = (code: string): readonly RepairPhoto[] => view.photos.filter((photo) => photo.position === code);
  // Uma posição só conta como "com foto" (entregue) com ao menos uma foto ACEITA; a recusada (invalidated)
  // não é entrega — o contador não a conta, até que uma foto aceita exista na posição.
  const delivered = (code: string): boolean => byPosition(code).some((photo) => photo.status !== "invalidated");
  const sent = REPAIR_POSITIONS.filter((position) => delivered(position.code));
  const missing = REPAIR_POSITIONS.filter((position) => !delivered(position.code));
  const block = (filter: RepairFilter, label: string, count: number, unit: string): HTMLButtonElement => {
    const card = el("button", {
      class: view.filter === filter ? "dash-card dash-card-active" : "dash-card",
      type: "button",
      onclick: () => {
        view.filter = view.filter === filter ? "all" : filter;
        drawRepairPhotos(view);
      },
    }, [el("span", { class: "dash-card-label" }, [label]), el("span", { class: "dash-card-count" }, [String(count)]), el("span", { class: "dash-card-unit" }, [unit])]);
    card.setAttribute("aria-pressed", view.filter === filter ? "true" : "false");
    card.setAttribute("aria-label", `${label}: ${count} ${unit}`);
    return card;
  };
  const shown = view.filter === "sent" ? sent : view.filter === "missing" ? missing : REPAIR_POSITIONS;
  const rows = shown.map((position) => repairRow(view, position, byPosition(position.code)));
  const content: Node[] = [...repairHeader(view)];
  if (view.notice) content.push(el("p", { class: "form-success", role: "status" }, [view.notice]));
  if (view.blocked) content.push(el("div", { class: "gate-notice", role: "alert" }, [el("p", { class: "gate-notice-body" }, [view.blocked])]));
  content.push(
    el("div", { class: "dash-grid" }, [
      block("sent", "Com foto", sent.length, sent.length === 1 ? "posição" : "posições"),
      block("missing", "Sem foto", missing.length, missing.length === 1 ? "posição" : "posições"),
    ]),
  );
  if (view.filter !== "all") {
    const remove = el("button", { class: "chip-remove", type: "button", onclick: () => { view.filter = "all"; drawRepairPhotos(view); } }, ["✕"]);
    remove.setAttribute("aria-label", "Tirar o filtro");
    content.push(el("div", { class: "chip" }, [el("span", { class: "chip-text" }, [view.filter === "sent" ? "Só com foto" : "Só sem foto"]), remove]));
  }
  if (view.photos.length === 0) {
    content.push(el("p", { class: "screen-lead" }, [view.blocked ? "Nenhuma foto enviada." : "Nenhuma foto enviada ainda. Toque numa posição para enviar a primeira."]));
  }
  content.push(
    rows.length === 0
      ? el("div", { class: "card message" }, [el("p", { class: "message-body" }, ["Nenhuma posição neste filtro."])])
      : rowList("grid-presentation", ["Posição", "Enviada em", "Situação"], rows, shown.findIndex((position) => position.code === openPosition)),
  );
  renderQueueScreen(view.nav, content);
}

function repairRow(view: RepairView, position: { readonly code: string; readonly label: string }, photos: readonly RepairPhoto[]): RowSpec {
  const last = photos[photos.length - 1];
  // Motivo gravado (foto recusada depois do aceite) vem do servidor na última foto; o Map local cobre só a
  // recusa do envio corrente, que ainda não foi persistida.
  const refused = view.attempts.get(position.code)?.error;
  const invalidated = last?.status === "invalidated";
  const reason = refused ?? (invalidated ? last.rejectionReason : null);
  const rejected = Boolean(refused || invalidated);
  const storedCount = photos.filter((photo) => photo.status !== "invalidated").length;
  const situation = rejected ? "Recusada" : storedCount > 0 ? "Enviada" : "Sem foto";
  const sentAt = last ? formatDate(last.capturedAt, false) : "—";
  return {
    cells: [position.label, sentAt],
    badge: { text: situation, tone: rejected ? "danger" : storedCount > 0 ? "ok" : "neutral" },
    summary: `${position.label}, ${situation}`,
    details: [
      ["Posição", position.label],
      ["Situação", rejected ? "O último envio foi recusado." : storedCount > 0 ? `${storedCount} ${storedCount === 1 ? "foto enviada" : "fotos enviadas"}.` : "Nenhuma foto enviada."],
      ...(last ? [["Última foto", formatDate(last.capturedAt, true)] as const] : []),
      ...(reason ? [["Motivo", reason] as const] : []),
    ],
    extra: () => [
      ...(view.blocked ? [] : repairUpload(view, position)),
      ...(photos.length ? [el("div", { class: "repair-photo-strip", tabIndex: 0, role: "region", ariaLabel: `Fotos de ${position.label}` },
        photos.map((photo, index) => repairThumb(view, photo, `${position.label}, foto ${index + 1}`)).reverse())] : []),
    ],
  };
}

// ── DOCUMENTOS DA CUSTÓDIA (B-LEG-M02-07A) ────────────────────────────────────────────────────────────────────────
// Mesmas peças das fotos do reparo: voltar, título, estados (carregando, vazio, erro, acesso não permitido e sem
// internet), lista de linha única com um detalhe por vez e o envio embaixo.
const CUSTODY_TYPES: readonly (readonly [string, string])[] = [
  ["trv", "Guia de recolhimento (TRV)"],
  ["crlv", "CRLV do veículo"],
  ["oficio", "Ofício"],
  ["procuracao", "Procuração"],
  ["mandado", "Mandado"],
];

type CustodyView = {
  readonly processId: string;
  readonly plate: string;
  readonly nav: NavKey;
  readonly backLabel: string;
  readonly back: () => void;
  /** Número do envio de cada arquivo escolhido: reenviar o mesmo arquivo não cria documento em dobro. */
  attempts?: WeakMap<File, string>;
  notice?: string;
};

function custodyTypeLabel(type: string): string {
  return CUSTODY_TYPES.find(([key]) => key === type)?.[1] ?? "Outro documento";
}

function fileSizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`
    : `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("pt-BR")} KB`;
}

function custodyHeader(view: CustodyView): Node[] {
  return [
    el("button", { class: "btn-secondary back-button", type: "button", onclick: () => { releasePhotoUrls(); view.back(); } }, [view.backLabel]),
    screenTitle("Documentos do veículo"),
    el("p", { class: "screen-lead" }, [view.plate]),
  ];
}

function custodyMessage(view: CustodyView, title: string, body: string, retry: (() => void) | null): void {
  renderQueueScreen(view.nav, [
    ...custodyHeader(view),
    el("div", { class: "card message", role: "alert" }, [el("h2", { class: "message-title" }, [title]), el("p", { class: "message-body" }, [body])]),
    ...(retry ? [el("button", { class: "btn-primary", type: "button", onclick: retry }, ["Tentar novamente"])] : []),
  ]);
}

function custodyDenied(view: CustodyView): void {
  custodyMessage(view, "Acesso não permitido", "Só quem pediu a remoção deste veículo vê e envia os documentos dele.", null);
}

function renderCustodyDocuments(view: CustodyView): void {
  const session = authoritySession;
  if (!session) {
    renderLogin();
    return;
  }
  view.attempts ??= new WeakMap();
  const seq = ++viewSeq;
  releasePhotoUrls();
  const retry = (): void => renderCustodyDocuments(view);
  if (isOffline()) {
    custodyMessage(view, "Você está offline", "Conecte-se à internet para ver e enviar os documentos.", retry);
    return;
  }
  renderQueueScreen(view.nav, [
    ...custodyHeader(view),
    el("div", { class: "card loading", role: "status", ariaLive: "polite" }, [
      el("div", { class: "spinner", ariaHidden: "true" }),
      el("p", { class: "loading-text" }, ["Carregando os documentos…"]),
    ]),
  ]);
  void listCustodyDocuments(session, view.processId).then((outcome) => {
    if (seq !== viewSeq) return;
    if (outcome.kind === "ok") drawCustodyDocuments(view, outcome.value);
    else if (outcome.kind === "session_expired") expireSession();
    else if (outcome.kind === "notice_required") evaluateLocationGate();
    else if (outcome.kind === "not_found") custodyDenied(view);
    else if (outcome.kind === "rate_limited") custodyMessage(view, "Muitas consultas", "Muitas consultas em pouco tempo. Aguarde alguns minutos e tente novamente.", retry);
    else custodyMessage(view, "Não foi possível carregar", "Não foi possível carregar os documentos. Confira a conexão e tente de novo.", retry);
  });
}

function drawCustodyDocuments(view: CustodyView, documents: readonly CustodyDocument[]): void {
  const content: Node[] = [...custodyHeader(view)];
  if (view.notice) content.push(el("p", { class: "form-success", role: "status" }, [view.notice]));
  view.notice = "";
  content.push(
    documents.length === 0
      ? el("div", { class: "card message" }, [el("p", { class: "message-body" }, ["Nenhum documento enviado ainda."])])
      : rowList("grid-documents", ["Documento", "Enviado em", "Situação"], documents.map((item) => custodyRow(view, item))),
    custodyUpload(view),
  );
  renderQueueScreen(view.nav, content, true);
}

function custodyRow(view: CustodyView, item: CustodyDocument): RowSpec {
  const type = custodyTypeLabel(item.documentType);
  const stored = item.status === "stored";
  const situation = stored ? "Guardado" : "Indisponível";
  return {
    cells: [type, formatDate(item.uploadedAt, false)],
    badge: { text: situation, tone: stored ? "ok" : "neutral" },
    summary: `${type}, ${situation}`,
    details: [
      ["Tipo", type],
      ["Descrição", item.name],
      ["Arquivo", `${item.fileName} · ${fileSizeLabel(item.sizeBytes)}`],
      ["Enviado em", formatDate(item.uploadedAt, true)],
      ["Situação", stored ? "Guardado e disponível para abrir." : "Ainda não disponível para abrir."],
    ],
    ...(stored ? { extra: () => custodyDownload(view, item) } : {}),
  };
}

function custodyDownload(view: CustodyView, item: CustodyDocument): Node[] {
  const error = el("p", { class: "form-error", role: "alert" });
  const button = el("button", { class: "btn-secondary", type: "button" }, ["Baixar"]);
  button.addEventListener("click", () => {
    const session = authoritySession;
    if (!session) {
      renderLogin();
      return;
    }
    if (button.disabled) return;
    if (isOffline()) {
      error.textContent = "Você está sem internet. Conecte-se e toque em Baixar de novo.";
      return;
    }
    error.textContent = "";
    button.disabled = true;
    button.textContent = "Baixando…";
    const seq = viewSeq;
    void downloadCustodyDocument(session, view.processId, item.id).then((outcome) => {
      if (seq !== viewSeq) return;
      button.disabled = false;
      button.textContent = "Baixar";
      if (outcome.kind === "ok") {
        const url = URL.createObjectURL(outcome.value);
        photoUrls.push(url);
        el("a", { href: url, download: item.fileName }).click();
        return;
      }
      if (outcome.kind === "session_expired") return expireSession();
      if (outcome.kind === "notice_required") return evaluateLocationGate();
      error.textContent = outcome.kind === "not_found" ? "Este documento não está mais disponível." : "Não foi possível baixar o documento. Tente de novo.";
    });
  });
  return [button, error];
}

function custodyUpload(view: CustodyView): HTMLElement {
  const type = el("select", { class: "field-input", id: "documento-tipo" }, [el("option", { value: "" }, ["Escolha o tipo"]), ...CUSTODY_TYPES.map(([key, label]) => el("option", { value: key }, [label]))]);
  type.value = "";
  const description = el("input", { class: "field-input", id: "documento-descricao", type: "text", maxLength: 200, placeholder: "Número ou assunto" });
  const file = el("input", { class: "field-input", id: "documento-arquivo", type: "file", accept: "application/pdf,image/jpeg,image/png,image/webp" });
  const error = el("p", { class: "form-error", role: "alert" });
  const send = el("button", { class: "btn-primary", type: "button" }, ["Enviar documento"]);
  send.addEventListener("click", () => {
    const session = authoritySession;
    if (!session) {
      renderLogin();
      return;
    }
    if (send.disabled) return;
    const chosen = file.files?.[0];
    if (!type.value || !chosen) {
      error.textContent = !type.value ? "Escolha o tipo do documento." : "Escolha o arquivo antes de enviar.";
      return;
    }
    if (isOffline()) {
      error.textContent = "Você está sem internet. Conecte-se e toque em Enviar documento de novo.";
      return;
    }
    const clientActionId = view.attempts!.get(chosen) ?? crypto.randomUUID();
    view.attempts!.set(chosen, clientActionId);
    error.textContent = "";
    send.disabled = true;
    send.textContent = "Enviando…";
    const seq = viewSeq;
    void uploadCustodyDocument(session, view.processId, { documentType: type.value, description: description.value.trim(), clientActionId, file: chosen }).then((outcome) => {
      if (seq !== viewSeq) return;
      if (outcome.kind === "created" || outcome.kind === "already_uploaded") {
        view.notice = outcome.kind === "created" ? "Documento enviado." : "Este documento já tinha sido enviado.";
        renderCustodyDocuments(view);
        return;
      }
      if (outcome.kind === "session_expired") return expireSession();
      if (outcome.kind === "notice_required") return evaluateLocationGate();
      if (outcome.kind === "not_found") return custodyDenied(view);
      send.disabled = false;
      send.textContent = "Enviar documento";
      error.textContent = "message" in outcome ? outcome.message : "";
    });
  });
  return el("div", { class: "card form" }, [
    el("h2", { class: "message-title" }, ["Enviar documento"]),
    el("label", { class: "field-label", htmlFor: "documento-tipo" }, ["Tipo do documento"]),
    type,
    el("label", { class: "field-label", htmlFor: "documento-descricao" }, ["Descrição (opcional)"]),
    description,
    el("label", { class: "field-label", htmlFor: "documento-arquivo" }, ["Arquivo (PDF ou foto)"]),
    file,
    error,
    send,
  ]);
}

// ── MEUS CHAMADOS (B-LEG-M10-02b) ────────────────────────────────────────────────────────────────────────────────
// As remoções pedidas pelo órgão e pelas unidades vinculadas. Mesmas peças das filas: blocos que filtram, linha de uma linha
// e um detalhe por vez. No detalhe, a linha do tempo do guincho e a confirmação de que ele chegou. A situação, a previsão
// e quem pode confirmar vêm do servidor; a tela não calcula nada disso.
const CALLS_REFRESH_MS = 60_000;
let callsTimer: ReturnType<typeof setTimeout> | undefined; // uma atualização sozinha por vez

const CALL_BLOCKS: readonly { readonly situation: PortalCallSituation; readonly label: string; readonly empty: string }[] = [
  { situation: "waiting", label: "Aguardando guincho", empty: "Nenhum chamado aguardando guincho." },
  { situation: "on_the_way", label: "A caminho", empty: "Nenhum guincho a caminho." },
  { situation: "arrived", label: "No local", empty: "Nenhum guincho no local." },
  { situation: "closed", label: "Encerrados", empty: "Nenhum chamado encerrado." },
];

const CALL_EVENTS: Readonly<Record<string, string>> = {
  assigned: "Guincho designado",
  reassigned: "Guincho trocado",
  accepted: "Motorista aceitou",
  on_route: "Guincho a caminho",
  arrived: "Motorista informou a chegada",
  in_service: "Remoção em andamento",
  completed: "Remoção concluída",
  cancelled: "Designação cancelada",
  failed: "Atendimento interrompido",
};

type CallsView = {
  readonly situation: PortalCallSituation | null;
  readonly offset: number;
  readonly openCall?: string | null;
  readonly notice?: string;
  readonly quiet?: boolean; // atualização sozinha: não tira o foco de onde a pessoa está
};

function renderRemovalCalls(view: CallsView = { situation: null, offset: 0 }): void {
  loadRead(
    "calls",
    "Carregando os chamados…",
    "os chamados do órgão",
    () => renderRemovalCalls(view),
    (session) => listRemovalCalls(session, { limit: PAGE_SIZE, offset: view.offset }, view.situation),
    (page) => renderCallsPage(view, page),
  );
}

function callSituation(call: PortalCall): { readonly short: string; readonly text: string; readonly tone: RowTone } {
  if (call.cancelled) return { short: "Encerrado", text: "Encerrado pelo pátio", tone: "danger" };
  if (call.situation === "closed") return { short: "Concluído", text: "Remoção concluída", tone: "ok" };
  if (call.situation === "arrived") return { short: "No local", text: "Guincho no local", tone: "ok" };
  if (call.situation === "on_the_way") return { short: "A caminho", text: "Guincho a caminho", tone: "neutral" };
  return { short: "Aguardando", text: "Aguardando guincho", tone: "neutral" };
}

function etaText(call: PortalCall): string {
  if (call.situation !== "on_the_way" || call.etaMinutes === null) return "—";
  return call.etaMinutes === 0 ? "Agora" : `${call.etaMinutes} min`;
}

function renderCallsPage(view: CallsView, page: PortalCallsPage): void {
  const seq = ++viewSeq; // o que a tela anterior ainda tinha em voo é descartado
  stopTracking();
  const loadedAt = nowLabel();
  let openCall = view.openCall ?? null;
  const go = (next: Partial<CallsView>): void => renderRemovalCalls({ situation: view.situation, offset: view.offset, openCall, ...next });
  const block = CALL_BLOCKS.find((item) => item.situation === view.situation);

  const status = el("p", { class: "calls-status", role: "status" }, view.notice ? [view.notice] : []);
  const refresh = (quiet: boolean): void => {
    if (!authoritySession || seq !== viewSeq) return;
    const staleNotice = (): void => {
      status.className = "calls-status calls-status-stale";
      status.textContent = `Não foi possível atualizar. Estes dados são das ${loadedAt}.`;
      schedule();
    };
    if (isOffline()) {
      staleNotice();
      return;
    }
    void listRemovalCalls(authoritySession, { limit: PAGE_SIZE, offset: view.offset }, view.situation).then((outcome) => {
      if (seq !== viewSeq) return;
      if (root?.querySelector(".authority-arrival-modal")) schedule(); // com o quadro aberto a lista espera
      else if (outcome.kind === "ok") renderCallsPage({ situation: view.situation, offset: view.offset, openCall, quiet }, outcome.value);
      else if (outcome.kind === "session_expired") expireSession();
      else if (outcome.kind === "notice_required") evaluateLocationGate();
      else staleNotice();
    });
  };
  const schedule = (): void => {
    clearTimeout(callsTimer);
    callsTimer = setTimeout(() => refresh(true), CALLS_REFRESH_MS);
  };

  const blocks = CALL_BLOCKS.map((item) => {
    const active = item.situation === view.situation;
    const total = page.summary[item.situation].toLocaleString("pt-BR");
    const button = el("button", {
      class: active ? "dash-card call-block call-block-active" : "dash-card call-block",
      type: "button",
      onclick: () => go({ situation: active ? null : item.situation, offset: 0, openCall: null }),
    }, [el("span", { class: "dash-card-label" }, [item.label]), el("span", { class: "dash-card-count" }, [total])]);
    button.setAttribute("aria-pressed", String(active));
    button.setAttribute("aria-label", `${item.label}: ${total}. ${active ? "Tirar o filtro." : "Filtrar a lista."}`);
    return button;
  });

  const content: Node[] = [
    screenTitle("Meus chamados"),
    el("p", { class: "screen-lead" }, ["Remoções pedidas pelo órgão e pelas unidades vinculadas. Toque na linha para acompanhar o guincho."]),
    el("div", { class: "dash-grid" }, blocks),
    status,
  ];
  if (block) content.push(filterChip(`Filtro: ${block.label}`, "Tirar o filtro", () => go({ situation: null, offset: 0, openCall: null })));
  if (page.items.length === 0) {
    const beyond = page.total > 0;
    content.push(
      el("div", { class: "card message" }, [
        el("p", { class: "message-body" }, [beyond ? "Esta página não tem mais itens." : block?.empty ?? "Nenhuma remoção pedida até agora."]),
      ]),
      beyond
        ? el("button", { class: "btn-secondary", type: "button", onclick: () => go({ offset: 0 }) }, ["Voltar à primeira página"])
        : el("button", { class: "btn-secondary", type: "button", onclick: () => refresh(false) }, ["Atualizar"]),
    );
  } else {
    const rows = page.items.map((call) => {
      const tracking = trackingBlock(call, seq);
      const row = callRow(call, call.callId === openCall, (open) => {
        openCall = open ? call.callId : openCall === call.callId ? null : openCall;
        if (open) tracking?.start();
        else stopTracking();
      }, (notice) => go({ openCall: call.callId, notice }), tracking?.node);
      if (call.callId === openCall) tracking?.start();
      return row;
    });
    content.push(
      rowList("grid-calls", ["Placa", "Pedido", "Previsão", "Situação"], rows),
      pager(page, (offset) => (offset === page.offset ? refresh(false) : go({ offset, openCall: null }))),
    );
  }
  const focused = view.quiet ? document.activeElement?.getAttribute("aria-label") : null;
  const scroll = view.quiet ? window.scrollY : 0;
  renderQueueScreen("calls", content, !view.quiet);
  if (view.quiet) {
    if (focused) [...(root?.querySelectorAll<HTMLElement>("button") ?? [])].find((button) => button.getAttribute("aria-label") === focused)?.focus();
    window.scrollTo(0, scroll);
  }
  schedule();
}

// ── ACOMPANHAR O GUINCHO (B-J5 F3) ──────────────────────────────────────────────────────────────────────────────
// Só o chamado aberto na lista consulta, a cada 30 s. Posição só enquanto o guincho está a caminho (regra do servidor); quando
// o servidor diz que acabou, a consulta para. Fechar a linha, trocar de tela ou sair também param. Sem mapa: a tela mostra
// situação, motorista, guincho, pátio, distância em linha reta, minutos estimados e o horário da posição.
const TRACKING_REFRESH_MS = 30_000;
const TRACKING_STATUS: Readonly<Record<string, string>> = {
  under_review: "Pedido recebido, em análise",
  awaiting_tow: "Pedido aceito, aguardando o guincho",
  assigned: "Guincho designado",
  accepted: "Guincho confirmado",
  on_route: "Guincho a caminho",
  arrived: "Guincho no local",
  in_service: "Guincho em atendimento",
  completed: "Atendimento concluído",
  cancelled: "Atendimento cancelado",
  failed: "Atendimento não concluído",
  reassigned: "Guincho trocado",
};
let trackingTimer: ReturnType<typeof setTimeout> | undefined;
let trackingRun = 0;
// A última leitura de cada chamado desta sessão: a lista se redesenha sozinha e o detalhe não pisca nem perde o que já tinha.
const trackingSeen = new Map<string, { readonly view: TrackingView; readonly at: string }>();

function stopTracking(): void {
  trackingRun += 1;
  if (trackingTimer !== undefined) clearTimeout(trackingTimer);
  trackingTimer = undefined;
}

function forgetTracking(): void {
  stopTracking();
  trackingSeen.clear();
}

function trackingFacts(view: TrackingView): (readonly [string, string])[] {
  const facts: (readonly [string, string])[] = [["Acompanhamento", TRACKING_STATUS[view.status] ?? "Situação atualizada"]];
  if (view.kind === "status_only" || view.status === "under_review" || view.status === "awaiting_tow") return facts;
  if (view.driverLabel) facts.push(["Motorista", view.driverLabel]);
  if (view.towVehicleLabel) facts.push(["Guincho", view.towVehicleLabel]);
  if (view.yardLabel) facts.push(["Pátio de destino", view.yardLabel]);
  if (view.status !== "on_route" || view.terminal) return facts;
  if (!view.hasPosition) {
    facts.push(["Posição", "Posição indisponível"]);
    return facts;
  }
  facts.push(["Distância até o pátio", view.distanceLabel ?? "Indisponível"]);
  facts.push(["Tempo até o pátio", view.durationLabel ?? "Indisponível"]);
  facts.push(["Posição enviada em", formatDate(view.capturedAt, true)]);
  return facts;
}

/** Só o chamado em aberto e com guincho a caminho tem o bloco; o resto já diz tudo na linha. */
function trackingBlock(call: PortalCall, seq: number): { readonly node: HTMLElement; readonly start: () => void } | null {
  if (call.cancelled || (call.situation !== "waiting" && call.situation !== "on_the_way")) return null;
  const facts = el("dl", { class: "detail-list" });
  const note = el("p", { class: "calls-status", role: "status" });
  const node = el("section", { class: "call-tracking", ariaLabel: "Acompanhar o guincho" }, [
    el("h2", { class: "call-steps-title" }, ["Acompanhar o guincho"]),
    facts,
    note,
  ]);
  const show = (view: TrackingView): void => {
    facts.replaceChildren(...trackingFacts(view).flatMap(([term, value]) => [el("dt", {}, [term]), el("dd", {}, [value])]));
    if (view.kind === "full" && view.status === "on_route" && !view.terminal && view.isStale) {
      note.className = "calls-status calls-status-stale";
      note.textContent = "Posição sem atualização há mais de 15 minutos.";
    } else {
      note.className = "calls-status";
      note.textContent = view.terminal ? "O acompanhamento terminou." : "";
    }
  };
  const warn = (text: string): void => {
    note.className = "calls-status calls-status-stale";
    note.textContent = text;
  };
  const load = (run: number): void => {
    if (!authoritySession || seq !== viewSeq || run !== trackingRun) return;
    clearTimeout(trackingTimer);
    const next = (): void => {
      trackingTimer = setTimeout(() => load(run), TRACKING_REFRESH_MS);
    };
    const seen = trackingSeen.get(call.callId);
    const since = seen ? ` Estes dados são das ${seen.at}.` : "";
    if (isOffline()) {
      warn(`Você está offline.${since}`);
      next();
      return;
    }
    if (!seen) note.textContent = "Consultando o guincho…";
    void getRemovalTracking(authoritySession, call.callId).then((outcome) => {
      if (seq !== viewSeq || run !== trackingRun) return; // resposta de outra tela, outra linha ou outra pessoa
      if (outcome.kind === "session_expired") return expireSession();
      if (outcome.kind === "notice_required") return evaluateLocationGate();
      if (outcome.kind === "unavailable") {
        trackingSeen.delete(call.callId);
        facts.replaceChildren();
        note.className = "calls-status";
        note.textContent = "Acompanhamento não disponível para a sua credencial.";
        return;
      }
      if (outcome.kind !== "ok") {
        warn(outcome.kind === "rate_limited" ? `Muitas consultas em pouco tempo.${since}` : `Não foi possível consultar o guincho.${since}`);
        next();
        return;
      }
      trackingSeen.set(call.callId, { view: outcome.value, at: nowLabel() });
      show(outcome.value);
      if (!outcome.value.terminal) next();
    });
  };
  return {
    node,
    start: () => {
      stopTracking();
      const seen = trackingSeen.get(call.callId);
      if (seen) show(seen.view);
      if (seen?.view.terminal) return;
      load(trackingRun);
    },
  };
}

function callRow(call: PortalCall, startOpen: boolean, onToggle: (open: boolean) => void, onConfirmed: (notice?: string) => void, tracking?: HTMLElement): RowSpec {
  const plate = plateLabel(call.plate);
  const situation = callSituation(call);
  const eta = etaText(call);
  const extra: Node[] = tracking ? [tracking] : [];
  if (call.timeline.length > 0) {
    extra.push(
      el("h2", { class: "call-steps-title" }, ["Andamento"]),
      el("ol", { class: "call-steps" }, call.timeline.map((event) => el("li", { class: "call-step" }, [
        el("span", {}, [CALL_EVENTS[event.status] ?? "Situação atualizada"]),
        el("time", { dateTime: event.occurredAt }, [formatDate(event.occurredAt, true)]),
      ]))),
    );
  }
  if (call.canConfirm) {
    const confirm = el("button", { class: "btn-primary", type: "button" }, ["Confirmar chegada do guincho"]);
    confirm.addEventListener("click", () => openArrivalModal(call, confirm, onConfirmed));
    extra.push(confirm);
  }
  return {
    cells: [plate, shortMoment(call.requestedAt), eta],
    badge: { text: situation.short, tone: situation.tone },
    summary: `${plate}, pedido em ${formatDate(call.requestedAt, true)}, ${situation.text}${eta === "—" ? "" : `, previsão ${eta}`}`,
    details: [
      ["Situação", situation.text],
      ["Pedido em", formatDate(call.requestedAt, true)],
      ["Previsão de chegada", etaDetail(call)],
      ["Chegada informada", formatDate(call.driverArrivedAt, true)],
      ["Confirmada pelo órgão", call.confirmedAt ? formatDate(call.confirmedAt, true) : "Ainda não"],
    ],
    extra,
    startOpen,
    onToggle,
  };
}

function shortMoment(iso: string): string {
  return formatDate(iso, true).replace(/\/\d{4},?/, "");
}

function etaDetail(call: PortalCall): string {
  const eta = etaText(call);
  return eta === "—" || !call.estimatedArrivalAt ? "Não informada" : `${eta} · ${formatDate(call.estimatedArrivalAt, true)}`;
}

const ARRIVAL_REFUSALS = {
  closed: "Este chamado foi encerrado pelo pátio. Não há chegada a confirmar.",
  no_truck: "Este chamado ainda não tem guincho designado.",
  unavailable: "Este chamado não está mais disponível para a sua credencial.",
} as const;

// Quadro em paisagem: os dados em colunas e os botões sempre à vista. Só a resposta do servidor vira sucesso; o erro mantém
// o quadro aberto. Enquanto envia, nada fecha nem reenvia.
function openArrivalModal(call: PortalCall, opener: HTMLElement, onDone: (notice?: string) => void): void {
  if (!root || !authoritySession) return;
  const session = authoritySession;
  const seq = viewSeq;
  let sending = false;
  let refused = false;
  const error = el("p", { class: "form-error", role: "alert" });
  const back = el("button", { class: "btn-secondary", type: "button" }, ["Voltar"]);
  const confirm = el("button", { class: "btn-primary", type: "button" }, ["Confirmar chegada"]);
  const facts: readonly (readonly [string, string])[] = [
    ["Placa", plateLabel(call.plate)],
    ["Pedido em", formatDate(call.requestedAt, true)],
    ["Situação", callSituation(call).text],
    ["Previsão de chegada", etaDetail(call)],
  ];
  const dialog = el("div", { class: "modal modal--landscape authority-arrival-modal", role: "dialog" }, [
    el("h2", { class: "modal-title", id: "chegada-titulo" }, ["O guincho chegou?"]),
    el("div", { class: "modal-body" }, [
      el("dl", { class: "modal-facts" }, facts.map(([term, value]) => el("div", {}, [el("dt", {}, [term]), el("dd", {}, [value])]))),
      el("p", { class: "modal-text" }, ["Confirme depois de ver o guincho no local. A confirmação grava a sua credencial e a hora, e não pode ser desfeita."]),
      error,
    ]),
    el("div", { class: "modal-footer" }, [back, confirm]),
  ]);
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "chegada-titulo");
  const overlay = el("div", { class: "modal-overlay" }, [dialog]);
  const close = (): void => {
    if (sending) return;
    overlay.remove();
    if (refused) onDone(); // o chamado mudou no servidor: a lista é lida de novo
    else opener.focus();
  };
  const setSending = (value: boolean): void => {
    sending = value;
    back.disabled = value;
    confirm.disabled = value;
    confirm.textContent = value ? "Confirmando…" : "Confirmar chegada";
  };
  back.addEventListener("click", close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
    if (event.key !== "Tab") return;
    event.preventDefault(); // o foco não sai do quadro
    (document.activeElement === back && !confirm.hidden ? confirm : back).focus();
  });
  confirm.addEventListener("click", () => {
    if (sending) return;
    if (isOffline()) {
      error.textContent = "Você está offline. Conecte-se para confirmar a chegada.";
      return;
    }
    error.textContent = "";
    setSending(true);
    void confirmRemovalArrival(session, call.callId).then((outcome) => {
      if (seq !== viewSeq) return;
      setSending(false);
      if (outcome.kind === "confirmed") {
        overlay.remove();
        const when = formatDate(outcome.confirmedAt, true);
        onDone(outcome.alreadyConfirmed ? `A chegada já estava confirmada desde ${when}.` : `Chegada confirmada em ${when}.`);
        return;
      }
      if (outcome.kind === "session_expired") {
        expireSession();
        return;
      }
      if (outcome.kind === "notice_required") {
        evaluateLocationGate();
        return;
      }
      if (outcome.kind === "refused") {
        refused = true;
        confirm.hidden = true;
        error.textContent = ARRIVAL_REFUSALS[outcome.reason];
        back.focus();
        return;
      }
      error.textContent = outcome.kind === "rate_limited"
        ? "Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente."
        : "Não foi possível confirmar agora. Tente de novo: a chegada só é gravada uma vez.";
      confirm.focus();
    });
  });
  root.append(overlay);
  confirm.focus();
}

// ── PRESTAÇÃO MENSAL (B-LEG-M13-05) ───────────────────────────────────────────────────────────────────────────
// Mesmo recorte na grade, nos quatro totais e na planilha. O servidor aplica as unidades da credencial; dados pessoais
// não saem para o portal e os grupos ainda sem classificação vêm vazios, os dois sinalizados na tela.
const MONTHLY_PAGE_SIZE = 20;
const MONTHLY_PERSONAL = "Não exibido no portal";

function currentMonth(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
}

function renderMonthly(query: MonthlyQuery = { month: currentMonth(), dateMode: "both" }, offset = 0): void {
  const go = (next: MonthlyQuery, nextOffset = 0): void => renderMonthly(next, nextOffset);
  loadRead(
    "monthly",
    "Carregando a prestação mensal…",
    "a prestação mensal",
    () => go(query, offset),
    (session) => getMonthly(session, query, { limit: MONTHLY_PAGE_SIZE, offset }),
    (page) => renderMonthlyPage(query, page, go),
  );
}

function monthlyControls(query: MonthlyQuery, go: (next: MonthlyQuery) => void): HTMLElement {
  const month = el("input", { class: "field-input", id: "monthly-month", type: "month", value: query.month, max: currentMonth() });
  month.addEventListener("change", () => { if (month.value) go({ ...query, month: month.value }); });
  const pick = (id: string, options: readonly (readonly [string, string])[], value: string, onPick: (value: string) => void): HTMLSelectElement => {
    const select = el("select", { class: "field-input", id }, options.map(([key, label]) => el("option", { value: key }, [label])));
    select.value = value;
    select.addEventListener("change", () => onPick(select.value));
    return select;
  };
  const agreement = query.previousAgreement === undefined ? "" : query.previousAgreement ? "sim" : "nao";
  return el("div", { class: "card form" }, [
    el("label", { class: "field-label", htmlFor: "monthly-month" }, ["Competência"]),
    month,
    el("label", { class: "field-label", htmlFor: "monthly-mode" }, ["Data considerada"]),
    pick("monthly-mode", [["both", "Entrada ou saída"], ["entry", "Pela entrada"], ["exit", "Pela saída"]], query.dateMode, (value) => go({ ...query, dateMode: value as MonthlyMode })),
    el("label", { class: "field-label", htmlFor: "monthly-agreement" }, ["Convênio anterior"]),
    pick("monthly-agreement", [["", "Todos os veículos"], ["sim", "Só do convênio anterior"], ["nao", "Sem o convênio anterior"]], agreement, (value) => go({ ...query, previousAgreement: value === "" ? undefined : value === "sim" })),
  ]);
}

function monthlyExportButton(query: MonthlyQuery): HTMLElement {
  const note = el("p", { class: "form-error", role: "alert" });
  const button = el("button", { class: "btn-primary", type: "button" }, ["Baixar planilha"]);
  button.addEventListener("click", () => {
    const session = authoritySession;
    if (!session || button.disabled) return;
    if (isOffline()) { note.textContent = "Você está sem internet. Conecte-se para baixar."; return; }
    const seq = viewSeq;
    button.disabled = true;
    button.textContent = "Preparando a planilha…";
    note.textContent = "";
    void downloadMonthly(session, query).then((outcome) => {
      // Saiu da tela (ou da sessão) durante o preparo: o arquivo não é entregue.
      if (seq !== viewSeq || session !== authoritySession) return;
      if (outcome.kind === "session_expired") return expireSession();
      button.disabled = false;
      button.textContent = "Baixar planilha";
      if (outcome.kind !== "ok") {
        note.textContent = outcome.kind === "rate_limited" ? "Muitas consultas em pouco tempo. Aguarde alguns minutos." : "Não foi possível gerar a planilha. Tente de novo.";
        return;
      }
      const url = URL.createObjectURL(outcome.value);
      const link = el("a", { href: url, download: `prestacao-${query.month}.xlsx` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    });
  });
  return el("div", { class: "form" }, [button, note]);
}

function monthlyRow(row: MonthlyRow): RowSpec {
  const text = (key: string) => row[key] ?? "—";
  const plate = plateLabel(row.plate ?? null);
  const vehicle = [row.make, row.model].filter(Boolean).join(" ") || "Não informado";
  const raw = row.vehicleStatus ?? "";
  // O acervo manda a situação escrita; só o código do ERP passa pela tabela.
  const status = raw && !/^[A-Z_]+$/.test(raw) ? raw : statusLabel(raw);
  return {
    // Ano com dois dígitos: a data inteira cabe na linha do celular; o detalhe traz por extenso.
    cells: [plate, vehicle, text("entryDate").replace(/\/20(\d\d)$/, "/$1"), text("receivedAmount")],
    badge: { text: status, tone: "neutral" },
    summary: `${plate}, ${vehicle}, ${status}`,
    details: [
      ["Placa", plate], ["Marca e modelo", vehicle], ["Chassi", text("chassis")], ["DRV", text("drv")],
      ["Entrada", text("entryDate")], ["Saída", text("exitDate")], ["Unidade", text("authorityUnit")], ["Pátio", text("yard")],
      ["Proprietário", MONTHLY_PERSONAL], ["Documento do proprietário", MONTHLY_PERSONAL], ["Condutor", MONTHLY_PERSONAL], ["Documento do condutor", MONTHLY_PERSONAL],
      ["Acionamento de guincho", text("l1Amount")], ["Diárias", text("l2Amount")],
      ["Deslocamento, transbordo, içamento, alto valor e condução", "Ainda sem classificação"],
      ["Valor recebido", text("receivedAmount")], ["Observação", text("notes")],
      ["Número da nota", text("fiscalNumber")], ["Emissão da nota", text("fiscalIssueDate")], ["Hora do chamado", text("callTime")], ["Hora da chegada", text("arrivalTime")], ["KM percorrido", text("distanceKm")],
    ],
  };
}

function renderMonthlyPage(query: MonthlyQuery, page: MonthlyPage, go: (next: MonthlyQuery, offset?: number) => void): void {
  const block = (label: string, value: string, unit: string, mode: MonthlyMode | null): HTMLElement => {
    const content = [el("span", { class: "dash-card-label" }, [label]), el("span", { class: "dash-card-count" }, [value]), el("span", { class: "dash-card-unit" }, [unit])];
    if (mode === null) return el("div", { class: "dash-card dash-card-static" }, content);
    const on = query.dateMode === mode;
    const card = el("button", { class: on ? "dash-card dash-card-on" : "dash-card", type: "button", onclick: () => go({ ...query, dateMode: on ? "both" : mode }) }, content);
    card.setAttribute("aria-pressed", on ? "true" : "false");
    return card;
  };
  const content: Node[] = [
    screenTitle("Prestação mensal"),
    el("p", { class: "screen-lead" }, ["Veículos do órgão e das unidades vinculadas no mês."]),
    monthlyControls(query, (next) => go(next)),
    el("div", { class: "dash-grid" }, [
      block("Recolhidos", page.totals.collected.toLocaleString("pt-BR"), "entradas no mês", "entry"),
      block("Liberados", page.totals.released.toLocaleString("pt-BR"), "saídas no mês", "exit"),
      block("No pátio", page.totals.inYard.toLocaleString("pt-BR"), "no fim do período", "both"),
      block("Valor recebido", page.totals.receivedAmount, "pago no período", null),
    ]),
    el("div", { class: "gate-notice", role: "note" }, [el("p", { class: "gate-notice-body" }, [
      `Dados do proprietário e do condutor não são exibidos no portal. Deslocamento, transbordo, içamento, carga de alto valor e condução seguem vazios até a classificação.${page.partial ? " Há informações incompletas neste período." : ""}`,
    ])]),
  ];
  if (page.items.length === 0) {
    content.push(el("div", { class: "card message" }, [el("p", { class: "message-body" }, ["Nenhum veículo neste recorte."])]));
  } else {
    content.push(monthlyExportButton(query), rowList("grid-monthly", ["Placa", "Veículo", "Entrada", "Recebido", "Situação"], page.items.map(monthlyRow)), pager(page, (next) => go(query, next)));
  }
  renderQueueScreen("monthly", content, true);
}

function repairThumb(view: RepairView, photo: RepairPhoto, label: string): Node {
  // Foto recusada (invalidated) não é baixável: o download do portal continua stored-only no servidor e aqui a
  // miniatura não chama o endpoint — mostra o estado e o motivo gravado.
  if (photo.status === "invalidated") {
    return el("figure", { class: "photo-thumb" }, [
      el("p", { class: "field-hint", role: "status" }, [`Recusada em ${formatDate(photo.capturedAt, true)}`]),
      ...(photo.rejectionReason ? [el("figcaption", { class: "field-hint" }, [`Motivo: ${photo.rejectionReason}`])] : []),
    ]);
  }
  const box = el("figure", { class: "photo-thumb" }, [el("p", { class: "field-hint", role: "status" }, ["Carregando a foto…"])]);
  const load = (): void => {
    const session = authoritySession;
    if (!session) return;
    const seq = viewSeq;
    void downloadRepairPhoto(session, view.target, photo.opaqueRef).then((blob) => {
      if (seq !== viewSeq) return;
      if (!blob) {
        box.replaceChildren(
          el("p", { class: "field-hint", role: "alert" }, ["Não foi possível abrir esta foto."]),
          el("button", { class: "btn-secondary", type: "button", onclick: load }, ["Abrir de novo"]),
        );
        return;
      }
      const url = URL.createObjectURL(blob);
      photoUrls.push(url);
      box.replaceChildren(el("img", { src: url, alt: label }), el("figcaption", { class: "field-hint" }, [`Enviada em ${formatDate(photo.capturedAt, true)}`]));
    });
  };
  load();
  return box;
}

function repairUpload(view: RepairView, position: { readonly code: string; readonly label: string }): Node[] {
  const inputId = `foto-${position.code}`;
  const input = el("input", { class: "field-input", id: inputId, type: "file", accept: "image/jpeg,image/png,image/webp" });
  input.setAttribute("aria-label", `Foto de ${position.label}`);
  const previous = view.attempts.get(position.code);
  const fileHint = previous ? el("p", { class: "field-hint" }, [`Arquivo selecionado: ${previous.file.name}`]) : null;
  const error = el("p", { class: "form-error repair-upload-error", role: "alert" });
  const send = el("button", { class: "btn-primary", type: "button", disabled: view.uploading }, [previous ? "Reenviar foto" : "Enviar foto"]);
  input.disabled = view.uploading;
  input.addEventListener("change", () => {
    const selected = input.files?.[0];
    send.textContent = selected || !previous ? "Enviar foto" : "Reenviar foto";
    if (fileHint) fileHint.hidden = Boolean(selected);
    error.textContent = "";
  });
  send.addEventListener("click", () => {
    const session = authoritySession;
    if (!session) {
      renderLogin();
      return;
    }
    if (view.uploading || view.blocked) return;
    const selected = input.files?.[0];
    const file = selected ?? previous?.file;
    if (!file) {
      error.textContent = "Escolha a foto antes de enviar.";
      return;
    }
    if (isOffline()) {
      error.textContent = "Você está sem internet. Conecte-se e toque em Enviar foto de novo.";
      return;
    }
    // O reenvio após perda de resposta reutiliza os mesmos bytes e o mesmo identificador.
    const attempt = previous?.file === file ? previous : { file, clientActionId: crypto.randomUUID() };
    view.attempts.set(position.code, attempt);
    view.uploading = true;
    error.textContent = "";
    input.disabled = true;
    send.disabled = true;
    send.textContent = "Enviando…";
    const seq = viewSeq;
    void uploadRepairPhoto(session, view.target, { position: position.code, clientActionId: attempt.clientActionId, file }).then((outcome) => {
      if (seq !== viewSeq) return;
      view.uploading = false;
      view.notice = "";
      if (outcome.kind === "created") {
        view.attempts.delete(position.code);
        view.notice = `Foto de ${position.label} enviada.`;
        loadRepairPhotos(view, position.code);
        return;
      }
      if (outcome.kind === "session_expired") return expireSession();
      if (outcome.kind === "notice_required") return evaluateLocationGate();
      if (outcome.kind === "not_found") return repairMessage(view, "Acesso não permitido", "Só quem pediu a remoção deste veículo vê e envia as fotos do reparo.", null);
      if (outcome.kind === "forbidden" || outcome.kind === "closed") {
        view.blocked = REPAIR_UPLOAD_BLOCKED[outcome.kind];
      } else if (outcome.kind === "refused") {
        attempt.error = outcome.message;
      }
      if (view.blocked) view.attempts.clear();
      drawRepairPhotos(view, position.code);
      root?.querySelector<HTMLElement>(`#${inputId}`)?.focus({ preventScroll: true });
    });
  });
  const picker = [el("label", { class: "field-label", htmlFor: inputId }, ["Nova foto"]), input, error];
  return fileHint ? [fileHint, send, ...picker] : [...picker, send];
}

function signOut(): void {
  forgetTracking();
  authoritySession = null;
  authorityName = null;
  portalQueues = null;
  noticeRequired = false;
  noticeVersion = "";
  noticeText = "";
  locationState = "unknown";
  gateActive = false;
  renderLogin();
}

// ── ESTADOS GENÉRICOS ────────────────────────────────────────────────────────────────────────────────────────────
function renderLoading(text: string): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("div", { class: "card loading", role: "status", ariaLive: "polite" }, [
        el("div", { class: "spinner", ariaHidden: "true" }),
        el("p", { class: "loading-text" }, [text]),
        el("p", { class: "loading-sub" }, ["Isto pode levar alguns segundos."]),
      ]),
    ]),
  );
}

// Erro de login: volta ao formulário (prefill do usuário) com a mensagem genérica.
function renderLoginError(username: string, message: string): void {
  renderLogin(username);
  if (!root) return;
  const error = root.querySelector<HTMLParagraphElement>(".form-error");
  if (error) error.textContent = message;
}

function renderMessage(title: string, body: string, username: string): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("div", { class: "card message" }, [
        el("h2", { class: "message-title" }, [title]),
        el("p", { class: "message-body" }, [body]),
      ]),
      el("button", { class: "btn-primary", type: "button", onclick: () => renderLogin(username) }, ["Voltar ao acesso"]),
    ]),
  );
}

applyTheme(currentTheme());
watchLocationPermission();
if (!openAccessLink()) renderLogin();
// Com o portal já aberto, tocar no link do e-mail só troca o fim do endereço, sem recarregar a página.
window.addEventListener("hashchange", () => void openAccessLink());

// Registro do service worker (PWA installable / offline-tolerante). Falha silenciosa não quebra o acesso.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
