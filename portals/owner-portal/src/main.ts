import "./styles.css";
import {
  fetchDossier,
  fetchPaymentIntent,
  requeryPaymentIntent,
  fetchPaymentProjection,
  followPaymentCheckout,
  exchangePaymentLink,
  lookupVehicle,
  submitPayer,
  submitPaymentIntent,
  submitReleaseRequest,
  type DossierOutcome,
  type LookupOutcome,
  type OwnerDossier,
  type OwnerPayerInput,
  type PaymentIntent,
  type PaymentMethod,
  type PaymentOutcome,
  type PaymentProjection,
} from "./api.js";
import { BRAZILIAN_STATES, PAYER_FIELDS, payerFailureMessage, payerProblem } from "./payer-view-model.js";
import {
  PAYMENT_ANNOUNCEMENT, PAYMENT_METHOD_NAMES, classifyPayment, paymentFailureText, shouldContinuePaymentPolling,
} from "./payment-view-model.js";

// Ω5P PR-16/17 — shell do owner-portal (PWA mobile-first, white-label, PT-BR). Fluxo: consulta (placa + documento do proprietário +
// PoW) → dossiê detalhado minimizado (situação · veículo · débitos itemizados · prazos · exigências · fotos-
// placeholder) → solicitar liberação. A SESSÃO (JWE) vive só em MEMÓRIA (nunca persistida); expira em ~15min → o
// PWA pede refazer a consulta. Alvos de toque ≥44px; estados loading/erro/sessão-expirada/offline/uniforme.

const root = document.querySelector<HTMLDivElement>("#app");

// Sessão do proprietário (efêmera, em memória). Emitida no lookup FOUND, consumida no dossiê / solicitar liberação.
let ownerSession: { token: string; ownerNameMasked: string | null } | null = null;
let lastQuery: { plate: string; ownerDocument: string } = { plate: "", ownerDocument: "" };
let paymentRequest: AbortController | undefined;
const paymentActions = new Map<PaymentMethod, string>();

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

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function header(): HTMLElement {
  const logo = el("span", { class: "brand-mark", role: "img", ariaLabel: "Pátio Sul" });
  return el("header", { class: "topbar" }, [
    el("div", { class: "brand" }, [
      logo,
      el("span", { class: "brand-text" }, ["Consulta de veículo em pátio"]),
    ]),
  ]);
}

// ── CONSULTA (placa + documento do proprietário) ───────────────────────────────────────────────────────────────────────────────────
function renderConsulta(prefill?: { plate: string; ownerDocument: string }): void {
  ownerSession = null;
  paymentRequest?.abort();
  paymentActions.clear();
  if (!root) return;
  root.replaceChildren();

  const plateInput = el("input", {
    class: "field-input", id: "plate", name: "plate", type: "text", autocomplete: "off",
    inputMode: "text", maxLength: 10, placeholder: "ABC1D23", value: prefill?.plate ?? "",
  });
  plateInput.setAttribute("aria-label", "Placa do veículo");
  plateInput.addEventListener("input", () => {
    plateInput.value = plateInput.value.toUpperCase();
  });

  const ownerDocumentInput = el("input", {
    class: "field-input", id: "ownerDocument", name: "ownerDocument", type: "text", autocomplete: "off",
    inputMode: "numeric", maxLength: 20, placeholder: "Somente números", value: prefill?.ownerDocument ?? "",
  });
  ownerDocumentInput.setAttribute("aria-label", "CPF ou CNPJ do proprietário");

  const error = el("p", { class: "form-error", role: "alert" });
  const submit = el("button", { class: "btn-primary", type: "submit" }, ["Consultar situação"]);

  const form = el("form", { class: "card form", noValidate: true }, [
    el("label", { class: "field-label", htmlFor: "plate" }, ["Placa"]),
    plateInput,
    el("label", { class: "field-label", htmlFor: "ownerDocument" }, ["CPF ou CNPJ do proprietário"]),
    ownerDocumentInput,
    el("p", { class: "field-hint" }, ["Os dois dados são exigidos para localizar o processo. A verificação de segurança é automática."]),
    error,
    submit,
  ]);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const plate = plateInput.value.trim();
    const ownerDocument = ownerDocumentInput.value.trim();
    if (plate.length < 5 || ownerDocument.length < 4) {
      error.textContent = "Informe a placa e o CPF ou CNPJ do proprietário.";
      return;
    }
    error.textContent = "";
    runLookup(plate, ownerDocument);
  });

  root.append(
    header(),
    el("main", { class: "screen" }, [
      el("h1", { class: "screen-title" }, ["Situação do veículo"]),
      el("p", { class: "screen-lead" }, ["Informe a placa e o documento do proprietário para ver a situação do veículo no pátio, o local, os débitos e as pendências."]),
      form,
      el("p", { class: "legal-note" }, ["Consulta oficial do órgão responsável. O nome do proprietário aparece somente em iniciais."]),
    ]),
  );
}

