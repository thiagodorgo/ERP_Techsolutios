import { createHash } from "node:crypto";

import { config } from "dotenv";
import { z } from "zod";

import { SNIFFABLE_MIME_TYPES, type SniffableMimeType } from "../modules/evidence/content-sniff.js";
import { parseVaultKey } from "../modules/subscription-billing/vault/vault-keys.js";
import { storageDurabilityProblems } from "./storage-durability.js";

config();

/**
 * B-O6R-07b (EMENDA E1·4) — a allowlist DEFAULT do storage de anexos, em UM lugar só.
 *
 * Ela era um literal repetível: o `??` que resolve a allowlist efetiva o escrevia inline, e o gate de
 * boot precisaria escrevê-lo de novo. Duas cópias da mesma verdade de segurança divergem — foi assim
 * que o gate original ficou lendo UMA das DUAS chaves de env. Aqui a cadeia
 * `NOVA ?? LEGADA ?? DEFAULT` é a mesma nos dois pontos, com esta constante no fim das duas.
 *
 * O conteúdo é exatamente `SNIFFABLE_MIME_TYPES` — a allowlist default é, por construção, o conjunto que
 * o sniff sabe verificar. Se algum dia divergirem, o próprio gate G-EVIDENCE-SNIFFABLE recusa o boot.
 */
export const DEFAULT_CHECKLIST_STORAGE_ALLOWED_MIME_TYPES = SNIFFABLE_MIME_TYPES.join(",");

/**
 * Flag booleana de ambiente parseada de forma ESTRITA. `z.coerce.boolean()` usa `Boolean(value)`,
 * então a string `"false"` (não-vazia) vira `true` — um footgun que já ligou geocoding por engano.
 * Aqui só `true`/`1`/`yes`/`on` (case-insensitive) contam como verdadeiro; qualquer outra coisa é falso.
 */
/** Lista separada por vírgula, sem espaços nem itens vazios. */
function commaSeparated(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

export function booleanFlag(defaultValue: boolean) {
  return z
    .union([z.boolean(), z.string()])
    .default(defaultValue)
    .transform((value) => {
      if (typeof value === "boolean") return value;
      return ["true", "1", "yes", "on"].includes(value.trim().toLowerCase());
    });
}

/** Variável de ambiente declarada vazia (`X=`) conta como ausente: cai no default em vez de virar 0. */
function emptyToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

/** B-LEG-M01-13 · R2-2 — forma mínima do ambiente para decidir o provedor da consulta externa de placa. */
export type VehicleRegistryEnvShape = {
  readonly VEHICLE_REGISTRY_ENABLED: boolean;
  readonly VEHICLE_REGISTRY_BASE_URL: string;
  readonly VEHICLE_REGISTRY_ACCOUNT_ID: string;
  readonly VEHICLE_REGISTRY_USERNAME: string;
  readonly VEHICLE_REGISTRY_PASSWORD: string;
  readonly VEHICLE_REGISTRY_OWNER_UNIT_COST: string;
  readonly VEHICLE_REGISTRY_VEHICLE_UNIT_COST: string;
  readonly VEHICLE_REGISTRY_TIMEOUT_MS: number;
};

/** Custo unitário decimal (até 6 casas) — a mesma regra do `HttpVehicleRegistryProvider` (13a2). */
const VEHICLE_REGISTRY_COST_PATTERN = /^\d{1,13}(\.\d{1,6})?$/;

/**
 * R2-2 (EM-FECHA-PATIO-R2-2112): configuração COMPLETA = endereço http(s), idConta, credencial e os
 * DOIS custos unitários decimais válidos. Custo ausente/inválido nunca vira zero: a combinação fica
 * incompleta — em produção com a flag ligada a subida é recusada (portão no `superRefine`) e a
 * fábrica mantém o provedor pendente (503 `provider_unavailable` antes de reservar cota, zero
 * requisição externa). Reutilizada pela fábrica para não duplicar a regra de pronto.
 */
export function vehicleRegistryReady(value: Omit<VehicleRegistryEnvShape, "VEHICLE_REGISTRY_ENABLED" | "VEHICLE_REGISTRY_TIMEOUT_MS">): boolean {
  let baseUrlOk = false;
  try {
    const parsed = new URL(value.VEHICLE_REGISTRY_BASE_URL);
    baseUrlOk = parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    baseUrlOk = false;
  }
  return baseUrlOk
    && value.VEHICLE_REGISTRY_ACCOUNT_ID !== ""
    && value.VEHICLE_REGISTRY_USERNAME !== ""
    && value.VEHICLE_REGISTRY_PASSWORD !== ""
    && VEHICLE_REGISTRY_COST_PATTERN.test(value.VEHICLE_REGISTRY_OWNER_UNIT_COST)
    && VEHICLE_REGISTRY_COST_PATTERN.test(value.VEHICLE_REGISTRY_VEHICLE_UNIT_COST);
}

/**
 * G5 (Ω6R-DAT-001) — NOMES que, em PRODUÇÃO, significam "a fila de jobs vive dentro deste
 * contêiner/máquina". Todos causam o mesmo dano: fila por instância, não compartilhada, e o que
 * estiver enfileirado morre no restart.
 *
 * Esta lista cobre a metade do problema que é NOME, e só ela: `localhost`, o loopback IPv6 `::1`,
 * o não-especificado IPv6 `::` (gêmeo do `0.0.0.0` — como destino de conexão cai no loopback) e os
 * nomes que o Docker Desktop resolve para a máquina do desenvolvedor (no compose local isso aponta
 * a fila de "produção" para o laptop de quem subiu). `127.0.0.1` e `0.0.0.0` ficam aqui por serem o
 * par original do gate, embora hoje sejam redundantes: a decisão por ENDEREÇO abaixo já os recusa.
 *
 * A comparação acontece DEPOIS da normalização (`normalizeHostname`), então `LOCALHOST.` e
 * `localhost.` — mesmo destino, com o ponto da raiz do FQDN — caem aqui também.
 *
 * O que NÃO entra: nome de serviço (`redis://redis:6379`) e host interno — é assim que se declara um
 * Redis compartilhado, e recusá-lo transformaria o gate num impedimento a deploy legítimo.
 */
const PRODUCTION_FORBIDDEN_REDIS_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "::",
  "host.docker.internal",
  "gateway.docker.internal",
]);

/** Rótulo com FORMA numérica aceita pelo `inet_aton`: decimal, octal (`0` à frente) ou hex (`0x`). */
const IPV4_NUMERIC_LABEL = /^(?:0x[0-9a-f]+|[0-9]+)$/i;

type IPv4Parse =
  /** Rótulos numéricos que FORMAM endereço: `value` são os 32 bits. */
  | { kind: "address"; value: number }
  /** Rótulos TODOS numéricos que NÃO formam endereço (`127.0.0.256`, `1.2.3.4.5`, `127.09`). */
  | { kind: "malformed" }
  /** Tem rótulo não-numérico: é NOME (`redis`, `127-cache.interno.exemplo.com`), não literal IPv4. */
  | { kind: "not-numeric" };

/** Um rótulo numérico → seu valor, ou `null` quando a forma é inválida (ex.: octal com 8/9). */
function parseIPv4Label(label: string): number | null {
  let value: number;
  if (/^0x[0-9a-f]+$/i.test(label)) value = Number.parseInt(label.slice(2), 16);
  else if (/^0[0-9]+$/.test(label)) {
    if (!/^0[0-7]+$/.test(label)) return null; // `09` não é octal — o inet_aton também recusa
    value = Number.parseInt(label.slice(1), 8);
  } else if (/^[0-9]+$/.test(label)) value = Number.parseInt(label, 10);
  else return null;

  return Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff ? value : null;
}

/**
 * Literal IPv4 nas QUATRO formas legais do `inet_aton` — `a`, `a.b`, `a.b.c`, `a.b.c.d` — com cada
 * parte em decimal, octal ou hexadecimal. Decidir por LITERAL DE QUATRO OCTETOS (o que o gate fazia)
 * deixava passar `127.1`, `127.0.1`, `2130706433`, `0177.0.0.1` e `0x7f000001`: todas notações que o
 * resolvedor do sistema traduz para 127.0.0.1. Aqui elas viram o mesmo inteiro de 32 bits e são
 * decididas por ENDEREÇO, uma vez só.
 */
function parseIPv4(host: string): IPv4Parse {
  const labels = host.split(".");
  if (!labels.every((label) => IPV4_NUMERIC_LABEL.test(label))) return { kind: "not-numeric" };
  if (labels.length > 4) return { kind: "malformed" };

  const values: number[] = [];
  for (const label of labels) {
    const value = parseIPv4Label(label);
    if (value === null) return { kind: "malformed" };
    values.push(value);
  }

  // A última parte absorve os octetos que não foram escritos (`127.1` = 127.0.0.1); as anteriores
  // são um octeto cada.
  const leading = values.slice(0, -1);
  const last = values[values.length - 1];
  if (leading.some((value) => value > 255)) return { kind: "malformed" };
  if (last >= 256 ** (4 - leading.length)) return { kind: "malformed" };

  const address = leading.reduce((total, value, index) => total + value * 256 ** (3 - index), last);
  return { kind: "address", value: address >>> 0 };
}

/**
 * IPv4 embutido num IPv6 IPv4-MAPEADO (`::ffff:a.b.c.d`). ATENÇÃO ao que o parser de URL devolve:
 * `new URL("redis://[::ffff:127.0.0.1]:6379").hostname` é `[::ffff:7f00:1]` — a forma COMPRIMIDA,
 * com os 32 bits do IPv4 já convertidos em dois grupos hexadecimais. Por isso a leitura é feita a
 * partir dela, e não da string original.
 *
 * NÃO cobre IPv4 embutido sob OUTROS prefixos — IPv4-translated (`::ffff:0:7f00:1`) e NAT64
 * (`64:ff9b::7f00:1`), ambos medidos ACEITOS. Ficam de fora por decisão consciente: nenhum deles
 * chega a um destino sem um tradutor SIIT/NAT64 na frente, que não é o caso do loopback de um
 * contêiner. Registrado como pendência, não como cobertura.
 */
