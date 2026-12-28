// B-LEG-M01-13 · 13a2 — adaptador HTTP CheckTudo para a ficha sintética. Contrato medido:
// plano-B-LEG-M01-13.md, ficha `api13a2-claude-2035` §1 (:1516-1534), §3 ct1-ct3 e §4 (:1561-1577);
// EMENDA-13A2-DEEPSEEK-2017 P-1 item 5 (timeout → `.name` /timeout/i; qualquer outra falha →
// `provider_unavailable` pela redução safeFailureReason/publicFailureReason do serviço).
//
//  - Autenticação sintética (Q-13A2-4 opção A): `POST {baseUrl}/auth/login` com {username,password}
//    → token em `body.token`; o token fica SÓ em memória, com validade (JWT medido: 24 h), renovação
//    no 401 UMA vez e 2º 401 = erro (ficha §4).
//  - Consulta: `POST {baseUrl}/api/vehicle/{idConta}` com `Authorization` = token CRU (sem prefixo
//    Bearer) e corpo {querycode, duplicity:true, keys:{placa}} (ficha §1); 4 = Base Estadual (BIN),
//    2070 = Proprietário Atual.
//  - `fetch` nativo + `AbortSignal.timeout` + `redirect:"manual"` (modelo billing-http.client.ts);
//    3xx vira erro sanitizado, nunca seguido.
//  - Credencial, token, `idConta` e endereço do provedor NUNCA aparecem na saída, no `opaqueResult`,
//    em log ou em erro: as mensagens são fixas, sem concatenação de valor dinâmico.
//  - "Não encontrado" só na forma que a ficha permite (`body.error == null` com `data` ausente/vazio),
//    fail-closed e PROVISÓRIA até a 1ª consulta de prova ligada (R2-3 passo 6) — a regra mora nos
//    decodificadores compostos aqui; `body.error ≠ null` é erro do provedor, nunca ausência.
//  - Este arquivo não lê `env`: o contrato de composição fica na fábrica (fatia d1nchecktudofabrica).

import { decodeChecktudoOwnerResponse } from "./checktudo-owner-response.js";
import { decodeChecktudoVehicleResponse } from "./checktudo-vehicle-response.js";
import type { VehicleRegistryLookupResult, VehicleRegistryProvider } from "./external-lookup.types.js";
import type { VehicleRegistryVehicleResult } from "./external-vehicle-lookup.types.js";

/** Contrato de composição: a fábrica monta a partir de env/cofre (Q-13A2-4 A); nada aqui lê ambiente. */
export type HttpVehicleRegistryConfig = {
  /** Endereço do provedor; nunca aparece em saída, log ou erro. */
  readonly baseUrl: string;
  /** `idConta` do caminho `/api/vehicle/{idConta}` (ficha §0 item 5); valor de configuração, nunca do repositório. */
  readonly accountId: string;
  /** Credencial de login da conta (ficha §1): o adaptador faz login e renova o token no 401. */
  readonly username: string;
  readonly password: string;
  /** Custo unitário CONFIGURADO (decimal, até 6 casas); custo desconhecido nunca vira zero → ready=false. */
  readonly ownerUnitCost?: string;
  readonly vehicleUnitCost?: string;
  /** Timeout por requisição; padrão 8000 ms (o contorno 1000–30000 é da camada de env, R2-2). */
  readonly timeoutMs?: number;
  /** Validade do token em memória; padrão 24 h (validade JWT medida na ficha §0 item 3). */
  readonly tokenTtlMs?: number;
  /** Relógio injetável (testes determinísticos, sem sleep); padrão Date.now. */
  readonly now?: () => number;
};

const DEFAULT_TIMEOUT_MS = 8000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Códigos de produto do velho (ficha §1). */
const VEHICLE_QUERYCODE = 4;
const OWNER_QUERYCODE = 2070;
const COST_PATTERN = /^\d{1,13}(\.\d{1,6})?$/;

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const nonEmptyText = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const normalizePlate = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
const envelopeCod = (envelope: unknown): number | null => record(envelope) && record(envelope.status) && typeof envelope.status.cod === "number" ? envelope.status.cod : null;

export class HttpVehicleRegistryProvider implements VehicleRegistryProvider {
  readonly ready: boolean;
  /** Texto estável, sem segredo nem endereço. */
  readonly source = "vehicle_registry_checktudo_http_m01_13";
  /** Custo configurado, como dado; `""` quando desconhecido (nunca zero — §5 L166). */
  readonly unitCost: string;
  readonly vehicleUnitCost: string;
  readonly currency = "BRL";
  readonly #baseUrl: string;
  readonly #accountId: string;
  readonly #username: string;
  readonly #password: string;
  readonly #timeoutMs: number;
  readonly #tokenTtlMs: number;
  readonly #now: () => number;
  /** Token de sessão, SÓ em memória, com validade (ficha §0 item 3). */
  #session: { readonly token: string; readonly expiresAt: number } | null = null;

