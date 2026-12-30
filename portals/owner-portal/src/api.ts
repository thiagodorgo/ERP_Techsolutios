// Ω5P PR-16 — cliente do BFF público (owner-portal). Fluxo: /challenge → resolve o PoW no Web Worker → /lookup.
// A resposta NEGATIVA é uniforme (found:false); só FOUND traz o processo minimizado + a sessão (jose/JWE).

export type OwnerProcess = {
  readonly status: string;
  readonly statusLabel: string;
  readonly yardPublicName: string | null;
  readonly yardPublicAddress: string | null;
  readonly enteredAt: string | null;
  readonly totalDueLabel: string;
  readonly ownerNameMasked: string | null;
};

type Challenge = { readonly challengeId: string; readonly salt: string; readonly difficulty: number; readonly expiresAt: string };

export type LookupOutcome =
  | { readonly kind: "found"; readonly process: OwnerProcess; readonly session: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "error" };

async function requestChallenge(): Promise<Challenge> {
  const response = await fetch("/portal/v1/owner/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (!response.ok) throw new Error("challenge_request_failed");
  return (await response.json()).data as Challenge;
}

function solvePow(challenge: Challenge): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./pow-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ ok: boolean; solution?: string }>) => {
      worker.terminate();
      if (event.data.ok && event.data.solution) resolve(event.data.solution);
      else reject(new Error("pow_failed"));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("pow_worker_error"));
    };
    worker.postMessage({ salt: challenge.salt, difficulty: challenge.difficulty });
  });
}

// ── Ω5P PR-17 — dossiê detalhado + solicitar liberação (consomem a sessão JWE do lookup FOUND) ───────────────────
export type DossierChargeItem = {
  readonly kindLabel: string;
  readonly subtotalLabel: string;
  readonly dailyCount?: number;
  readonly capReachedLabel?: string;
};
export type DossierDeadline = { readonly label: string; readonly dueDate: string; readonly elapsedLabel: string };
export type DossierRequirement = { readonly label: string; readonly required: boolean };
// Ω5P PR-17b — cada item é uma foto MINIMIZADA real (opaqueRef consumível em GET /photos/:opaqueRef); a
// visualização (thumbnails/lightbox) fica para um PR de frontend subsequente (documentado — evita D-007).
export type DossierPhotoItem = { readonly opaqueRef: string; readonly capturedAtLabel: string };
export type OwnerDossier = {
  readonly status: string;
  readonly statusLabel: string;
  readonly yardPublicName: string | null;
  readonly yardPublicAddress: string | null;
  readonly enteredAt: string | null;
  readonly vehicle: { readonly brand: string | null; readonly model: string | null; readonly color: string | null; readonly year: number | null };
  readonly charges: { readonly items: readonly DossierChargeItem[]; readonly totalDueLabel: string };
  readonly deadlines: readonly DossierDeadline[];
  readonly requirements: readonly DossierRequirement[];
  readonly photos: { readonly sets: readonly DossierPhotoItem[]; readonly availabilityLabel: string };
};

// `session_invalid` (401) = a consulta expirou por segurança → o PWA pede refazer a consulta. Nunca guardamos a
// sessão em disco; ela vive só em memória durante a navegação.
export type DossierOutcome =
  | { readonly kind: "ok"; readonly dossier: OwnerDossier }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "error" };

export type ReleaseRequestOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "error" };

export type OwnerPayerInput = {
  readonly payerName: string;
  readonly payerDocument: string;
  readonly phone: string;
  readonly postalCode: string;
  readonly street: string;
  readonly number: string;
  readonly complement?: string;
  readonly neighborhood: string;
  readonly city: string;
  readonly state: string;
};

export type OwnerPayerOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "invalid" }
  | { readonly kind: "error" };

function authHeader(session: string): Record<string, string> {
  return { authorization: `Bearer ${session}` };
}

export type PaymentMethod = "pix" | "credit_card";

type PaymentAmounts = {
  readonly yardAmountLabel: string;
  readonly platformFeeLabel: string;
  readonly providerFeeLabel: string;
  readonly totalPayableLabel: string;
};

export type PaymentProjection = {
  readonly asOf: string;
  readonly items: readonly { label: string; quantity: number; subtotalLabel: string }[];
  readonly yardAmountLabel: string;
  readonly methods: Readonly<Record<PaymentMethod, PaymentAmounts | null>>;
};

export type PaymentIntent = PaymentAmounts & {
  readonly method: PaymentMethod;
  readonly status: string;
  readonly expiresAt: string;
  readonly pixCopyPaste?: string;
  readonly checkoutAvailable: boolean;
  readonly paidAmountLabel?: string;
  readonly paidAt?: string;
};

type PaymentFailure = "missing" | "session_invalid" | "rate_limited" | "conflict" | "unavailable" | "offline" | "checkout_window_blocked" | "error";
export type PaymentOutcome<T> = { readonly kind: "ok"; readonly data: T } | { readonly kind: PaymentFailure };

const PAYMENT_FAILURES: Readonly<Partial<Record<number, PaymentFailure>>> = {
  401: "session_invalid", 404: "missing", 409: "conflict", 422: "unavailable", 429: "rate_limited",
};