function runLookup(plate: string, ownerDocument: string): void {
  lastQuery = { plate, ownerDocument };
  renderLoading("Verificando a segurança e consultando…");
  void lookupVehicle(plate, ownerDocument).then((outcome) => onLookup(outcome));
}

function onLookup(outcome: LookupOutcome): void {
  if (outcome.kind === "found") {
    ownerSession = { token: outcome.session, ownerNameMasked: outcome.process.ownerNameMasked };
    loadDossier(); // FOUND → navega ao dossiê detalhado usando a sessão
    return;
  }
  if (outcome.kind === "rate_limited") {
    renderMessage("Muitas tentativas", "Você fez muitas consultas em pouco tempo. Aguarde alguns minutos e tente novamente.", "retry");
    return;
  }
  if (outcome.kind === "error") {
    renderMessage("Não foi possível consultar", "Ocorreu um problema ao concluir a consulta. Verifique sua conexão e tente novamente.", "retry");
    return;
  }
  // not_found — mensagem UNIFORME e honesta (não revela se a placa existe).
  renderMessage(
    "Sem resultado para os dados informados",
    "Se houver um processo correspondente à placa e ao documento do proprietário informados, ele aparecerá aqui. Confira os dados e tente novamente.",
    "retry",
  );
}

// ── DOSSIÊ DETALHADO ─────────────────────────────────────────────────────────────────────────────────────────────
function loadDossier(): void {
  if (!ownerSession) {
    renderExpired();
    return;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    renderMessage("Você está offline", "Conecte-se à internet para carregar os dados do veículo.", "reloadDossier");
    return;
  }
  renderLoading("Carregando os dados do veículo…");
  const session = ownerSession;
  void fetchDossier(session.token).then((outcome) => {
    if (ownerSession === session) onDossier(outcome);
  });
}

function onDossier(outcome: DossierOutcome): void {
  if (outcome.kind === "ok") {
    renderDossier(outcome.dossier);
    return;
  }
  if (outcome.kind === "session_invalid") {
    renderExpired();
    return;
  }
  if (outcome.kind === "rate_limited") {
    renderMessage("Muitas tentativas", "Aguarde alguns minutos antes de consultar novamente.", "reloadDossier");
    return;
  }
  renderMessage("Não foi possível carregar", "Ocorreu um problema ao carregar os dados. Tente novamente.", "reloadDossier");
}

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

function statusChip(status: string, label: string): HTMLElement {
  const tone =
    status === "RELEASED" || status === "RELEASED_FOR_REPAIR"
      ? "ok"
      : status === "AUCTIONED" || status === "AUCTION_CLOSED" || status === "DIRECT_RECYCLING" || status === "CLOSED"
        ? "danger"
        : status.startsWith("AUCTION") || status === "JUDICIAL_HOLD"
          ? "warn"
          : "info";
  return el("span", { class: `chip chip-${tone}` }, [label]);
}

function infoRow(label: string, value: string): HTMLElement {
  return el("div", { class: "info-row" }, [
    el("span", { class: "info-label" }, [label]),
    el("span", { class: "info-value" }, [value]),
  ]);
}

function sectionTitle(text: string): HTMLElement {
  return el("h2", { class: "section-title" }, [text]);
}

function vehicleDescriptor(vehicle: OwnerDossier["vehicle"]): string {
  const parts = [vehicle.brand, vehicle.model, vehicle.color, vehicle.year ? String(vehicle.year) : null].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
  return parts.length > 0 ? parts.join(" · ") : "Veículo em identificação";
}

function chargesCard(charges: OwnerDossier["charges"]): HTMLElement {
  const items = charges.items.length
    ? charges.items.map((item) =>
        el("div", { class: "charge-item" }, [
          el("div", { class: "charge-item-head" }, [
            el("span", { class: "charge-kind" }, [item.kindLabel]),
            el("strong", { class: "charge-subtotal" }, [item.subtotalLabel]),
          ]),
          ...(item.dailyCount !== undefined
            ? [el("span", { class: "charge-meta" }, [`${item.dailyCount} diária(s)`])]
            : []),
          ...(item.capReachedLabel ? [el("span", { class: "charge-cap" }, [item.capReachedLabel])] : []),
        ]),
      )
    : [el("p", { class: "empty-note" }, ["Nenhum débito em aberto no momento."])];

  return el("div", { class: "card" }, [
    sectionTitle("Débitos atualizados"),
    el("div", { class: "charge-list" }, items),
    el("div", { class: "due-total" }, [
      el("span", { class: "due-label" }, ["Total devido"]),
      el("strong", { class: "due-value" }, [charges.totalDueLabel]),
    ]),
    el("p", { class: "due-note" }, ["Valor de referência. O pagamento é registrado junto ao órgão/pátio responsável."]),
  ]);
}