function parseIPv4MappedIPv6(host: string): number | null {
  const mapped = /^::ffff:(.+)$/i.exec(host);
  if (!mapped) return null;

  const compressed = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped[1]);
  if (compressed) {
    return ((Number.parseInt(compressed[1], 16) << 16) | Number.parseInt(compressed[2], 16)) >>> 0;
  }

  const dotted = parseIPv4(mapped[1]);
  return dotted.kind === "address" ? dotted.value : null;
}

/** 127.0.0.0/8 (o bloco INTEIRO, decidido pelo primeiro octeto) e o não-especificado 0.0.0.0. */
function isLoopbackOrUnspecified(address: number): boolean {
  return address >>> 24 === 127 || address === 0;
}

/**
 * Hostname como o `new URL(...)` o devolve → forma comparável. Três normalizações, cada uma fechando
 * uma fuga MEDIDA: colchetes de IPv6 (`[::1]`), o ponto final da raiz do FQDN (`localhost.` e
 * `127.0.0.1.` são o MESMO destino que sem ele) e escape percentual (`127%2E0%2E0%2E1` — host algum
 * legítimo traz `%`).
 */
function normalizeHostname(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.includes("%")) {
    try {
      host = decodeURIComponent(host).toLowerCase();
    } catch {
      /* escape inválido: segue com a forma crua, que não casa com nada legítimo */
    }
  }
  return host
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.+$/, "");
}

/**
 * Hostname que o gate recusa em produção. A decisão é por ENDEREÇO, não por literal escrito:
 *
 * 1. host VAZIO → recusa. É o que fazia o gate falhar ABERTO: sobra quando `new URL(...)` lança (URL
 *    malformada) e também quando a URL é válida mas NÃO TEM HOST — `redis:6379` passa por `.url()` e
 *    foi medido ACEITO. Nunca é destino legítimo; é "não sei para onde isto aponta", e não-sei é recusa.
 * 2. NOME na lista acima (já normalizado) → recusa.
 * 3. IPv6 IPv4-mapeado (`::ffff:…`) → decide pelo IPv4 embutido.
 * 4. host todo formado por rótulos NUMÉRICOS → recusa se o endereço cair em 127.0.0.0/8 ou for
 *    0.0.0.0, em QUALQUER notação do `inet_aton`; e recusa também quando os rótulos são todos
 *    numéricos mas não formam endereço válido (`127.0.0.256`) — nome DNS legítimo não é só dígitos e
 *    pontos, então vale a mesma doutrina do host vazio.
 * 5. qualquer outro NOME → ACEITA. É assim que se declara um Redis compartilhado (`redis://redis:6379`,
 *    `redis://cache.interno.exemplo.com:6379`), inclusive nomes que só PARECEM loopback
 *    (`127-cache.interno.exemplo.com`).
 *
 * O que este predicado NÃO decide, e não afirma decidir: host que só se revela loopback na RESOLUÇÃO
 * (alias de `/etc/hosts` como `localhost.localdomain`, DNS curinga como `127.0.0.1.nip.io`) — exigiria
 * resolver DNS no boot, que este gate não faz; e o IPv4 embutido sob prefixo diferente de `::ffff:`
 * (ver `parseIPv4MappedIPv6`). Ambos ficam como pendência declarada.
 */
function isRedisHostRefusedInProduction(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (host === "") return true;
  if (PRODUCTION_FORBIDDEN_REDIS_HOSTS.has(host)) return true;

  const mapped = parseIPv4MappedIPv6(host);
  if (mapped !== null) return isLoopbackOrUnspecified(mapped);

  const parsed = parseIPv4(host);
  if (parsed.kind === "address") return isLoopbackOrUnspecified(parsed.value);
  return parsed.kind === "malformed";
}

function isRealCivilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const reconstructed = new Date(Date.UTC(year, month - 1, day));
  return (
    reconstructed.getUTCFullYear() === year &&
    reconstructed.getUTCMonth() === month - 1 &&
    reconstructed.getUTCDate() === day
  );
}

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.string().default("info"),
  LEGACY_M14_CUTOVER_DATE: z.string().trim().refine(isRealCivilDate, "Data civil inválida.").optional(),
  // Volta depois da abertura: duração máxima de um trabalho em curso. Ausente = a captura fica pendente.
  LEGACY_M14_ROLLBACK_MAX_WORK_SECONDS: z.coerce.number().int().min(60).max(86_400).optional(),
  // P-SAN-CORS (Ω-INFRA-3) — allowlist de origens (CSV). Vazio = permissivo (reflete a origem da
  // requisição) em dev/test; em PRODUÇÃO o gate abaixo exige allowlist explícita sem curinga.
  CORS_ORIGIN: z.string().trim().default(""),
  CORE_SAAS_PERSISTENCE: z.enum(["memory", "prisma"]).default("memory"),
  // B-O6R-05 (Ω6R-DAT-001) — a URL do Postgres entra no schema para que o gate de produção possa EXIGIR SUA
  // PRESENÇA. Antes ela só era lida direto de `process.env` em `src/database/prisma.ts`, então o boot em
  // produção aceitava CORE_SAAS_PERSISTENCE=prisma com a URL vazia e só quebrava no primeiro acesso ao banco.
  //
  // O QUE ESTE CAMPO **NÃO** FAZ, dito porque a junta do PR pediu (ressalva do `agente-dba-guardiao`): ele
  // valida apenas **presença não-vazia** — não a forma da URL nem o host. Em produção, `DATABASE_URL=x` ou uma
  // URL apontando para o loopback do contêiner PASSAM no boot. É assimetria consciente com o `REDIS_URL`
  // vizinho, que recebe forma **e** endereço: o P0 aqui era a perda SILENCIOSA de identidade, e essa fecha com
  // presença (o G1 impede memória, o gate abaixo impede vazio); URL malformada quebra alto no primeiro acesso,
  // que é ruído, não perda de dado. Fechar a assimetria é `P-O6R-B05-DATABASE-URL-SEM-FORMA-NEM-HOST`.
  //
  // Default "" (e não `.optional()`) porque dev/test em modo memory legitimamente não têm banco.
  // `src/database/prisma.ts` segue lendo `process.env` — nenhum consumidor muda.
  DATABASE_URL: z.string().trim().default(""),
  // Ω4C PR-04 (D-Ω4C-NOTIF-SCHEDULER) — liga o worker in-process (job.worker.ts). Default DESLIGADO: com false o
  // loop de jobs NÃO sobe (CI/testes que importam app.ts nunca disparam o scheduler). Só com true ∧
  // persistence=prisma o server.ts inicia o worker + enfileira o 1º `notifications.scan-due`. Usa booleanFlag
  // (parse ESTRITO: só true/1/yes/on → verdadeiro; "false" continua false, sem o footgun do z.coerce.boolean).
  JOBS_WORKER_ENABLED: booleanFlag(false),
  ATTACHMENT_PURGE_WORKER_ENABLED: booleanFlag(false),
  // B-NFSE-NACIONAL — o worker ainda exige uma dependência nacional apta para consulta.
  NFSE_NATIONAL_ENABLED: booleanFlag(false),
  NFSE_PRIVATE_PROVIDERS_ENABLED: booleanFlag(false),
  // B-O6R-05 (Ω6R-DAT-001) — o default `redis://localhost:6379` NO SCHEMA tornava indistinguíveis "o operador
  // escolheu localhost" e "ninguém declarou nada": produção que omitisse REDIS_URL parseava e apontava a fila
  // (e o heartbeat do worker) para o próprio contêiner. Agora o campo é `.optional()` e o default de dev vive
  // no EXPORT — espelho exato do padrão do JWT_SECRET (optional no schema, `??` no export). O tipo exportado
  // continua `string`, então `src/infra/redis/redis.client.ts` fica intocado.
  REDIS_URL: z.string().trim().url().optional(),
  JWT_SECRET: z.string().trim().min(1).optional(),
  JWT_EXPIRES_IN: z
    .string()
    .trim()
    .regex(/^\d+(s|m|h|d)?$/, "JWT_EXPIRES_IN must use seconds, minutes, hours or days.")
    .default("15m"),
  JWT_REFRESH_SECRET: z.string().trim().min(1).optional(),
  JWT_REFRESH_EXPIRES_IN: z
    .string()
    .trim()
    .regex(/^\d+(s|m|h|d)?$/, "JWT_REFRESH_EXPIRES_IN must use seconds, minutes, hours or days.")
    .default("7d"),
  CHECKLIST_STORAGE_PROVIDER: z.enum(["local", "s3"]).optional(),
  CHECKLIST_STORAGE_LOCAL_DIR: z.string().trim().min(1).optional(),
  CHECKLIST_STORAGE_S3_BUCKET: z.string().trim().optional().default(""),
  CHECKLIST_STORAGE_S3_REGION: z.string().trim().optional().default(""),
  CHECKLIST_STORAGE_S3_ENDPOINT: z.string().trim().optional().default(""),
  CHECKLIST_STORAGE_S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),
  CHECKLIST_STORAGE_S3_ACCESS_KEY_ID: z.string().trim().optional().default(""),
  CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY: z.string().trim().optional().default(""),
  CHECKLIST_STORAGE_S3_PREFIX: z.string().trim().default("checklist-attachments"),
  CHECKLIST_STORAGE_MAX_FILE_SIZE_MB: z.coerce.number().positive().max(100).optional(),
  CHECKLIST_STORAGE_ALLOWED_MIME_TYPES: z.string().trim().min(1).optional(),
  CHECKLIST_ATTACHMENT_STORAGE_DRIVER: z.enum(["local"]).optional(),
  CHECKLIST_ATTACHMENT_STORAGE_PATH: z.string().trim().min(1).optional(),
  CHECKLIST_ATTACHMENT_MAX_SIZE_MB: z.coerce.number().positive().max(100).optional(),
  CHECKLIST_ATTACHMENT_ALLOWED_MIME_TYPES: z.string().trim().min(1).optional(),
  // B-O6R-07b (Ω6R-SEC-004) — qual scanner de conteúdo o registro único
  // (`src/modules/evidence/evidence-scanner.factory.ts`) instala. NÃO tem `.default()` de propósito: o
  // default é derivado do `NODE_ENV` lá embaixo (`production` → `unavailable`; dev/test → `noop`), para
  // que ESQUECER a variável em produção caia no lado seguro. `noop` em produção é recusado no BOOT pelo
  // gate G-EVIDENCE-SCANNER do `superRefine` — ver o comentário lá.
  EVIDENCE_SCANNER: z.enum(["noop", "unavailable", "clamav"]).optional(),
  CLAMAV_HOST: z.string().trim().min(1).optional(),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65_535).default(3310),
  CLAMAV_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(3000),
  CLAMAV_SCAN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(45_000),
  CLAMAV_MAX_CONCURRENT_SCANS: z.coerce.number().int().min(1).max(16).default(4),
  CLAMAV_STREAM_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1024 * 1024)
    .max(100 * 1024 * 1024)
    .default(100 * 1024 * 1024),
  CLAMAV_MAX_DB_AGE_HOURS: z.coerce.number().int().nonnegative().optional(),
  // B-SAN3-05 (item 9) — a trava de boot do papel de banco (`src/database/runtime-role.bootstrap.ts`). Sem
  // `.default()` de propósito, como o EVIDENCE_SCANNER: o default sai do `NODE_ENV` no export
  // (`production` → `enforce`; dev/test → `skip`), e `skip` em produção é recusado pelo gate G-DB-ROLE.
  DATABASE_RUNTIME_ROLE_GUARD: z.enum(["enforce", "skip"]).optional(),
  // B-APP-SO-CAMPO — o administrador entra no app? Sem `.default()`: o default sai do `NODE_ENV` no export
  // (`production` → não; dev/test → sim). Só `true`/`false`; qualquer outro valor recusa o boot.
  MOBILE_APP_ADMIN_ENTRY: z.preprocess(emptyToUndefined, z.enum(["true", "false"]).optional()),
  AWS_CUR_IMPORT_ENABLED: z.coerce.boolean().default(false),
  AWS_CUR_S3_BUCKET: z.string().trim().optional().default(""),
  AWS_CUR_S3_PREFIX: z.string().trim().optional().default(""),
  AWS_CUR_S3_REGION: z.string().trim().optional().default(""),
  AWS_CUR_ATHENA_DATABASE: z.string().trim().optional().default(""),
  AWS_CUR_ATHENA_WORKGROUP: z.string().trim().optional().default(""),
  AWS_CUR_ATHENA_OUTPUT_LOCATION: z.string().trim().optional().default(""),
  // Geocodificação de endereços de OS. Master switch DESLIGADO por default:
  // com false o backend usa o NoopGeocoder (nenhuma chamada externa) — CI e prod ficam seguros.
  GEOCODING_ENABLED: booleanFlag(false),
  AWS_LOCATION_REGION: z.string().trim().min(1).default("sa-east-1"),
  AWS_LOCATION_SERVER_KEY: z.string().trim().default(""),
  AWS_LOCATION_MOBILE_MAP_KEY: z.string().trim().default(""),
  OPEN_ROUTING_BASE_URL: z.string().trim().default(""),
  // Rota do app pela AWS: chave e liga/desliga próprios, separados das rotas do mapa web e da chave de endereço.
  MOBILE_NAVIGATION_AWS_ENABLED: booleanFlag(false),
  MOBILE_NAVIGATION_AWS_SERVER_KEY: z.string().trim().default(""),
  // Organizações que podem usar "Tudo AWS": UUIDs separados por vírgula. Vazia = nenhuma, mesmo com o grupo ligado.
  MOBILE_NAVIGATION_AWS_TENANT_IDS: z.string().default(""),
  MOBILE_NAVIGATION_CAP_PER_TENANT_DAY: z.coerce.number().int().nonnegative().default(0),
  MOBILE_NAVIGATION_CAP_GLOBAL_DAY: z.coerce.number().int().nonnegative().default(0),
  MOBILE_NAVIGATION_MIN_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
  AWS_LOCATION_ROUTES_ENABLED: booleanFlag(false),
  AWS_LOCATION_AUTOCOMPLETE_ENABLED: booleanFlag(false),
  AWS_LOCATION_REVERSE_GEOCODE_ENABLED: booleanFlag(false),
  AWS_LOCATION_CAP_ROUTES_PER_TENANT_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_ROUTES_GLOBAL_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_TOLL_ROUTES_PER_TENANT_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_TOLL_ROUTES_GLOBAL_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_GEOCODE_PER_TENANT_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_GEOCODE_GLOBAL_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_AUTOCOMPLETE_PER_TENANT_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_AUTOCOMPLETE_GLOBAL_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_REVERSE_GEOCODE_PER_TENANT_DAY: z.coerce.number().int().nonnegative().default(0),
  AWS_LOCATION_CAP_REVERSE_GEOCODE_GLOBAL_DAY: z.coerce.number().int().nonnegative().default(0),
  GEOCODING_PROVIDER: z.enum(["amazon-location"]).default("amazon-location"),
  // B-COMISSAO-MOTOR (P1 = (b), D-DONO-2011-COMISSAO-P1-P4) — quando a comissão calculada vira "a receber" (approved):
  // on_validation (padrão) = após validação operacional aprovada da OS; on_completion = já na conclusão da OS.
  COMMISSION_RELEASE_MODE: z.enum(["on_validation", "on_completion"]).default("on_validation"),
  // B-LEG-M12-01 — serviço único de CEP (ViaCEP). Fonte pública permitida em produção; timeout curto e cache por CEP.
  CEP_PROVIDER_BASE_URL: z.string().trim().url().default("https://viacep.com.br"),
  CEP_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
  // ── Ω5P PR-16 — owner-portal (superfície PÚBLICA ISOLADA) ────────────────────────────────────────────────────
  // D-Ω5P-PORTAL-01/02/05. O portal público é um APP EXPRESS DISTINTO (src/portal-app.ts), porta própria, CORS
  // próprio, sessão própria (jose, secret PRÓPRIO ≠ JWT do ERP), tenant por BINDING de deploy (não por JWT).
  // NENHUM reuso de sessão/cookie/auth do ERP (RN-POR-05). Gates de produção espelham os do core (JWT/CORS) —
  // NÃO afrouxam nada existente; só ADICIONAM exigências para a nova superfície.
  PORTAL_PORT: z.coerce.number().int().positive().default(3100),
  PORTAL_TRUSTED_PROXY_HOPS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(3).default(0)),
  // Allowlist de origens do portal (CSV). Vazio = permissivo em dev/test; em produção o gate abaixo exige
  // allowlist explícita sem curinga (espelha CORS_ORIGIN). Independente do CORS do core.
  PORTAL_CORS_ORIGIN: z.string().trim().default(""),
  AUTHORITY_PORTAL_PUBLIC_URL: z.string().url().optional(),
  // Segredo da SESSÃO de portal (jose) — PRÓPRIO, jamais o JWT_SECRET do ERP. Obrigatório em produção.
  PORTAL_SESSION_SECRET: z.string().trim().min(1).optional(),
  // Ω5P PR-18a — segredo da SESSÃO do authority-portal (jose) — PRÓPRIO e DISTINTO: ≠ JWT_SECRET do ERP E ≠
  // PORTAL_SESSION_SECRET do owner (isolamento authority×owner×ERP; um token não verifica no outro). Obrigatório em
  // produção (gate abaixo espelha o do PORTAL_SESSION_SECRET).
  PORTAL_AUTHORITY_SESSION_SECRET: z.string().trim().min(1).optional(),
  PORTAL_AUCTIONEER_LINK_SECRET: z.string().trim().min(32).optional(),
  AUCTION_LOT_SENDER_DOMAIN: z.string().trim().min(1).default("patiosul.com.br"),
  AUCTION_LOT_ARTIFACT_PREFIX: z.string().trim().min(1).default("auction-lot-packages"),
  // L4 envio por e-mail (decisão do dono: SMTP do SES, sem dependência nova). Desligado por padrão; só com
  // provider=smtp e host/usuario definidos o transporte sube — ausência mantém produção fechada.
  AUCTION_LOT_EMAIL_PROVIDER: z.enum(["disabled", "smtp"]).default("disabled"),
  AUCTION_LOT_SMTP_HOST: z.string().trim().default(""),
  AUCTION_LOT_SMTP_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(587)),
  AUCTION_LOT_SMTP_USERNAME: z.string().trim().default(""),
  AUCTION_LOT_SMTP_PASSWORD: z.string().default(""),
  AUCTION_LOT_SMTP_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(15000).default(5000)),
  // Sessão móvel da Autoridade: segredo próprio, sem default e isolado das três outras audiências.
  PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: z.string().trim().min(1).optional(),
  // Segredo do HMAC do PortalAccessLog (query_fingerprint / ip_hash) e da comparação em tempo constante do 2º
  // fator — nunca guarda placa/Renavam/IP crus (I10 §2.8). Obrigatório em produção.
  PORTAL_LOG_SECRET: z.string().trim().min(1).optional(),
  // Binding de tenant do deploy (host→tenant / var). O portal só enxerga ESTE operador → mata a enumeração
  // cross-tenant (D-Ω5P-PORTAL-02). Obrigatório em produção; em dev/test pode vir vazio (injetado por teste).
  PORTAL_TENANT_ID: z.string().trim().default(""),
  // ── B-TRC-01 — ingestão do Traccar (plano v2.1 §4.1, §4.3, §4.6) ──────────────────────────────────────────────
  // Listener PRÓPRIO (src/integrations/traccar/), porta própria, endereço privado, DESLIGADO por padrão. Nada disto
  // é montado em src/app.ts. O segredo do forward vem do ambiente/gerenciador, nunca de código; sem default.
  TRACCAR_INGEST_ENABLED: booleanFlag(false),
  TRACCAR_INGEST_HOST: z.string().trim().min(1).default("127.0.0.1"),
  TRACCAR_INGEST_PORT: z.coerce.number().int().positive().max(65_535).default(3200),
  TRACCAR_INSTANCE_KEY: z.string().trim().default(""),
  TRACCAR_FORWARD_SECRET_CURRENT: z.string().trim().default(""),
  TRACCAR_FORWARD_SECRET_PREVIOUS: z.string().trim().default(""),
  // ISO 8601; o previous só vale até este instante, e no máximo 72 h adiante (gate abaixo).
  TRACCAR_FORWARD_SECRET_PREVIOUS_UNTIL: z.string().trim().default(""),
  TRACCAR_INGEST_RATE_PER_SECOND: z.coerce.number().positive().default(20),
  TRACCAR_INGEST_BURST: z.coerce.number().int().positive().default(100),
  TRACCAR_INGEST_MAX_CONCURRENCY: z.coerce.number().int().positive().default(10),
  // Pool PRÓPRIO da ingestão (A2-07): o app público fica com o dele.
  TRACCAR_DB_POOL_MAX: z.coerce.number().int().positive().default(5),
  // Orçamento por requisição; fica abaixo do `client.readTimeout` de 5 s do Traccar, com margem (v2.2 A-9).
  TRACCAR_INGEST_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
  TRACCAR_RESOLVE_MAX_TENANTS: z.coerce.number().int().positive().default(500),
  TRACCAR_RESOLVE_HINT_TTL_MS: z.coerce.number().int().positive().default(600_000),
  TRACCAR_RESOLVE_NEGATIVE_TTL_MS: z.coerce.number().int().positive().default(60_000),
  TRACCAR_RESOLVE_CACHE_MAX: z.coerce.number().int().positive().default(10_000),
  // ── B-ASS-05 — cofre de credenciais dos provedores de pagamento e nota (plano §3.9, §4.5) ─────────────────────
  // Mestre do canal: sem ele, nada de outbox, webhook nem test-connection (B-ASS-06..08). DESLIGADO por padrão.
  BILLING_PROVIDERS_ENABLED: booleanFlag(false),
  // B-RECICLAGEM-DIRETA-DESLIGA — condução interna do leilão. Nasce desligada e só liga com ordem do dono; hoje guarda as
  // duas reciclagens diretas. Ausente, vazia ou escrita errada = desligada.
  AUCTION_INTERNAL_CONDUCT_ENABLED: booleanFlag(false),
  // Portal do leiloeiro com chave própria. Nasce desligado: a porta pública responde 404 e nenhuma chave é emitida.
  AUCTIONEER_PORTAL_ENABLED: booleanFlag(false),
  // Independente da condução do certame: ligar o leilão nunca liga a reciclagem.
  AUCTION_DIRECT_RECYCLING_ENABLED: booleanFlag(false),
  AUCTION_TERM_FROM_ENTRY_ENABLED: z.union([z.boolean(), z.enum(["true", "false"])]).default(false)
    .transform((value) => value === true || value === "true"),
  // Chave do cofre: base64 de 32 bytes, NUNCA no banco nem no código. Vazia → cofre `unavailable` (gravar
  // credencial responde 503; o resto do app segue). Gates G-BILLING-VAULT e G-BILLING-VAULT-PREV abaixo.
  BILLING_VAULT_KEY: z.string().trim().default(""),
  BILLING_VAULT_KEY_VERSION: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).default(1)),
  // Só para a rotação: decifra linhas da versão anterior, nunca cifra.
  BILLING_VAULT_KEY_PREVIOUS: z.string().trim().default(""),
  BILLING_VAULT_KEY_PREVIOUS_VERSION: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).optional()),
  // B-ASS-06 — servidores FALSOS locais em teste (plano §3.9, §4.6 R-PAY-5): fora de `test`, true recusa o boot
  // (G-BILLING-LOCAL), para impedir apontar produção para 127.0.0.1.
  BILLING_PROVIDER_ALLOW_LOCAL_HOSTS: booleanFlag(false),
  // B-ASS-08 — URL pública do webhook (plano §3.9). Usada ao registrar o webhook no provedor. Em produção, exigida e
  // `https://` SÓ quando o canal está ligado (gate abaixo). Vazia por padrão (canal desligado).
  BILLING_WEBHOOK_PUBLIC_BASE_URL: z.string().trim().default(""),
  // B-ASS-08c-wh (P25) — quantos proxies confiáveis acrescentam entrada ao `X-Forwarded-For` antes do app (0..3). 0 =
  // usa o socket e ignora o cabeçalho. É medido na borda escolhida (ato do dono); ligar em produção com 0 é recusado.
  BILLING_WEBHOOK_TRUSTED_PROXY_HOPS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(3).default(0)),
  // Chave que o CloudFront do ERP web acrescenta à origem (cabeçalho `x-erp-origem`). Só com ela o login conta um salto a
  // mais; vazia = todos pela cadeia curta. Nunca vai ao navegador nem ao log.
  EDGE_ORIGIN_SECRET: z.string().trim().default("").refine((value) => value === "" || value.length >= 32, "EDGE_ORIGIN_SECRET precisa de 32 caracteres ou mais."),
  // B-EMAIL-SES — e-mail transacional (convite e recuperação de senha) pelo Amazon SES v2. DESLIGADO por padrão:
  // `disabled` mantém o comportamento anterior (convite 503, recuperação 202 sem envio, zero chamada ao SES). Não há
  // variável de chave de acesso: o cliente usa a cadeia padrão do SDK (papel da tarefa). Ligar é o runbook do dono.
  EMAIL_DELIVERY_PROVIDER: z.enum(["disabled", "ses"]).default("disabled"),
  EMAIL_SES_REGION: z.string().trim().default("sa-east-1"),
  EMAIL_FROM_ADDRESS: z.string().trim().default(""),
  EMAIL_FROM_NAME: z.string().default(""),
  EMAIL_SES_CONFIGURATION_SET: z.string().trim().default(""),
  EMAIL_LINK_BASE_URL: z.string().trim().default(""),
  EMAIL_SEND_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(15000).default(5000)),
  // ── B-LEG-M01-13 · 13a2/R2-2 — consulta externa de placa (EM-FECHA-PATIO-R2-2112) ─────────────────────────────
  // DESLIGADA por padrão: a fábrica só monta o HttpVehicleRegistryProvider com a flag verdadeira E a
  // configuração completa (vehicleRegistryReady, acima); senão mantém o PendingVehicleRegistryProvider
  // (503 provider_unavailable antes de reservar cota, zero requisição externa). A credencial vem do
  // cofre por deploy de infraestrutura (R2-3 passo 4), nunca do repositório; nada aqui ecoa valor.
  VEHICLE_REGISTRY_ENABLED: booleanFlag(false),
  VEHICLE_REGISTRY_BASE_URL: z.string().trim().default(""),
  VEHICLE_REGISTRY_ACCOUNT_ID: z.string().trim().default(""),
  VEHICLE_REGISTRY_USERNAME: z.string().trim().default(""),
  VEHICLE_REGISTRY_PASSWORD: z.string().default(""),
  VEHICLE_REGISTRY_OWNER_UNIT_COST: z.string().trim().default(""),
  VEHICLE_REGISTRY_VEHICLE_UNIT_COST: z.string().trim().default(""),
  // Orçamento por requisição ao provedor (padrão do adaptador: 8000 ms; contorno R2-2: 1000–30000).
  VEHICLE_REGISTRY_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(30_000).default(8000)),
}).superRefine((value, context) => {
  const developmentOnlySecrets = new Set([
    "dev-only-change-me",
    "dev-only-refresh-change-me",
    "change-me-in-local-development",
    "change-me-refresh-in-local-development",
    // B-LEG-M11-05F (E3-2a.2) — os defaults de dev com 32+ caracteres continuam recusados em produção.
    "dev-only-change-me-0123456789abcdef",
    "dev-only-change-me-in-local-development",
    // Ω5P PR-16 — defaults de dev do portal público (rejeitados em produção, como os do JWT).
    "dev-only-portal-session-change-me",
    "dev-only-portal-log-change-me",
    // Ω5P PR-18a — default de dev do authority-portal (rejeitado em produção).
    "dev-only-portal-authority-session-change-me",
    // B-TRC-01 — o rótulo de exemplo do segredo de forward do Traccar (recusado em qualquer ambiente com a flag).
    "dev-only-traccar-forward-secret-change-me",
  ]);

  // B-TRC-01 (plano §4.1) — gates da ingestão do Traccar, em QUALQUER ambiente com a flag ligada. Em produção, flag
  // ligada sem segredo forte não boota.
  if (value.TRACCAR_INGEST_ENABLED) {
    if (!/^[a-z0-9-]{3,40}$/.test(value.TRACCAR_INSTANCE_KEY)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRACCAR_INSTANCE_KEY"],
        message: "TRACCAR_INSTANCE_KEY é obrigatória com a ingestão ligada e precisa casar ^[a-z0-9-]{3,40}$.",
      });
    }
    if (
      value.TRACCAR_FORWARD_SECRET_CURRENT.length < 32 ||
      developmentOnlySecrets.has(value.TRACCAR_FORWARD_SECRET_CURRENT)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRACCAR_FORWARD_SECRET_CURRENT"],
        message:
          "TRACCAR_FORWARD_SECRET_CURRENT precisa de ao menos 32 caracteres e não pode ser um default de dev (gere com randomBytes(32).toString('base64url')).",
      });
    }
    if (value.TRACCAR_FORWARD_SECRET_PREVIOUS) {
      const until = Date.parse(value.TRACCAR_FORWARD_SECRET_PREVIOUS_UNTIL);
      const now = Date.now();
      if (!value.TRACCAR_FORWARD_SECRET_PREVIOUS_UNTIL || Number.isNaN(until) || until <= now || until > now + 72 * 60 * 60 * 1000) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["TRACCAR_FORWARD_SECRET_PREVIOUS_UNTIL"],
          message:
            "TRACCAR_FORWARD_SECRET_PREVIOUS exige TRACCAR_FORWARD_SECRET_PREVIOUS_UNTIL (ISO 8601) no futuro e no máximo 72 h adiante.",
        });
      }
      if (
        value.TRACCAR_FORWARD_SECRET_PREVIOUS.length < 32 ||
        developmentOnlySecrets.has(value.TRACCAR_FORWARD_SECRET_PREVIOUS)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["TRACCAR_FORWARD_SECRET_PREVIOUS"],
          message: "TRACCAR_FORWARD_SECRET_PREVIOUS precisa de ao menos 32 caracteres e não pode ser um default de dev.",
        });
      }
    }
    if (value.TRACCAR_INGEST_PORT === value.PORT || value.TRACCAR_INGEST_PORT === value.PORTAL_PORT) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRACCAR_INGEST_PORT"],
        message: "TRACCAR_INGEST_PORT precisa ser diferente de PORT e de PORTAL_PORT (listener próprio, porta própria).",
      });
    }
  }

  if (
    value.NODE_ENV === "production" &&
    (!value.JWT_SECRET || developmentOnlySecrets.has(value.JWT_SECRET))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["JWT_SECRET"],
      message: "JWT_SECRET must be set to a production secret.",
    });
  }

  // B-LEG-M11-05F (E4-2/E4-5) — a raiz da cripto de conta exige 32+ caracteres em TODA derivação
  // (`account-security.crypto.ts`). Em produção a subida recusa a raiz curta, sem ecoar o valor.
  // Fora de produção o esticamento de `getAccountSecurityRootSecret` cobre dev e CI.
  if (value.NODE_ENV === "production" && value.JWT_SECRET && value.JWT_SECRET.length < 32) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["JWT_SECRET"],
      message: "JWT_SECRET must contain at least 32 characters in production.",
    });
  }

  if (
    value.NODE_ENV === "production" &&
    (!value.JWT_REFRESH_SECRET || developmentOnlySecrets.has(value.JWT_REFRESH_SECRET))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["JWT_REFRESH_SECRET"],
      message: "JWT_REFRESH_SECRET must be set to a production secret.",
    });
  }

  // P-SAN-CORS (Ω-INFRA-3) — o bare `app.use(cors())` refletia QUALQUER origem ("*"). Em produção o
  // CORS não pode ser wildcard nem vazio: exige allowlist explícita, espelhando o gate do JWT.
  // Qualquer entrada CONTENDO '*' é rejeitada (não só a igual a '*' — ex.: "*.exemplo.com" fecha).
  const corsOrigins = value.CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (
    value.NODE_ENV === "production" &&
    (corsOrigins.length === 0 || corsOrigins.some((origin) => origin.includes("*")))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CORS_ORIGIN"],
      message:
        "CORS_ORIGIN deve ser uma allowlist explícita de origens (sem curinga '*') em produção.",
    });
  }

  // Ω5P PR-16 — gates de produção do owner-portal (espelham JWT/CORS; NÃO afrouxam nada existente).
  // Segredos do portal são OBRIGATÓRIOS e ≠ dev-default em produção (mesma disciplina do JWT_SECRET).
  if (
    value.NODE_ENV === "production" &&
    (!value.PORTAL_SESSION_SECRET || developmentOnlySecrets.has(value.PORTAL_SESSION_SECRET))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_SESSION_SECRET"],
      message: "PORTAL_SESSION_SECRET must be set to a production secret (never the ERP JWT secret).",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    (!value.PORTAL_LOG_SECRET || developmentOnlySecrets.has(value.PORTAL_LOG_SECRET))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_LOG_SECRET"],
      message: "PORTAL_LOG_SECRET must be set to a production secret.",
    });
  }
  // Ω5P PR-18a — o segredo da sessão do authority-portal é OBRIGATÓRIO e ≠ dev-default em produção (mesma
  // disciplina do PORTAL_SESSION_SECRET).
  if (
    value.NODE_ENV === "production" &&
    (!value.PORTAL_AUTHORITY_SESSION_SECRET || developmentOnlySecrets.has(value.PORTAL_AUTHORITY_SESSION_SECRET))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_AUTHORITY_SESSION_SECRET"],
      message: "PORTAL_AUTHORITY_SESSION_SECRET must be set to a production secret (never the ERP JWT nor the owner portal secret).",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    (!value.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET ||
      developmentOnlySecrets.has(value.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_AUTHORITY_MOBILE_SESSION_SECRET"],
      message:
        "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET must be set to a production secret (never the ERP JWT, the owner portal secret nor the authority-web secret).",
    });
  }
  // O binding de tenant do portal é obrigatório em produção (sem ele o portal não resolve qual operador serve).
  if (value.NODE_ENV === "production" && value.AUCTIONEER_PORTAL_ENABLED && !value.PORTAL_AUCTIONEER_LINK_SECRET) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_AUCTIONEER_LINK_SECRET"],
      message: "PORTAL_AUCTIONEER_LINK_SECRET é obrigatório em produção para ligar o portal do leiloeiro.",
    });
  }
  if (value.NODE_ENV === "production" && !value.PORTAL_TENANT_ID) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_TENANT_ID"],
      message: "PORTAL_TENANT_ID (binding de tenant do deploy) é obrigatório em produção.",
    });
  }
  // CORS do portal: allowlist explícita sem curinga em produção (espelha o gate do CORS_ORIGIN do core).
  const portalCorsOrigins = value.PORTAL_CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (
    value.NODE_ENV === "production" &&
    (portalCorsOrigins.length === 0 || portalCorsOrigins.some((origin) => origin.includes("*")))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_CORS_ORIGIN"],
      message:
        "PORTAL_CORS_ORIGIN deve ser uma allowlist explícita de origens (sem curinga '*') em produção.",
    });
  }

  // LOW (coordenador-de-acessos, defense-in-depth) — o isolamento portal×ERP não pode depender só de convenção:
  // em produção o segredo de SESSÃO do portal JAMAIS pode ser igual ao JWT do ERP (nem o de LOG igual ao refresh).
  // Se coincidissem, uma sessão do portal poderia ser confundida/forjada com material do ERP. Fecha por CONTRATO.
  if (
    value.NODE_ENV === "production" &&
    value.PORTAL_SESSION_SECRET &&
    value.PORTAL_SESSION_SECRET === value.JWT_SECRET
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_SESSION_SECRET"],
      message: "PORTAL_SESSION_SECRET must not equal JWT_SECRET (isolamento portal×ERP).",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    value.PORTAL_LOG_SECRET &&
    value.PORTAL_LOG_SECRET === value.JWT_REFRESH_SECRET
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_LOG_SECRET"],
      message: "PORTAL_LOG_SECRET must not equal JWT_REFRESH_SECRET (isolamento portal×ERP).",
    });
  }

  // Ω5P PR-18a — isolamento authority×owner×ERP POR CONTRATO: em produção o secret da sessão do authority NÃO pode
  // coincidir com o do ERP (JWT) NEM com o do owner (PORTAL_SESSION_SECRET). Se coincidissem, um token de uma
  // superfície poderia ser forjado/confundido com material da outra. Fecha o isolamento além da audience.
  if (
    value.NODE_ENV === "production" &&
    value.PORTAL_AUTHORITY_SESSION_SECRET &&
    value.PORTAL_AUTHORITY_SESSION_SECRET === value.JWT_SECRET
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_AUTHORITY_SESSION_SECRET"],
      message: "PORTAL_AUTHORITY_SESSION_SECRET must not equal JWT_SECRET (isolamento authority×ERP).",
    });
  }

  if (
    value.NODE_ENV === "production" &&
    value.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET &&
    value.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET === value.JWT_SECRET
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_AUTHORITY_MOBILE_SESSION_SECRET"],
      message: "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET must not equal JWT_SECRET (isolamento mobile×ERP).",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    value.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET &&
    value.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET === value.PORTAL_SESSION_SECRET
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_AUTHORITY_MOBILE_SESSION_SECRET"],
      message:
        "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET must not equal PORTAL_SESSION_SECRET (isolamento mobile×owner).",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    value.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET &&
    value.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET === value.PORTAL_AUTHORITY_SESSION_SECRET
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_AUTHORITY_MOBILE_SESSION_SECRET"],
      message:
        "PORTAL_AUTHORITY_MOBILE_SESSION_SECRET must not equal PORTAL_AUTHORITY_SESSION_SECRET (isolamento mobile×authority-web).",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    value.PORTAL_AUTHORITY_SESSION_SECRET &&
    value.PORTAL_AUTHORITY_SESSION_SECRET === value.PORTAL_SESSION_SECRET
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["PORTAL_AUTHORITY_SESSION_SECRET"],
      message: "PORTAL_AUTHORITY_SESSION_SECRET must not equal PORTAL_SESSION_SECRET (isolamento authority×owner).",
    });
  }

  if (value.NODE_ENV === "production" && value.GEOCODING_ENABLED && (!value.AWS_LOCATION_SERVER_KEY || !value.AWS_LOCATION_REGION)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["GEOCODING_ENABLED"], message: "amazon_location_required_in_production" });
  }

  // A geocodificação também exige limites positivos antes de poder ligar em produção.
  if (value.NODE_ENV === "production" && value.GEOCODING_ENABLED && (value.AWS_LOCATION_CAP_GEOCODE_PER_TENANT_DAY <= 0 || value.AWS_LOCATION_CAP_GEOCODE_GLOBAL_DAY <= 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["GEOCODING_ENABLED"], message: "geocoding_caps_required_in_production" });
  }

  // O endereço pela posição (portal da autoridade) só liga em produção com chave e os dois tetos positivos.
  if (
    value.NODE_ENV === "production" &&
    value.AWS_LOCATION_REVERSE_GEOCODE_ENABLED &&
    (!value.AWS_LOCATION_REGION ||
      !value.AWS_LOCATION_SERVER_KEY ||
      value.AWS_LOCATION_CAP_REVERSE_GEOCODE_PER_TENANT_DAY <= 0 ||
      value.AWS_LOCATION_CAP_REVERSE_GEOCODE_GLOBAL_DAY <= 0)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["AWS_LOCATION_REVERSE_GEOCODE_ENABLED"],
      message: "aws_location_caps_required_in_production",
    });
  }

  // Em QUALQUER ambiente: um item errado na lista nunca pode virar "todas" nem sumir em silêncio. Nunca ecoa o valor.
  if (commaSeparated(value.MOBILE_NAVIGATION_AWS_TENANT_IDS).some((id) => !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["MOBILE_NAVIGATION_AWS_TENANT_IDS"],
      message: "MOBILE_NAVIGATION_AWS_TENANT_IDS aceita só UUIDs separados por vírgula.",
    });
  }

  // A navegação do app só liga em produção completa: chave de rotas, chave de mapa do app, região e os dois tetos
  // positivos. Rota, mapa e endereço usam chaves distintas, para uma chave vazada não servir a outra coisa.
  if (value.NODE_ENV === "production" && value.MOBILE_NAVIGATION_AWS_ENABLED) {
    const routeKey = value.MOBILE_NAVIGATION_AWS_SERVER_KEY;
    const mapKey = value.AWS_LOCATION_MOBILE_MAP_KEY;
    const addressKey = value.AWS_LOCATION_SERVER_KEY;
    const refuse = (message: string) =>
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["MOBILE_NAVIGATION_AWS_ENABLED"], message });
    if (!routeKey || !mapKey || !/^[a-z]{2}-[a-z]+-\d+$/.test(value.AWS_LOCATION_REGION)) {
      refuse("mobile_navigation_keys_and_region_required_in_production");
    } else if (routeKey === mapKey || routeKey === addressKey || mapKey === addressKey) {
      refuse("mobile_navigation_keys_must_be_distinct");
    }
    if (value.MOBILE_NAVIGATION_CAP_PER_TENANT_DAY <= 0 || value.MOBILE_NAVIGATION_CAP_GLOBAL_DAY <= 0) {
      refuse("mobile_navigation_caps_required_in_production");
    }
  }

  const routeCaps = [
    value.AWS_LOCATION_CAP_ROUTES_PER_TENANT_DAY,
    value.AWS_LOCATION_CAP_ROUTES_GLOBAL_DAY,
    value.AWS_LOCATION_CAP_TOLL_ROUTES_PER_TENANT_DAY,
    value.AWS_LOCATION_CAP_TOLL_ROUTES_GLOBAL_DAY,
  ];
  if (
    value.NODE_ENV === "production" &&
    value.AWS_LOCATION_ROUTES_ENABLED &&
    (!value.AWS_LOCATION_REGION || !value.AWS_LOCATION_SERVER_KEY || routeCaps.some((cap) => cap <= 0))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["AWS_LOCATION_ROUTES_ENABLED"],
      message: "aws_location_caps_required_in_production",
    });
  }

  // ── B-O6R-05 — gates de RUNTIME de produção (Ω6R-DAT-001 + Ω6R-DIN-006) ─────────────────────────────────
  // Até aqui os treze gates acima cuidavam de SEGREDO e de CORS. Faltava o que o processo FAZ com os dados:
  // produção podia subir com o agregado core-saas em memória (perdendo organizações, usuários, vínculos e a
  // auditoria a cada restart) e sem o worker de jobs (nunca materializando diária de pátio, reconciliação de
  // custódia e notificação legal). Os quatro gates abaixo fecham isso ANTES do listen, na mesma forma
  // fail-closed dos anteriores: em produção o boot falha com mensagem, em vez de degradar em silêncio.

  // G1 (Ω6R-DAT-001) — o agregado core-saas em memória some no restart. Em produção só o caminho prisma vale.
  if (value.NODE_ENV === "production" && value.CORE_SAAS_PERSISTENCE !== "prisma") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CORE_SAAS_PERSISTENCE"],
      message:
        "Ω6R-DAT-001: CORE_SAAS_PERSISTENCE deve ser \"prisma\" em produção. Com \"memory\" o agregado core-saas (organizações, usuários, papéis/vínculos e a auditoria desse agregado) vive só na RAM do processo e é perdido a cada restart.",
    });
  }

  // G2 (Ω6R-DAT-001) — persistência declarada sem banco declarado é a mesma perda, adiada para o 1º acesso.
  if (value.NODE_ENV === "production" && !value.DATABASE_URL) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["DATABASE_URL"],
      message:
        "Ω6R-DAT-001: DATABASE_URL é obrigatória em produção (sem ela o caminho prisma não tem onde persistir).",
    });
  }

  // G3 (Ω6R-DIN-006) — INCONDICIONAL em produção. Hoje o worker é in-process (não existe entrypoint dedicado
  // além de src/server.ts), então "worker externo" não seria verificável no boot: seria satisfeito só no nome.
  // A topologia com processo próprio, e a flag que a torne verificável, são aceite do B-O6R-08.
  if (value.NODE_ENV === "production" && value.JOBS_WORKER_ENABLED !== true) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["JOBS_WORKER_ENABLED"],
      message:
        "Ω6R-DIN-006: JOBS_WORKER_ENABLED deve ser true em produção. Sem o worker in-process nenhum job é materializado — diária de pátio, reconciliação de custódia e notificação legal simplesmente não acontecem.",
    });
  }

  // G5 (Ω6R-DAT-001) — a fila de jobs (e o sinal de vida do worker) vivem no Redis. Apontar para o loopback
  // em produção significa uma fila por contêiner, isolada e volátil: os jobs enfileirados morrem no restart.
  const redisHost = (() => {
    if (!value.REDIS_URL) return "";
    try {
      return new URL(value.REDIS_URL).hostname.toLowerCase();
    } catch {
      return "";
    }
  })();
  if (value.NODE_ENV === "production" && (!value.REDIS_URL || isRedisHostRefusedInProduction(redisHost))) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["REDIS_URL"],
      message:
        "Ω6R-DAT-001: REDIS_URL é obrigatória em produção, precisa declarar um host e não pode apontar para um host local — a fila de jobs ficaria isolada dentro do contêiner e o que estivesse enfileirado se perderia no restart. A recusa é por ENDEREÇO (qualquer notação do inet_aton que caia em 127.0.0.0/8 ou em 0.0.0.0 — inclusive as formas curtas 127.1/127.0.1, o inteiro 2130706433 e as formas octal/hex — mais o IPv4-mapeado ::ffff:) e por NOME conhecido (localhost, ::1, ::, host.docker.internal, gateway.docker.internal). Nome que só se revela local na resolução de DNS não é verificado aqui.",
    });
  }

  // G-EVIDENCE-SCANNER (Ω6R-SEC-004, B-O6R-07b §3.2) — produção NÃO sobe com o scanner que diz "limpo"
  // para qualquer byte. O default por ambiente já resolve `unavailable` em produção; este gate fecha a
  // porta de quem SETA `noop` de propósito para "destravar o upload". Não há válvula: uma flag
  // "permitir noop em produção" seria o achado com outro nome (plano §E1·9). Enquanto
  // `P-O6R-B07B-SCANNER-AV-REAL` (antivírus real = serviço externo → junta-5) não existir, produção e
  // staging recusam todo upload com 503 — declarado, não acidental.
  if (value.NODE_ENV === "production" && value.EVIDENCE_SCANNER === "noop") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["EVIDENCE_SCANNER"],
      message:
        "Ω6R-SEC-004: EVIDENCE_SCANNER=noop is not allowed in production. O NoopEvidenceScanner responde 'clean' para qualquer conteúdo — é o primeiro dos três mecanismos do achado. Em produção o valor é 'unavailable' (todo upload responde 503, nada é gravado) até existir um antivírus real (P-O6R-B07B-SCANNER-AV-REAL).",
    });
  }

  if (value.EVIDENCE_SCANNER === "clamav" && !value.CLAMAV_HOST) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CLAMAV_HOST"],
      message: "CLAMAV_HOST is required when EVIDENCE_SCANNER=clamav.",
    });
  }
  if (value.CLAMAV_SCAN_TIMEOUT_MS <= value.CLAMAV_CONNECT_TIMEOUT_MS) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CLAMAV_SCAN_TIMEOUT_MS"],
      message: "CLAMAV_SCAN_TIMEOUT_MS must be greater than CLAMAV_CONNECT_TIMEOUT_MS.",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    value.EVIDENCE_SCANNER === "clamav" &&
    value.CLAMAV_MAX_DB_AGE_HOURS === 0
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CLAMAV_MAX_DB_AGE_HOURS"],
      message: "CLAMAV_MAX_DB_AGE_HOURS must be at least 1 in production.",
    });
  }

  // G-DB-ROLE (B-SAN3-05, item 9) — produção não sobe com a trava do papel de banco desligada. Sem ela, um
  // DATABASE_URL de superusuário ou BYPASSRLS anula toda política FORCE ROW LEVEL SECURITY em silêncio. Não há
  // válvula: um "permitir skip em produção" seria o achado com outro nome.
  if (value.NODE_ENV === "production" && value.DATABASE_RUNTIME_ROLE_GUARD === "skip") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["DATABASE_RUNTIME_ROLE_GUARD"],
      message:
        "P-INFRA-RLS: DATABASE_RUNTIME_ROLE_GUARD=skip is not allowed in production. A trava de boot recusa um papel de banco que escape de FORCE ROW LEVEL SECURITY (superusuário, BYPASSRLS, REPLICATION, posse de tabela FORCE ou view de dono que escapa); desligá-la em produção é o defeito que ela existe para impedir. Crie o papel com scripts/db-runtime-role.sh (docs/deployment.md).",
    });
  }

  // G-APP-ADMIN-ENTRY (B-APP-SO-CAMPO) — a exceção que deixa o administrador entrar no app vale SÓ fora de produção.
  // Quem SETA `true` em produção tenta reabrir a porta do app para o escritório; a subida é recusada (não há válvula).
  if (value.NODE_ENV === "production" && value.MOBILE_APP_ADMIN_ENTRY === "true") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["MOBILE_APP_ADMIN_ENTRY"],
      message:
        "B-APP-SO-CAMPO: MOBILE_APP_ADMIN_ENTRY=true is not allowed in production. A exceção do administrador no app vale só fora de produção; em produção o administrador usa a web e o valor deve ser false (ou ausente).",
    });
  }

  // G-EVIDENCE-SNIFFABLE (Ω6R-SEC-004, B-O6R-07b §3.3 + EMENDA E1·4) — a allowlist de MIME do storage é
  // configurável por env, e o gate de upload só sabe VERIFICAR os tipos que o sniff de assinatura
  // reconhece. Ligar `image/svg+xml`, `text/html` ou `image/heic` por env criaria um tipo aceito que
  // ninguém consegue conferir nos bytes.
  //
  // POR QUE A CADEIA E NÃO A CHAVE (achado A5 do crítico, rodada 1): a allowlist EFETIVA tem DOIS nomes
  // de env — o novo `CHECKLIST_STORAGE_ALLOWED_MIME_TYPES` e o legado
  // `CHECKLIST_ATTACHMENT_ALLOWED_MIME_TYPES` (vivo em `.env.example`) —, resolvidos pelo `??` lá embaixo
  // (`CHECKLIST_STORAGE_ALLOWED_MIME_TYPES` do objeto exportado). Um refinamento que lesse só a chave
  // nova ficaria MUDO para quem escrevesse svg no nome legado: o gate existia e a configuração passava.
  // Por isso aqui se calcula a MESMA cadeia, com a MESMA constante de default, e a mensagem nomeia
  // tanto a entrada ofensora quanto o NOME DE ENV que a trouxe.
  //
  // NORMALIZAÇÃO: compara com a mesma que o consumidor aplica em
  // `checklist-storage.factory.ts` (`trim().toLowerCase()`), senão `IMAGE/SVG+XML` passaria o gate de
  // boot e chegaria normalizado à allowlist efetiva (nota residual R2·2 do crítico).
  //
  // Este gate é a camada BARULHENTA (o operador descobre no boot, não no primeiro 415). A camada que
  // realmente impede o byte de entrar é outra e independente: `sniffMimeType` nunca devolve um tipo fora
  // de SNIFFABLE_MIME_TYPES, então um tipo não-sniffável na allowlist é entrada MORTA — é o caso A11.
  const effectiveAllowedMimeSource =
    value.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES !== undefined
      ? ("CHECKLIST_STORAGE_ALLOWED_MIME_TYPES" as const)
      : value.CHECKLIST_ATTACHMENT_ALLOWED_MIME_TYPES !== undefined
        ? ("CHECKLIST_ATTACHMENT_ALLOWED_MIME_TYPES" as const)
        : ("<default>" as const);
  const effectiveAllowedMimeTypes =
    value.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES ??
    value.CHECKLIST_ATTACHMENT_ALLOWED_MIME_TYPES ??
    DEFAULT_CHECKLIST_STORAGE_ALLOWED_MIME_TYPES;
  const notSniffable = effectiveAllowedMimeTypes
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .filter((entry) => !SNIFFABLE_MIME_TYPES.includes(entry as SniffableMimeType));
  if (notSniffable.length > 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [effectiveAllowedMimeSource === "<default>" ? "CHECKLIST_STORAGE_ALLOWED_MIME_TYPES" : effectiveAllowedMimeSource],
      message: `Ω6R-SEC-004: ${effectiveAllowedMimeSource} declara tipo(s) que o gate de upload não sabe verificar por assinatura de bytes: ${notSniffable.join(", ")}. Tipos verificáveis: ${SNIFFABLE_MIME_TYPES.join(", ")}.`,
    });
  }

  // G-STORAGE-DURAVEL (B-EVIDENCIA-DURAVEL, plano §3.4; fecha P-UPLOAD-ARMAZENAMENTO-EFEMERO) — produção NÃO sobe com
  // armazenamento de arquivo no disco do contêiner. A foto do app de campo ia para o diretório temporário do servidor e
  // sumia no reinício, DEPOIS de a rota responder `stored` e o app apagar a cópia dele. Vale para os 6 tipos de envio de
  // arquivo: o armazenamento é um só, o da D-014. O provedor lido é o EFETIVO, pela mesma cadeia do objeto exportado lá
  // embaixo (`CHECKLIST_STORAGE_PROVIDER ?? CHECKLIST_ATTACHMENT_STORAGE_DRIVER ?? "local"`). As condições de provedor,
  // bucket, região e endpoint são a regra ÚNICA de `storage-durability.ts`, a mesma dos portões por requisição do
  // comprovante e da evidência. Sem válvula: `local` em produção é recusado mesmo com diretório declarado (o código não
  // sabe se há volume montado), e uma chave "permitir local em produção" seria o defeito com outro nome. A mensagem cita
  // a chave e NUNCA o valor recebido: o nome do bucket não vai para o log de boot.
  if (value.NODE_ENV === "production") {
    const storageProblems = storageDurabilityProblems({
      provider: value.CHECKLIST_STORAGE_PROVIDER ?? value.CHECKLIST_ATTACHMENT_STORAGE_DRIVER ?? "local",
      bucket: value.CHECKLIST_STORAGE_S3_BUCKET,
      region: value.CHECKLIST_STORAGE_S3_REGION,
      endpoint: value.CHECKLIST_STORAGE_S3_ENDPOINT,
    });
    const storageIssue = (key: string, message: string): void => {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `P-UPLOAD-ARMAZENAMENTO-EFEMERO (G-STORAGE-DURAVEL): ${message}`,
      });
    };
    if (storageProblems.includes("provider")) {
      storageIssue(
        "CHECKLIST_STORAGE_PROVIDER",
        "em produção o armazenamento de arquivo tem de ser o S3 durável da D-014: CHECKLIST_STORAGE_PROVIDER=s3. O padrão local e o legado CHECKLIST_ATTACHMENT_STORAGE_DRIVER gravam no disco do contêiner, que some no reinício. Não há válvula.",
      );
    }
    if (storageProblems.includes("bucket")) {
      storageIssue("CHECKLIST_STORAGE_S3_BUCKET", "CHECKLIST_STORAGE_S3_BUCKET é obrigatório em produção.");
    }
    if (storageProblems.includes("region")) {
      storageIssue("CHECKLIST_STORAGE_S3_REGION", "CHECKLIST_STORAGE_S3_REGION precisa ter a forma de região da AWS (por exemplo, sa-east-1).");
    }
    if (storageProblems.includes("endpoint")) {
      storageIssue(
        "CHECKLIST_STORAGE_S3_ENDPOINT",
        "CHECKLIST_STORAGE_S3_ENDPOINT precisa ser exatamente https://s3.<região>.amazonaws.com, da região configurada, sem porta, usuário, senha, caminho, consulta nem fragmento. Vazio é recusado: com ele o SDK escolheria o destino por variáveis que a trava não vê.",
      );
    }
    const hasStaticAccessKey = value.CHECKLIST_STORAGE_S3_ACCESS_KEY_ID !== "";
    const hasStaticSecret = value.CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY !== "";
    if (hasStaticAccessKey !== hasStaticSecret) {
      storageIssue(
        hasStaticAccessKey ? "CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY" : "CHECKLIST_STORAGE_S3_ACCESS_KEY_ID",
        "CHECKLIST_STORAGE_S3_ACCESS_KEY_ID e CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY vêm as duas ou nenhuma (nenhuma = o papel da tarefa).",
      );
    }
  }

  // ── B-ASS-05 — G-BILLING-VAULT e G-BILLING-VAULT-PREV (plano §3.9, R-VLT-6) ─────────────────────────────────
  // Uma chave DECLARADA e inválida é erro de configuração em qualquer ambiente (não vira "cofre indisponível"
  // em silêncio). Ligar o canal em produção sem chave válida recusa o boot. Produção sem canal e sem chave
  // sobe: o cofre fica `unavailable` e só gravar credencial responde 503.
  if (value.BILLING_VAULT_KEY !== "" && !parseVaultKey(value.BILLING_VAULT_KEY)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["BILLING_VAULT_KEY"],
      message: "BILLING_VAULT_KEY precisa ser base64 de exatamente 32 bytes.",
    });
  }
  if (value.NODE_ENV === "production" && value.BILLING_PROVIDERS_ENABLED && !parseVaultKey(value.BILLING_VAULT_KEY)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["BILLING_VAULT_KEY"],
      message: "BILLING_PROVIDERS_ENABLED=true em produção exige BILLING_VAULT_KEY válida (base64 de 32 bytes).",
    });
  }
  if (value.BILLING_VAULT_KEY_PREVIOUS !== "") {
    const previous = parseVaultKey(value.BILLING_VAULT_KEY_PREVIOUS);
    const current = parseVaultKey(value.BILLING_VAULT_KEY);
    const previousVersion = value.BILLING_VAULT_KEY_PREVIOUS_VERSION;
    const problem = !previous
      ? "precisa ser base64 de exatamente 32 bytes"
      : !current
        ? "só vale junto de uma BILLING_VAULT_KEY válida"
        : previous.equals(current)
          ? "não pode ser igual à BILLING_VAULT_KEY"
          : previousVersion === undefined
            ? "exige BILLING_VAULT_KEY_PREVIOUS_VERSION"
            : previousVersion >= value.BILLING_VAULT_KEY_VERSION
              ? "exige BILLING_VAULT_KEY_PREVIOUS_VERSION menor que BILLING_VAULT_KEY_VERSION"
              : null;
    if (problem) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["BILLING_VAULT_KEY_PREVIOUS"],
        message: `BILLING_VAULT_KEY_PREVIOUS ${problem}.`,
      });
    }
  }

  // ── B-ASS-06 — G-BILLING-LOCAL (plano §3.9, R-PAY-5) ───────────────────────────────────────────────────────────
  if (value.BILLING_PROVIDER_ALLOW_LOCAL_HOSTS && value.NODE_ENV !== "test") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["BILLING_PROVIDER_ALLOW_LOCAL_HOSTS"],
      message: "BILLING_PROVIDER_ALLOW_LOCAL_HOSTS=true só é permitido em NODE_ENV=test (servidores falsos locais).",
    });
  }

  // ── B-ASS-08 — URL pública do webhook em produção com o canal ligado (plano §3.9) ──────────────────────────────
  if (value.NODE_ENV === "production" && value.BILLING_PROVIDERS_ENABLED && !/^https:\/\/.+/.test(value.BILLING_WEBHOOK_PUBLIC_BASE_URL)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["BILLING_WEBHOOK_PUBLIC_BASE_URL"],
      message: "BILLING_PROVIDERS_ENABLED=true em produção exige BILLING_WEBHOOK_PUBLIC_BASE_URL https://.",
    });
  }

  // ── B-LEG-M01-13 · R2-2 — portão de produção da consulta de placa (CA-13P-02; molde BILLING_PROVIDERS_ENABLED) ──
  // Mensagem FIXA: não ecoa o valor de nenhuma variável (endereço, idConta, credencial ou custo).
  if (value.NODE_ENV === "production" && value.VEHICLE_REGISTRY_ENABLED && !vehicleRegistryReady(value)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["VEHICLE_REGISTRY_ENABLED"],
      message: "VEHICLE_REGISTRY_ENABLED=true em produção exige endereço, credencial e custos configurados.",
    });
  }

  // ── B-EMAIL-SES — portão do e-mail transacional (CA-03) ────────────────────────────────────────────────────────────
  // Com `ses`, em QUALQUER ambiente (não há valor de dev que faça sentido mandar e-mail real): região na forma AWS,
  // remetente válido e base do link exatamente `https://<host>` (sem porta, usuário, caminho, consulta nem fragmento:
  // o token vai no fragmento `#t=` e a base não pode carregá-lo para outro lugar). As mensagens nomeiam a variável e
  // NUNCA ecoam o valor recebido. `disabled` não exige nada.
  if (value.EMAIL_DELIVERY_PROVIDER === "ses") {
    const emailIssue = (key: string, message: string): void => {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `B-EMAIL-SES: ${message}` });
    };
    // B-SENHA-CONVITE (F2, CA-09) — com o SES ligado na produção, o IP de verdade exige ao menos um salto
    // confiável: sem ele, login e recuperação leem o socket (o balanceador) e o limite por IP mistura todo
    // mundo. A mensagem nomeia a variável e nunca ecoa o valor.
    if (value.NODE_ENV === "production" && value.BILLING_WEBHOOK_TRUSTED_PROXY_HOPS === 0) {
      emailIssue(
        "BILLING_WEBHOOK_TRUSTED_PROXY_HOPS",
        "BILLING_WEBHOOK_TRUSTED_PROXY_HOPS precisa ser maior que 0 com EMAIL_DELIVERY_PROVIDER=ses em produção: é o que separa o IP de verdade atrás do balanceador.",
      );
    }
    if (!/^[a-z]{2}-[a-z]+-\d$/.test(value.EMAIL_SES_REGION)) {
      emailIssue("EMAIL_SES_REGION", "EMAIL_SES_REGION precisa ter a forma de região da AWS (por exemplo, sa-east-1).");
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.EMAIL_FROM_ADDRESS)) {
      emailIssue("EMAIL_FROM_ADDRESS", "EMAIL_FROM_ADDRESS precisa ser um endereço de e-mail válido com EMAIL_DELIVERY_PROVIDER=ses.");
    }
    if (/[<>"\r\n]/.test(value.EMAIL_FROM_NAME)) {
      emailIssue("EMAIL_FROM_NAME", "EMAIL_FROM_NAME não pode ter <, >, aspas nem quebra de linha.");
    }
    if (value.EMAIL_SES_CONFIGURATION_SET !== "" && !/^[A-Za-z0-9_-]{1,64}$/.test(value.EMAIL_SES_CONFIGURATION_SET)) {
      emailIssue("EMAIL_SES_CONFIGURATION_SET", "EMAIL_SES_CONFIGURATION_SET aceita só letras, números, _ e -, até 64 caracteres.");
    }
    if (!/^https:\/\/[a-z0-9.-]+$/i.test(value.EMAIL_LINK_BASE_URL)) {
      emailIssue(
        "EMAIL_LINK_BASE_URL",
        "EMAIL_LINK_BASE_URL precisa ser exatamente https://<host>, sem porta, usuário, caminho, consulta, fragmento nem barra final.",
      );
    }
  }
});