async function requestPayment<T>(
  path: string, session: string | undefined, signal: AbortSignal, body?: object,
  read?: (response: Response) => T,
): Promise<PaymentOutcome<T>> {
  try {
    const response = await fetch(`/portal/v1/owner/${path}`, {
      method: body ? "POST" : "GET",
      headers: { ...(session ? authHeader(session) : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) return { kind: PAYMENT_FAILURES[response.status] ?? "error" };
    if (read) return { kind: "ok", data: read(response) };
    return { kind: "ok", data: (await response.json()).data as T };
  } catch {
    return { kind: navigator.onLine === false ? "offline" : "error" };
  }
}

export function fetchPaymentProjection(session: string, signal: AbortSignal) {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", dateStyle: "short" }).format(new Date());
  return requestPayment<PaymentProjection>(`payment-projection?${new URLSearchParams({ asOf: date })}`, session, signal);
}

export function fetchPaymentIntent(session: string, signal: AbortSignal) {
  return requestPayment<PaymentIntent>("payment-intent", session, signal);
}

export function requeryPaymentIntent(session: string, signal: AbortSignal) {
  return requestPayment<PaymentIntent>("payment-intent/requery", session, signal, {});
}

export function submitPaymentIntent(session: string, method: PaymentMethod, clientActionId: string, signal: AbortSignal) {
  return requestPayment<PaymentIntent>("payment-intent", session, signal, { method, client_action_id: clientActionId });
}

export async function followPaymentCheckout(session: string, signal: AbortSignal): Promise<PaymentOutcome<void>> {
  if (signal.aborted) return { kind: "error" };
  const checkout = window.open("about:blank", "_blank");
  if (!checkout) return { kind: "checkout_window_blocked" };
  checkout.opener = null;
  const result = await requestPayment("payment-intent/checkout-handoff", session, signal, {},
    response => response.headers.get("X-Owner-Checkout-Passage"));
  try {
    if (checkout.closed || checkout.location.href !== "about:blank") return { kind: "error" };
    if (signal.aborted || result.kind !== "ok" || !result.data) {
      checkout.close();
      return result.kind === "ok" ? { kind: "error" } : result;
    }
    const page = checkout.document;
    const form = page.createElement("form");
    form.method = "POST";
    form.action = new URL("/portal/v1/owner/payment-intent/checkout", window.location.origin).href;
    for (const [name, value] of Object.entries({ passage: result.data, session })) {
      const input = page.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      form.appendChild(input);
    }
    page.body.appendChild(form);
    try { form.submit(); } finally { form.remove(); }
  } catch {
    return { kind: "error" };
  }
  return { kind: "ok", data: undefined };
}

export function exchangePaymentLink(code: string, signal: AbortSignal) {
  return requestPayment<{ session: string }>("qr-session", undefined, signal, { code });
}

export async function fetchDossier(session: string): Promise<DossierOutcome> {
  try {
    const response = await fetch("/portal/v1/owner/dossier", { method: "GET", headers: authHeader(session) });
    if (response.status === 401) return { kind: "session_invalid" };
    if (response.status === 429) return { kind: "rate_limited" };
    if (!response.ok) return { kind: "error" };
    return { kind: "ok", dossier: (await response.json()).data as OwnerDossier };
  } catch {
    return { kind: "error" };
  }
}

export async function submitReleaseRequest(session: string, note: string): Promise<ReleaseRequestOutcome> {
  try {
    const response = await fetch("/portal/v1/owner/release-request", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(session) },
      body: JSON.stringify(note.trim().length > 0 ? { note: note.trim() } : {}),
    });
    if (response.status === 401) return { kind: "session_invalid" };
    if (response.status === 429) return { kind: "rate_limited" };
    if (!response.ok) return { kind: "error" };
    return { kind: "ok" };
  } catch {
    return { kind: "error" };
  }
}

/** `onConflict` avisa a tela do 409 sem mudar o contrato do desfecho, que continua `error`. */
export async function submitPayer(session: string, payer: OwnerPayerInput, onConflict?: () => void): Promise<OwnerPayerOutcome> {
  try {
    const response = await fetch("/portal/v1/owner/payer", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(session) },
      body: JSON.stringify({
        payerName: payer.payerName,
        payerDocument: payer.payerDocument,
        phone: payer.phone,
        postalCode: payer.postalCode,
        street: payer.street,
        number: payer.number,
        complement: payer.complement,
        neighborhood: payer.neighborhood,
        city: payer.city,
        state: payer.state,
      }),
    });

    if (response.status === 401) return { kind: "session_invalid" };
    if (response.status === 429) return { kind: "rate_limited" };
    if (response.status === 400) return { kind: "invalid" };
    if (response.status === 409) onConflict?.();
    if (!response.ok) return { kind: "error" };
    const payload = (await response.json()) as { data?: { received?: boolean } };
    return payload.data?.received === true ? { kind: "ok" } : { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export async function lookupVehicle(plate: string, ownerDocument: string): Promise<LookupOutcome> {
  try {
    const challenge = await requestChallenge();
    const solution = await solvePow(challenge);
    const response = await fetch("/portal/v1/owner/lookup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plate, ownerDocument, challengeId: challenge.challengeId, solution }),
    });
    if (response.status === 429) return { kind: "rate_limited" };
    if (!response.ok) return { kind: "error" };
    const data = (await response.json()).data as {
      found: boolean;
      process: OwnerProcess | null;
      session: string | null;
    };
    if (data.found && data.process && data.session) {
      return { kind: "found", process: data.process, session: data.session };
    }
    return { kind: "not_found" };
  } catch {
    return { kind: "error" };
  }
}