function deadlinesCard(deadlines: OwnerDossier["deadlines"]): HTMLElement {
  if (deadlines.length === 0) {
    return el("div", { class: "card" }, [
      sectionTitle("Prazos"),
      el("p", { class: "empty-note" }, ["Os prazos legais aparecem após a entrada do veículo no pátio."]),
    ]);
  }
  const timeline = el(
    "ol",
    { class: "timeline" },
    deadlines.map((deadline) => {
      const expired = deadline.elapsedLabel === "Prazo encerrado";
      return el("li", { class: `timeline-item${expired ? " timeline-item-past" : ""}` }, [
        el("span", { class: "timeline-dot", ariaHidden: "true" }),
        el("div", { class: "timeline-body" }, [
          el("span", { class: "timeline-label" }, [deadline.label]),
          el("span", { class: "timeline-date" }, [formatDay(deadline.dueDate)]),
          el("span", { class: `timeline-elapsed${expired ? " is-past" : ""}` }, [deadline.elapsedLabel]),
        ]),
      ]);
    }),
  );
  return el("div", { class: "card" }, [sectionTitle("Prazos legais"), timeline]);
}

function requirementsCard(requirements: OwnerDossier["requirements"]): HTMLElement {
  if (requirements.length === 0) {
    return el("div", { class: "card" }, [
      sectionTitle("Documentos para liberação"),
      el("p", { class: "empty-note" }, ["Consulte o órgão/pátio responsável sobre os documentos exigidos."]),
    ]);
  }
  const list = el(
    "ul",
    { class: "req-list" },
    requirements.map((requirement) =>
      el("li", { class: "req-item" }, [
        el("span", { class: "req-check", ariaHidden: "true" }, ["✓"]),
        el("span", { class: "req-label" }, [requirement.label]),
        requirement.required
          ? el("span", { class: "req-tag req-required" }, ["Obrigatório"])
          : el("span", { class: "req-tag" }, ["Opcional"]),
      ]),
    ),
  );
  return el("div", { class: "card" }, [
    sectionTitle("Documentos para liberação"),
    list,
    el("p", { class: "due-note" }, ["A liberação é aprovada pelo órgão/autoridade responsável junto ao pátio."]),
  ]);
}

// Ω5P PR-17b — o dossiê já traz {sets:[{opaqueRef,capturedAtLabel}]} (fotos MINIMIZADAS reais, consumíveis em
// GET /photos/:opaqueRef). A visualização (thumbnails/lightbox) é UI e fica para um PR de frontend subsequente
// (documentado — evita D-007 por omissão); por ora só reportamos a contagem/rótulos, sem renderizar a imagem.
function photosCard(photos: OwnerDossier["photos"]): HTMLElement {
  return el("div", { class: "card photos-card" }, [
    sectionTitle("Fotos da vistoria"),
    el("div", { class: "photos-placeholder" }, [
      el("span", { class: "photos-icon", ariaHidden: "true" }, ["▣"]),
      el("span", { class: "photos-count" }, [
        photos.sets.length > 0 ? `${photos.sets.length} foto(s) registrada(s)` : "Sem fotos registradas",
      ]),
    ]),
    el("p", { class: "due-note" }, [photos.availabilityLabel]),
  ]);
}

function renderDossier(dossier: OwnerDossier): void {
  if (!root) return;
  const ownerNameMasked = ownerSession?.ownerNameMasked;
  const payerAction = el("button", { class: "btn-secondary", type: "button" }, ["Informar quem vai pagar"]);
  payerAction.onclick = () => renderPayerForm(payerAction);
  const paymentEntry = el("div", { hidden: true });
  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("div", { class: "card" }, [
        el("div", { class: "result-head" }, [
          el("span", { class: "result-eyebrow" }, ["Situação atual"]),
          statusChip(dossier.status, dossier.statusLabel),
        ]),
        el("div", { class: "info-list" }, [
          infoRow("Veículo", vehicleDescriptor(dossier.vehicle)),
          ...(ownerNameMasked ? [infoRow("Proprietário", ownerNameMasked)] : []),
          infoRow("Pátio", dossier.yardPublicName ?? "—"),
          infoRow("Endereço", dossier.yardPublicAddress ?? "—"),
          infoRow("Entrada no pátio", formatDate(dossier.enteredAt)),
        ]),
      ]),
      chargesCard(dossier.charges),
      deadlinesCard(dossier.deadlines),
      requirementsCard(dossier.requirements),
      photosCard(dossier.photos),
      paymentEntry,
      el("button", { class: "btn-primary", type: "button", onclick: () => renderReleaseForm() }, ["Solicitar liberação"]),
      payerAction,
      el("button", { class: "btn-secondary", type: "button", onclick: () => renderConsulta() }, ["Nova consulta"]),
    ]),
  );
  if (ownerSession) void discoverPayment(ownerSession.token, dossier, paymentEntry);
}