/** B-APP-SO-CAMPO — a exceção do administrador vale SÓ fora de produção. `"true"` em produção é recusada na subida
 *  pelo gate G-APP-ADMIN-ENTRY do superRefine; aqui o resolvedor é fail-closed (produção nunca devolve `true`). */
export function resolveMobileAppAdminEntry(value: "true" | "false" | undefined, nodeEnv: string): boolean {
  if (nodeEnv === "production") return false;
  return value === undefined ? true : value === "true";
}

const parsedEnv = envSchema.parse(process.env);

export const env = {
  ...parsedEnv,
  // Lista vazia = nenhuma organização. Minúsculas para comparar com o UUID do banco.
  MOBILE_NAVIGATION_AWS_TENANT_IDS: commaSeparated(parsedEnv.MOBILE_NAVIGATION_AWS_TENANT_IDS).map((id) => id.toLowerCase()),
  // Allowlist derivada (CSV → array). Vazio em dev/test → app.ts usa `origin: true` (permissivo);
  // em produção o superRefine garante array não-vazio e sem curinga.
  CORS_ORIGINS: parsedEnv.CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  // Ω5P PR-16 — allowlist do portal derivada (CSV → array). Vazio em dev/test → portal-app usa `origin: true`;
  // em produção o superRefine garante array não-vazio e sem curinga.
  PORTAL_CORS_ORIGINS: parsedEnv.PORTAL_CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  // Defaults de dev do portal (rejeitados em produção pelo gate acima). Nunca reusa o JWT do ERP.
  PORTAL_SESSION_SECRET: parsedEnv.PORTAL_SESSION_SECRET ?? "dev-only-portal-session-change-me",
  PORTAL_LOG_SECRET: parsedEnv.PORTAL_LOG_SECRET ?? "dev-only-portal-log-change-me",
  // Ω5P PR-18a — default de dev do authority-portal (rejeitado em produção pelo gate acima). ≠ owner ≠ ERP.
  PORTAL_AUTHORITY_SESSION_SECRET:
    parsedEnv.PORTAL_AUTHORITY_SESSION_SECRET ?? "dev-only-portal-authority-session-change-me",
  PORTAL_AUCTIONEER_LINK_SECRET:
    parsedEnv.PORTAL_AUCTIONEER_LINK_SECRET ?? "dev-only-auctioneer-link-secret-change-me",
  PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: parsedEnv.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET,
  // B-O6R-05 — default de DEV do Redis (em produção o gate G5 exige a URL declarada e fora do loopback).
  // Mesma mecânica dos secrets: optional no schema, `??` aqui. O tipo exportado continua `string`.
  REDIS_URL: parsedEnv.REDIS_URL ?? "redis://localhost:6379",
  JWT_SECRET: parsedEnv.JWT_SECRET ?? "dev-only-change-me-0123456789abcdef",
  JWT_REFRESH_SECRET: parsedEnv.JWT_REFRESH_SECRET ?? "dev-only-refresh-change-me",
  CHECKLIST_STORAGE_PROVIDER: parsedEnv.CHECKLIST_STORAGE_PROVIDER ?? parsedEnv.CHECKLIST_ATTACHMENT_STORAGE_DRIVER ?? "local",
  CHECKLIST_STORAGE_LOCAL_DIR: parsedEnv.CHECKLIST_STORAGE_LOCAL_DIR ?? parsedEnv.CHECKLIST_ATTACHMENT_STORAGE_PATH ?? "storage/checklist-attachments",
  CHECKLIST_STORAGE_MAX_FILE_SIZE_MB: parsedEnv.CHECKLIST_STORAGE_MAX_FILE_SIZE_MB ?? parsedEnv.CHECKLIST_ATTACHMENT_MAX_SIZE_MB ?? 10,
  CHECKLIST_STORAGE_ALLOWED_MIME_TYPES:
    parsedEnv.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES ??
    parsedEnv.CHECKLIST_ATTACHMENT_ALLOWED_MIME_TYPES ??
    DEFAULT_CHECKLIST_STORAGE_ALLOWED_MIME_TYPES,
  // B-O6R-07b (Ω6R-SEC-004) — DEFAULT DO SCANNER POR AMBIENTE, e não por quem chama.
  // `production` (que é o que `fly.staging.toml:31` e `Dockerfile:25` declaram — staging INCLUSO) →
  // `unavailable`: fail-closed, todo upload responde 503 e nada é gravado. `development`/`test` →
  // `noop`, para a máquina de desenvolvimento e a suíte continuarem funcionando.
  // ESQUECER a variável em produção cai em `unavailable` — o lado seguro. SETAR `noop` em produção não
  // sobe: o gate G-EVIDENCE-SCANNER do superRefine recusa o boot.
  MOBILE_APP_ADMIN_ENTRY: resolveMobileAppAdminEntry(parsedEnv.MOBILE_APP_ADMIN_ENTRY, parsedEnv.NODE_ENV),
  EVIDENCE_SCANNER:
    parsedEnv.EVIDENCE_SCANNER ?? (parsedEnv.NODE_ENV === "production" ? "unavailable" : "noop"),
  CLAMAV_MAX_DB_AGE_HOURS:
    parsedEnv.CLAMAV_MAX_DB_AGE_HOURS ?? (parsedEnv.NODE_ENV === "production" ? 72 : 0),
  // B-SAN3-05 — DEFAULT DA TRAVA POR AMBIENTE (mesma forma do EVIDENCE_SCANNER): esquecer a variável em
  // produção (staging incluso — NODE_ENV=production) cai em `enforce`, o lado seguro.
  DATABASE_RUNTIME_ROLE_GUARD:
    parsedEnv.DATABASE_RUNTIME_ROLE_GUARD ?? (parsedEnv.NODE_ENV === "production" ? "enforce" : "skip"),
};

// B-LEG-M11-05F (E4-3/E4-5) — a derivação de conta exige raiz de 32+ caracteres. Fora de produção
// (complemento exato do portão acima) a raiz curta é ESTICADA por SHA-256, para dev e CI seguirem
// funcionando sem afrouxar o crypto. Em produção não há esticamento: o portão recusa a subida.
// A decisão fica AQUI e o consumidor só pergunta o booleano: o valor do segredo do ERP não sai destes
// pontos fechados (guarda (c) de users-acesso-seg-portao-estatico). O aviso é do consumidor, pelo logger:
// este módulo é importado pelo próprio logger e não pode escrever (guarda G3 de sec-log-sanitiza).
export function accountSecurityRootSecretIsStretched(): boolean {
  return !(env.NODE_ENV === "production" || env.JWT_SECRET.length >= 32);
}

export function getAccountSecurityRootSecret(): string {
  const secret = env.JWT_SECRET;
  if (!accountSecurityRootSecretIsStretched()) {
    return secret;
  }
  return createHash("sha256").update(`dev-only-stretch:${secret}`).digest("hex");
}