  constructor(config: HttpVehicleRegistryConfig) {
    const baseUrl = nonEmptyText(config.baseUrl)?.replace(/\/+$/, "") ?? "";
    let baseUrlOk = false;
    try {
      const parsed = new URL(baseUrl);
      baseUrlOk = parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      baseUrlOk = false;
    }
    this.#baseUrl = baseUrl;
    this.#accountId = nonEmptyText(config.accountId) ?? "";
    this.#username = nonEmptyText(config.username) ?? "";
    this.#password = typeof config.password === "string" ? config.password : "";
    this.unitCost = typeof config.ownerUnitCost === "string" && COST_PATTERN.test(config.ownerUnitCost.trim()) ? config.ownerUnitCost.trim() : "";
    this.vehicleUnitCost = typeof config.vehicleUnitCost === "string" && COST_PATTERN.test(config.vehicleUnitCost.trim()) ? config.vehicleUnitCost.trim() : "";
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const tokenTtlMs = config.tokenTtlMs ?? DAY_MS;
    this.#timeoutMs = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
    this.#tokenTtlMs = Number.isInteger(tokenTtlMs) && tokenTtlMs > 0 ? tokenTtlMs : 0;
    this.#now = typeof config.now === "function" ? config.now : () => Date.now();
    this.ready = baseUrlOk && this.#accountId !== "" && this.#username !== "" && this.#password !== ""
      && this.unitCost !== "" && this.vehicleUnitCost !== "" && this.#timeoutMs > 0 && this.#tokenTtlMs > 0;
  }

  async lookupOwnerByPlate(plate: string): Promise<VehicleRegistryLookupResult> {
    return decodeChecktudoOwnerResponse(await this.#query(OWNER_QUERYCODE, plate));
  }

  async lookupVehicleByPlate(plate: string): Promise<VehicleRegistryVehicleResult> {
    return decodeChecktudoVehicleResponse(await this.#query(VEHICLE_QUERYCODE, plate));
  }

  /**
   * Consulta com autenticação sintética: token válido em memória → POST; 401 → descarta o token,
   * renova UMA vez e repete; 2º 401 = erro (ficha §1 "Erro de autenticação" e §4). O envelope de
   * sucesso (status.cod 200) segue para o decodificador se não ecoar credencial ou endereço.
   */
  async #query(querycode: number, plate: string): Promise<Readonly<Record<string, unknown>>> {
    if (!this.ready) throw new Error("checktudo_provider_not_ready");
    const url = `${this.#baseUrl}/api/vehicle/${encodeURIComponent(this.#accountId)}`;
    for (let attempt = 0; ; attempt += 1) {
      const token = this.#session !== null && this.#session.expiresAt > this.#now() ? this.#session.token : await this.#login();
      const response = await this.#post(url, { querycode, duplicity: true, keys: { placa: plate } }, { Authorization: token });
      if (response.status === 401) {
        this.#session = null;
        if (attempt >= 1) throw new Error("checktudo_unauthorized");
        continue;
      }
      if (response.status < 200 || response.status >= 300) throw new Error("checktudo_http_error");
      const envelope = response.json;
      if (!record(envelope)) throw new Error("checktudo_malformed_response");
      if (envelopeCod(envelope) !== 200) throw new Error("checktudo_invalid_envelope");
      const serialized = JSON.stringify(envelope);
      const protectedValues = [this.#username, this.#password, this.#baseUrl, token];
      if (protectedValues.some((value) => serialized.includes(JSON.stringify(value).slice(1, -1)))) {
        throw new Error("checktudo_sensitive_response");
      }
      this.#assertPlateEcho(envelope, plate);
      return envelope;
    }
  }

  /** Login (ficha §1): sucesso exige HTTP 2xx, `status.cod` 200 e `body.token` não vazio; o token vale `tokenTtlMs` em memória. */
  async #login(): Promise<string> {
    const response = await this.#post(`${this.#baseUrl}/auth/login`, { username: this.#username, password: this.#password });
    const envelope = response.json;
    const token = response.status >= 200 && response.status < 300 && record(envelope) && record(envelope.body) ? nonEmptyText(envelope.body.token) : null;
    if (token === null || envelopeCod(envelope) !== 200) throw new Error("checktudo_login_failed");
    this.#session = { token, expiresAt: this.#now() + this.#tokenTtlMs };
    return token;
  }

  /** `fetch` nativo + `AbortSignal.timeout`, `redirect:"manual"` (modelo billing-http.client.ts). Mensagens fixas: nunca URL, credencial ou token. */
  async #post(url: string, body: unknown, headers?: Readonly<Record<string, string>>): Promise<{ readonly status: number; readonly json: unknown }> {
    let response: globalThis.Response;
    let text: string;
    const signal = AbortSignal.timeout(this.#timeoutMs);
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        redirect: "manual",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return { status: response.status, json: null };
      }
      text = await response.text();
    } catch {
      if (signal.aborted) {
        // A camada de serviço reduz pelo `.name` (safeFailureReason): "TimeoutError" publica `timeout`.
        throw Object.assign(new Error("checktudo_request_timeout"), { name: "TimeoutError" });
      }
      throw new Error("checktudo_network_error");
    }
    try {
      return { status: response.status, json: text ? (JSON.parse(text) as unknown) : null };
    } catch {
      return { status: response.status, json: null };
    }
  }

  /** Placa ecoada divergente da consultada → erro fail-closed (EMENDA-13A2 P-1 item 5). */
  #assertPlateEcho(envelope: Readonly<Record<string, unknown>>, plate: string): void {
    const body = envelope.body;
    if (!record(body) || !record(body.headerInfos) || !record(body.headerInfos.keys)) return;
    const echoed = body.headerInfos.keys.placa;
    if (typeof echoed === "string" && echoed.trim() && normalizePlate(echoed) !== normalizePlate(plate)) throw new Error("checktudo_plate_divergence");
  }
}