function beginPaymentRequest() {
  paymentRequest?.abort();
  paymentRequest = new AbortController();
  return paymentRequest.signal;
}

async function discoverPayment(session: string, dossier: OwnerDossier, entry: HTMLElement) {
  const signal = beginPaymentRequest();
  const current = await fetchPaymentIntent(session, signal);
  if (signal.aborted || !entry.isConnected) return;
  if (current.kind === "ok") {
    entry.append(paymentButton("Ver pagamento", () => openPayment(session, dossier)));
    entry.hidden = false;
  } else if (current.kind === "missing") {
    const projection = await fetchPaymentProjection(session, signal);
    if (signal.aborted || !entry.isConnected || projection.kind !== "ok") return;
    entry.append(paymentButton("Ver opções de pagamento", () => openPayment(session, dossier)));
    entry.hidden = false;
  }
}

function paymentButton(label: string, onclick: () => void, secondary = false) {
  return el("button", { class: secondary ? "btn-secondary" : "btn-primary", type: "button", onclick }, [label]);
}

function paymentScreen(content: HTMLElement[]) {
  const main = el("main", { class: "screen payment-screen", tabIndex: -1 }, [
    el("h1", { class: "screen-title" }, ["Pagamento do veículo"]), ...content,
  ]);
  root?.replaceChildren(header(), main);
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function paymentStatus(title: string, message: string) {
  return el("section", { class: "card payment-status-card", ...PAYMENT_ANNOUNCEMENT }, [
    el("h2", { class: "message-title" }, [title]),
    el("p", { class: "screen-lead" }, [message]),
  ]);
}

function renderPaymentLoading() {
  const loading = paymentStatus("Carregando pagamento", "");
  loading.lastElementChild?.replaceWith(el("span", { class: "payment-skeleton", ariaHidden: "true" }));
  loading.setAttribute("aria-busy", "true");
  paymentScreen([loading]);
}

function renderPaymentFailure(kind: Exclude<PaymentOutcome<never>["kind"], "ok">, retry: () => void, back: () => void) {
  const status = paymentStatus(...paymentFailureText(kind));
  status.setAttribute("role", "alert");
  if (kind === "offline" || kind === "error" || kind === "conflict" || kind === "rate_limited" || kind === "checkout_window_blocked") {
    status.append(paymentButton(kind === "conflict" ? "Atualizar valores" : "Tentar novamente", retry));
  }
  status.append(paymentButton("Voltar à consulta", back, true));
  paymentScreen([status]);
}

async function openPayment(session: string, dossier?: OwnerDossier, refreshAmounts = false) {
  const signal = beginPaymentRequest();
  const back = () => { if (dossier) renderDossier(dossier); else renderConsulta(); };
  const retry = () => { void openPayment(session, dossier, refreshAmounts); };
  if (navigator.onLine === false) return renderPaymentFailure("offline", retry, back);
  renderPaymentLoading();
  if (!refreshAmounts) {
    const current = await fetchPaymentIntent(session, signal);
    if (signal.aborted) return;
    if (current.kind === "ok") {
      showPaymentIntent(session, current.data, dossier);
      if (classifyPayment(current.data) === "pending") void pollPayment(session, signal, dossier);
      return;
    }
    if (current.kind !== "missing" || !dossier) return renderPaymentFailure(current.kind, retry, back);
  }
  const projection = await fetchPaymentProjection(session, signal);
  if (signal.aborted) return;
  if (projection.kind !== "ok") return renderPaymentFailure(projection.kind, retry, back);
  renderPaymentProjection(session, projection.data, signal, back, dossier);
}

function paymentAmounts(rows: readonly (readonly [string, string])[]) {
  const amounts = el("dl", { class: "payment-amounts" });
  for (const [label, value] of rows) {
    amounts.append(el("div", {}, [el("dt", {}, [label]), el("dd", {}, [value])]));
  }
  return amounts;
}

function renderPaymentProjection(session: string, projection: PaymentProjection, signal: AbortSignal, back: () => void, dossier?: OwnerDossier) {
  const items = el("section", { class: "card payment-panel" }, [
    el("h2", {}, ["O que está sendo cobrado"]),
    ...projection.items.map(item => {
      const details = el("details", { class: "payment-line" }, [
        el("summary", {}, [el("span", {}, [item.label]), el("span", {}, [item.subtotalLabel])]),
        el("p", { class: "screen-lead" }, [`Quantidade: ${item.quantity}`]),
      ]);
      details.setAttribute("name", "payment-item");
      return details;
    }),
  ]);
  const dialog = el("dialog", { class: "card payment-dialog", ariaLabel: "Como você quer pagar?" });
  const preview = el("section", { class: "card", hidden: true, ...PAYMENT_ANNOUNCEMENT });
  let selected: PaymentMethod | undefined;
  const forward = paymentButton("Continuar", () => {
    if (!selected) return;
    dialog.close();
    void createPaymentIntent(session, selected, dossier);
  });
  forward.disabled = true;
  const methods = el("div", { class: "method-grid" });
  for (const method of ["pix", "credit_card"] as const) {
    const quote = projection.methods[method];
    const label = PAYMENT_METHOD_NAMES[method];
    const option = el("button", { class: "card payment-method", type: "button", disabled: !quote, ariaPressed: "false" }, [
      el("strong", {}, [label]),
      ...(quote ? [el("span", {}, [quote.totalPayableLabel])] : []),
      el("span", { class: "screen-lead" }, [quote
        ? method === "pix" ? "Pague pelo aplicativo do seu banco." : "Continue na página de pagamento."
        : `O valor com ${label.toLowerCase()} não está disponível nesta consulta.`]),
    ]);
    if (quote) option.onclick = () => {
      selected = method;
      for (const other of methods.querySelectorAll("button")) other.ariaPressed = String(other === option);
      preview.replaceChildren(el("h3", {}, ["Composição do total"]), paymentAmounts([
        ["Valor devido ao pátio", quote.yardAmountLabel], ["Taxa da plataforma", quote.platformFeeLabel],
        [`Tarifa · ${label}`, quote.providerFeeLabel], ["Total a pagar", quote.totalPayableLabel],
      ]));
      preview.hidden = false;
      forward.disabled = false;
    };
    methods.append(option);
  }
  dialog.append(el("div", { class: "payment-dialog-body" }, [
    el("h2", {}, ["Como você quer pagar?"]),
    el("p", { class: "screen-lead" }, ["Confira o total da forma escolhida antes de pagar."]), methods, preview,
  ]), el("footer", {}, [paymentButton("Voltar", () => dialog.close(), true), forward]));
  const choose = paymentButton("Escolher forma de pagamento", () => {
    if (!signal.aborted) dialog.showModal();
  });
  const summary = el("section", { class: "card payment-panel" }, [
    el("h2", {}, ["Resumo do pagamento"]),
    paymentAmounts([["Valor devido ao pátio", projection.yardAmountLabel]]), choose,
  ]);
  paymentScreen([
    el("p", { class: "screen-lead" }, [`Valores atualizados em ${projection.asOf.split("-").reverse().join("/")}`]),
    el("div", { class: "payment-columns" }, [items, summary]),
    el("div", { class: "payment-footer" }, [paymentButton("Voltar à consulta", back, true)]), dialog,
  ]);
}

async function createPaymentIntent(session: string, method: PaymentMethod, dossier?: OwnerDossier) {
  const signal = beginPaymentRequest();
  const action = paymentActions.get(method) ?? crypto.randomUUID();
  paymentActions.set(method, action);
  renderPaymentLoading();
  const outcome = await submitPaymentIntent(session, method, action, signal);
  if (signal.aborted) return;
  if (outcome.kind !== "ok") {
    const retry = () => outcome.kind === "conflict" ? void openPayment(session, dossier) : void createPaymentIntent(session, method, dossier);
    return renderPaymentFailure(outcome.kind, retry, () => dossier ? renderDossier(dossier) : renderConsulta());
  }
  showPaymentIntent(session, outcome.data, dossier);
  if (classifyPayment(outcome.data) === "pending") void pollPayment(session, signal, dossier);
}

async function refreshPaymentState(session: string, dossier?: OwnerDossier) {
  const signal = beginPaymentRequest();
  const retry = () => { void refreshPaymentState(session, dossier); };
  const back = () => { if (dossier) renderDossier(dossier); else renderConsulta(); };
  if (navigator.onLine === false) return renderPaymentFailure("offline", retry, back);
  renderPaymentLoading();
  const outcome = await requeryPaymentIntent(session, signal);
  if (signal.aborted) return;
  if (outcome.kind !== "ok") return renderPaymentFailure(outcome.kind, retry, back);
  showPaymentIntent(session, outcome.data, dossier);
  if (classifyPayment(outcome.data) === "pending") void pollPayment(session, signal, dossier);
}

function showPaymentIntent(session: string, intent: PaymentIntent, dossier?: OwnerDossier) {
  const back = () => { paymentRequest?.abort(); if (dossier) renderDossier(dossier); else renderConsulta(); };
  const refresh = () => { void refreshPaymentState(session, dossier); };
  const state = classifyPayment(intent);
  let status: HTMLElement;
  if (state === "confirmed") {
    status = paymentStatus("Pagamento confirmado", "Consulte a situação da liberação do veículo no portal.");
    const rows: [string, string][] = [["Forma de pagamento", PAYMENT_METHOD_NAMES[intent.method]]];
    if (intent.paidAmountLabel) rows.unshift(
      ["Valor pago", intent.paidAmountLabel], ["Valor devido ao pátio", intent.yardAmountLabel],
      ["Taxa da plataforma", intent.platformFeeLabel], ["Tarifa", intent.providerFeeLabel],
    );
    if (intent.paidAt) rows.push(["Data e hora", formatDate(intent.paidAt)]);
    if (dossier && Object.values(dossier.vehicle).some(Boolean)) rows.push(["Veículo", vehicleDescriptor(dossier.vehicle)]);
    status.firstElementChild?.after(paymentAmounts(rows));
  } else if (state === "expired") {
    status = paymentStatus("O prazo deste pagamento acabou", "Consulte os valores atualizados para verificar as opções.");
    if (dossier) status.append(paymentButton("Atualizar valores", () => {
      paymentActions.delete(intent.method);
      void openPayment(session, dossier, true);
    }));
  } else if (state === "cancelled") {
    status = paymentStatus("Pagamento cancelado", "Consulte a situação do veículo para verificar as opções.");
  } else if (state === "pending") {
    const hasPix = intent.method === "pix" && Boolean(intent.pixCopyPaste);
    status = hasPix
      ? paymentStatus("Pix gerado", "Pague no aplicativo do seu banco.")
      : paymentStatus("Aguardando confirmação", "Se você já pagou, aguarde a confirmação antes de tentar pagar novamente.");
    status.append(paymentAmounts([["Total a pagar", intent.totalPayableLabel], ["Válido até", formatDate(intent.expiresAt)]]));
    const pixCode = intent.pixCopyPaste;
    if (hasPix && pixCode) {
      const input = el("input", { class: "field-input", id: "pix-code", value: pixCode, readOnly: true });
      const feedback = el("p", { class: "screen-lead", role: "status" });
      const copy = paymentButton("Copiar código Pix", () => {
        if (Date.parse(intent.expiresAt) <= Date.now()) return refresh();
        const selectCode = () => {
          input.focus();
          input.select();
          feedback.textContent = "Copie o código selecionado.";
        };
        if (!navigator.clipboard) return selectCode();
        void navigator.clipboard.writeText(pixCode).then(() => {
          feedback.textContent = "Código copiado.";
        }).catch(selectCode);
      });
      status.append(el("label", { htmlFor: "pix-code" }, ["Código Pix"]), input, copy, feedback);
    }
    if (intent.checkoutAvailable && intent.method === "credit_card") {
      const checkout = paymentButton("Ir para o pagamento", () => {
        const checkoutSignal = beginPaymentRequest();
        checkout.disabled = true;
        void followPaymentCheckout(session, checkoutSignal).then(outcome => {
          if (checkoutSignal.aborted) return;
          if (outcome.kind !== "ok") return renderPaymentFailure(outcome.kind, refresh, back);
          checkout.after(el("p", { class: "screen-lead", role: "status" }, [
            "O pagamento abriu em outra aba. Volte aqui para acompanhar a confirmação.",
          ]));
          const resume = () => { void pollPayment(session, checkoutSignal, dossier); };
          if (document.hasFocus()) resume();
          else window.addEventListener("focus", resume, { once: true, signal: checkoutSignal });
        });
      });
      checkout.dataset.paymentCheckout = "";
      status.append(checkout);
    }
    status.append(paymentButton("Atualizar situação", refresh, true));
  } else {
    return renderPaymentFailure("unavailable", refresh, back);
  }
  status.append(paymentButton("Voltar à consulta", back, true));
  paymentScreen([status]);
}

async function pollPayment(session: string, signal: AbortSignal, dossier?: OwnerDossier) {
  for (let attempts = 0; shouldContinuePaymentPolling(attempts, signal.aborted); attempts++) {
    await new Promise<void>(resolve => {
      const onAbort = () => { clearTimeout(timer); resolve(); };
      const timer = window.setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, 3_000);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    if (signal.aborted) return;
    const outcome = await fetchPaymentIntent(session, signal);
    if (signal.aborted) return;
    if (outcome.kind !== "ok") {
      renderPaymentFailure(outcome.kind, () => { void openPayment(session, dossier); }, () => {
        if (dossier) renderDossier(dossier); else renderConsulta();
      });
      return;
    }
    const state = classifyPayment(outcome.data);
    // Atualização em segundo plano não toma o foco de quem está lendo ou copiando o código.
    if (state !== "pending" || (!root?.querySelector("#pix-code") && !root?.querySelector("[data-payment-checkout]")
      && (outcome.data.pixCopyPaste || outcome.data.checkoutAvailable))) {
      showPaymentIntent(session, outcome.data, dossier);
    }
    if (state !== "pending") return;
  }
}

async function openPaymentLink(code: string) {
  const signal = beginPaymentRequest();
  renderPaymentLoading();
  const outcome = await exchangePaymentLink(code, signal);
  if (signal.aborted) return;
  if (outcome.kind !== "ok") return renderPaymentFailure(outcome.kind, () => { void openPaymentLink(code); }, () => renderConsulta());
  void openPayment(outcome.data.session);
}

// ── SOLICITAR LIBERAÇÃO ──────────────────────────────────────────────────────────────────────────────────────────
function renderReleaseForm(): void {
  if (!root || !ownerSession) {
    renderExpired();
    return;
  }
  const note = el("textarea", {
    class: "field-textarea", id: "note", name: "note", rows: 4, maxLength: 500,
    placeholder: "Ex.: gostaria de retirar o veículo. (opcional)",
  });
  note.setAttribute("aria-label", "Observação da solicitação (opcional)");
  const error = el("p", { class: "form-error", role: "alert" });
  const submit = el("button", { class: "btn-primary", type: "submit" }, ["Enviar solicitação"]);

  const form = el("form", { class: "card form", noValidate: true }, [
    sectionTitle("Solicitar liberação"),
    el("p", { class: "field-hint" }, ["Registre sua intenção de retirar o veículo. O órgão/pátio responsável dará andamento e informará os próximos passos. Não anexe documentos aqui."]),
    el("label", { class: "field-label", htmlFor: "note" }, ["Observação (opcional)"]),
    note,
    error,
    submit,
  ]);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!ownerSession) {
      renderExpired();
      return;
    }
    error.textContent = "";
    submit.disabled = true;
    submit.textContent = "Enviando…";
    void submitReleaseRequest(ownerSession.token, note.value).then((outcome) => {
      if (outcome.kind === "ok") {
        renderReleaseConfirmation();
        return;
      }
      if (outcome.kind === "session_invalid") {
        renderExpired();
        return;
      }
      submit.disabled = false;
      submit.textContent = "Enviar solicitação";
      error.textContent =
        outcome.kind === "rate_limited"
          ? "Muitas tentativas. Aguarde alguns minutos e tente novamente."
          : "Não foi possível enviar. Verifique sua conexão e tente novamente.";
    });
  });

  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      form,
      el("button", { class: "btn-secondary", type: "button", onclick: () => loadDossier() }, ["Voltar aos dados"]),
    ]),
  );
}

