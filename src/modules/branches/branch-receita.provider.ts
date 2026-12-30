import { isValidCnpj } from "./branch.validators.js";
import type { ReceitaCnpjAnswer, ReceitaCnpjProvider, SerproCnpjSecret, SerproCnpjSecretReader } from "./branch-receita.types.js";

export type SerproCnpjProviderOptions = {
  readonly enabled?: boolean;
  readonly baseUrl?: string;
  readonly tokenUrl?: string;
  readonly readSecret?: SerproCnpjSecretReader;
  readonly fetchImpl?: typeof fetch;
};

const unavailable = (billed = false): ReceitaCnpjAnswer => ({ status: 503, billed });
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

function httpsUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      ? url.toString().replace(/\/+$/, "") : null;
  } catch { return null; }
}

export function buildSerproAuthHeader(secret: SerproCnpjSecret): string {
  return `Basic ${Buffer.from(`${secret.consumerKey}:${secret.consumerSecret}`, "utf8").toString("base64")}`;
}

/**
 * Serpro Consulta CNPJ Básica V2. Contrato público: /documentacao/consulta-cnpj/pt/quick_start/
 * e /documentacao/dist/swaggers/api-cnpj-df-v2.yaml, no APICenter do Serpro.
 * Construir não consulta. Flag ausente e leitor de cofre ausente mantêm a porta desligada.
 * Nenhuma repetição automática da consulta paga; corpo bruto e segredo nunca saem do adaptador.
 */
export class SerproCnpjProvider implements ReceitaCnpjProvider {
  readonly ready: boolean;
  readonly #baseUrl: string | null;
  readonly #tokenUrl: string | null;
  readonly #readSecret: SerproCnpjSecretReader | undefined;
  readonly #fetch: typeof fetch;

  constructor(options: SerproCnpjProviderOptions = {}) {
    this.#baseUrl = httpsUrl(options.baseUrl);
    this.#tokenUrl = httpsUrl(options.tokenUrl ?? "https://gateway.apiserpro.serpro.gov.br/token");
    this.#readSecret = options.readSecret;
    this.#fetch = options.fetchImpl ?? fetch;
    this.ready = options.enabled === true && this.#baseUrl !== null && this.#tokenUrl !== null && !!this.#readSecret;
  }

  async lookup(cnpj: string, signal: AbortSignal): Promise<ReceitaCnpjAnswer> {
    if (!this.ready || signal.aborted || !isValidCnpj(cnpj)) return unavailable();
    let billed = false;
    try {
      const secret = await this.#readSecret!(signal);
      if (signal.aborted || !secret || !text(secret.consumerKey) || !text(secret.consumerSecret)) return unavailable();
      const auth = buildSerproAuthHeader(secret);
      const authentication = await this.#fetch(this.#tokenUrl!, {
        method: "POST", signal, redirect: "error",
        headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: "grant_type=client_credentials",
      });
      if (!authentication.ok) {
        await authentication.body?.cancel();
        return unavailable();
      }
      const token = record(await authentication.json());
      const accessToken = text(token.access_token);
      if (signal.aborted || !accessToken || token.token_type !== "Bearer") return unavailable();
      const response = await this.#fetch(`${this.#baseUrl}/basica/${cnpj}`, {
        method: "GET", signal, redirect: "error",
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      billed = [200, 206, 404].includes(response.status);
      if (![200, 206].includes(response.status)) {
        await response.body?.cancel();
        return response.status === 404 ? { status: 404, billed: true } : unavailable();
      }
      const result = projectSerpro(await response.json(), cnpj);
      if (signal.aborted || !result) return unavailable(billed);
      const serialized = JSON.stringify(result);
      if ([secret.consumerKey, secret.consumerSecret, auth, accessToken].some(value => serialized.includes(JSON.stringify(value).slice(1, -1)))) return unavailable(billed);
      return { status: response.status, billed, result };
    } catch {
      return unavailable(billed);
    }
  }
}

const SITUATIONS: Readonly<Record<string, string>> = {
  "01": "NULA", "02": "ATIVA", "03": "SUSPENSA", "04": "INAPTA", "08": "BAIXADA",
};

function projectSerpro(value: unknown, cnpj: string): Record<string, unknown> | null {
  const raw = record(value);
  const situation = record(raw.situacaoCadastral);
  const code = text(situation.codigo);
  const date = text(situation.data);
  if (raw.ni !== cnpj || !code || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return null;
  const address = record(raw.endereco);
  const cnae = record(raw.cnaePrincipal);
  return {
    cnpj, legalName: text(raw.nomeEmpresarial), tradeName: text(raw.nomeFantasia),
    address: {
      street: [text(address.tipoLogradouro), text(address.logradouro)].filter(Boolean).join(" ") || null,
      number: text(address.numero), complement: text(address.complemento), district: text(address.bairro),
      postalCode: text(address.cep), city: text(record(address.municipio).descricao), state: text(address.uf),
      // Código de município da RFB não é presumido IBGE. O cadastro resolve o município pela porta geográfica.
      ibgeCode: null,
    },
    primaryCnae: { code: text(cnae.codigo), description: text(cnae.descricao) },
    situation: { status: SITUATIONS[code] ?? code.toUpperCase(), statusDate: date },
  };
}