function renderReleaseConfirmation(): void {
  if (!root) return;
  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("div", { class: "card message" }, [
        el("span", { class: "confirm-icon", ariaHidden: "true" }, ["✓"]),
        el("h2", { class: "message-title" }, ["Solicitação registrada"]),
        el("p", { class: "message-body" }, ["Sua solicitação de liberação foi registrada. O órgão/pátio responsável dará andamento e informará os próximos passos junto ao balcão de atendimento."]),
      ]),
      el("button", { class: "btn-primary", type: "button", onclick: () => loadDossier() }, ["Voltar aos dados"]),
      el("button", { class: "btn-secondary", type: "button", onclick: () => renderConsulta() }, ["Nova consulta"]),
    ]),
  );
}

// ── QUEM VAI PAGAR (M08-09b) ─────────────────────────────────────────────────────────────────────────────────────
function renderPayerForm(opener: HTMLButtonElement): void {
  const session = ownerSession;
  if (!root || !session) {
    renderExpired();
    return;
  }
  const controls = new Map<keyof OwnerPayerInput, HTMLInputElement | HTMLSelectElement>();
  const fields = PAYER_FIELDS.map((field) => {
    const id = `payer-${field.name}`;
    const control =
      field.name === "state"
        ? el("select", { class: "field-input", id, name: field.name }, [
            el("option", { value: "" }, ["Escolha"]),
            ...BRAZILIAN_STATES.map((uf) => el("option", { value: uf }, [uf])),
          ])
        : el("input", { class: "field-input", id, name: field.name, type: "text", maxLength: field.maxLength, inputMode: field.inputMode ?? "text" });
    control.required = !field.optional;
    control.setAttribute("autocomplete", field.autocomplete);
    controls.set(field.name, control);
    return el("div", { class: "payer-dialog__field" }, [
      el("label", { class: "field-label", htmlFor: id }, [field.label]),
      control,
    ]);
  });
  const dialog = el("dialog", { class: "payer-dialog" });
  dialog.setAttribute("aria-labelledby", "payer-title");
  const error = el("p", { class: "form-error", id: "payer-error", role: "alert" });
  const submit = el("button", { class: "btn-primary", type: "submit" }, ["Salvar dados do pagador"]);
  const cancel = el("button", { class: "btn-secondary", type: "button", onclick: () => dialog.close() }, ["Cancelar"]);
  const form = el("form", { class: "payer-dialog__form", noValidate: true }, [
    el("header", { class: "payer-dialog__header" }, [
      el("h2", { class: "section-title", id: "payer-title" }, ["Quem vai pagar"]),
      el("p", { class: "field-hint" }, ["Identificação e contato de quem paga os débitos deste veículo."]),
    ]),
    el("div", { class: "payer-dialog__fields" }, fields),
    el("footer", { class: "payer-dialog__footer" }, [
      error,
      el("div", { class: "payer-dialog__actions" }, [cancel, submit]),
    ]),
  ]);

  dialog.addEventListener("cancel", (event) => {
    if (submit.disabled) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (opener.isConnected) opener.focus();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const payer = Object.fromEntries([...controls].map(([name, control]) => [name, control.value.trim()])) as unknown as OwnerPayerInput;
    const problem = payerProblem(payer);
    controls.forEach((control) => {
      control.removeAttribute("aria-invalid");
      control.removeAttribute("aria-describedby");
    });
    if (problem) {
      error.textContent = problem.message;
      const control = controls.get(problem.field);
      control?.setAttribute("aria-invalid", "true");
      control?.setAttribute("aria-describedby", error.id);
      control?.focus();
      return;
    }
    error.textContent = "";
    submit.disabled = true;
    cancel.disabled = true;
    submit.textContent = "Enviando…";
    let conflict = false;
    void submitPayer(session.token, payer, () => { conflict = true; }).then((outcome) => {
      if (!form.isConnected || ownerSession !== session) return;
      if (outcome.kind === "ok") {
        renderPayerConfirmation();
        return;
      }
      if (outcome.kind === "session_invalid") {
        renderExpired();
        return;
      }
      submit.disabled = false;
      cancel.disabled = false;
      submit.textContent = "Salvar dados do pagador";
      error.textContent = payerFailureMessage(conflict ? "conflict" : outcome.kind, navigator.onLine !== false);
    });
  });
  dialog.append(form);
  root.append(dialog);
  dialog.showModal();
  controls.get("payerName")?.focus();
}


function renderPayerConfirmation(): void {
  if (!root) return;
  const back = el("button", { class: "btn-primary", type: "button", onclick: () => loadDossier() }, ["Voltar aos dados"]);
  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("div", { class: "card message", role: "status" }, [
        el("span", { class: "confirm-icon", ariaHidden: "true" }, ["✓"]),
        el("h2", { class: "message-title" }, ["Dados do pagador salvos"]),
        el("p", { class: "message-body" }, ["O pátio já tem a identificação e o contato de quem vai pagar."]),
      ]),
      back,
    ]),
  );
  back.focus();
}

// ── ESTADOS GENÉRICOS ────────────────────────────────────────────────────────────────────────────────────────────
type MessageAction = "retry" | "reloadDossier";

function renderMessage(title: string, body: string, action: MessageAction): void {
  if (!root) return;
  const button =
    action === "reloadDossier"
      ? el("button", { class: "btn-primary", type: "button", onclick: () => loadDossier() }, ["Tentar novamente"])
      : el("button", { class: "btn-primary", type: "button", onclick: () => renderConsulta(lastQuery) }, ["Tentar novamente"]);
  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("div", { class: "card message" }, [
        el("h2", { class: "message-title" }, [title]),
        el("p", { class: "message-body" }, [body]),
      ]),
      button,
    ]),
  );
}

// Sessão expirada (~15min) — o único caminho é refazer a consulta (a sessão nasce só de um lookup FOUND).
function renderExpired(): void {
  ownerSession = null;
  if (!root) return;
  root.replaceChildren(
    header(),
    el("main", { class: "screen" }, [
      el("div", { class: "card message" }, [
        el("h2", { class: "message-title" }, ["Consulta expirada"]),
        el("p", { class: "message-body" }, ["Sua consulta expirou por segurança. Refaça a consulta com a placa e o documento do proprietário."]),
      ]),
      el("button", { class: "btn-primary", type: "button", onclick: () => renderConsulta() }, ["Refazer consulta"]),
    ]),
  );
}

const paymentCode = new URLSearchParams(location.hash.slice(1)).get("pagamento");
if (paymentCode) {
  history.replaceState(null, "", location.pathname + location.search);
  void openPaymentLink(paymentCode);
} else {
  renderConsulta();
}

// Registro do service worker (PWA installable / offline-tolerante). Falha silenciosa não quebra a consulta.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
