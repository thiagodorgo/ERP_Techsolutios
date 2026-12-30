import { AlertTriangle, CheckCircle2, ChevronDown, Circle, Clock, Info, Search, User } from "lucide-react";
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { KpiStatCard, StaleDataBanner, StatePanel } from "../../../../components/patterns";
import { Card, Modal, Select, Skeleton, Tabs } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { Appearance } from "../../../appearance";
import { getLatestVehicleLookupSummary } from "../processes.service";
import type { ProcessDetail, ProcessesApiContext, VehicleLookupField, VehicleLookupItem, VehicleLookupRestriction } from "../processes.types";
import { useVehicleLookup, type VehicleLookupBlock, type VehicleLookupNotice } from "../useVehicleLookup";

// B-LEG-M01-13 (fatia 13b) — "Consulta externa do veículo" na Ficha do processo. Referência aprovada (EM-MAQ-13b):
// `EXEC/maquetes/consulta-veicular-dossie-m01-13b-3opcoes.html`, nas 3 aparências da Ficha (escolha pessoal do usuário,
// padrão A): A = cartão na página padrão, logo abaixo de Restrições legais; B = indicadores clicáveis e abas; C = resumo
// que abre, com o saldo sempre à vista. Regras que valem nas três (plano §3.7 e ERRATA-CRIT-13b-001):
// - nunca "sem restrição": sem consulta é "Não consultado"; lista vazia só existe em consulta encontrada e vira
//   "A consulta de <data> não informou restrição"; em "não encontrado" e "falhou", as restrições são "não informadas";
// - custo e moeda só aparecem quando o servidor os devolve; o saldo é do ator, lido de `/parties/external-lookups/me`;
// - datas ISO viram data e hora de São Paulo; chaves da ficha (`vehicleYear`…) viram os rótulos da ficha.

const SAO_PAULO = "America/Sao_Paulo";

function partes(iso: string): Record<string, string> | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const out: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("pt-BR", { timeZone: SAO_PAULO, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date)) out[part.type] = part.value;
  return out;
}

/** "18/12/2026 09:14" em São Paulo. */
export function formatarDataHora(iso: string | null): string {
  const p = iso ? partes(iso) : null;
  return p ? `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}` : "data não informada";
}

/** "02:30" em São Paulo. */
export function formatarHora(iso: string | null): string {
  const p = iso ? partes(iso) : null;
  return p ? `${p.hour}:${p.minute}` : "—";
}

const FIELD_LABELS: Readonly<Record<VehicleLookupField, string>> = {
  vehicleBrand: "Marca",
  vehicleModel: "Modelo",
  vehicleColor: "Cor",
  vehicleYear: "Ano",
  vehicleChassis: "Chassi",
  vehicleRenavam: "RENAVAM",
};
const FIELD_ORDER: readonly VehicleLookupField[] = ["vehicleBrand", "vehicleModel", "vehicleColor", "vehicleYear", "vehicleChassis", "vehicleRenavam"];

function codigosRestricao(restrictions: readonly VehicleLookupRestriction[]): string[] {
  return restrictions.map((r) => r.code);
}

function fraseListaVazia(data: string): string {
  const textoListaVazia = "A consulta de " + data + " não informou restrição.";
  return textoListaVazia;
}

/** Data em que a base informou os dados (ou, se ela não disse, a da consulta). */
function dataDaBase(item: VehicleLookupItem): string {
  return formatarDataHora(item.observedAt ?? item.occurredAt);
}

function nomeDaFonte(source: VehicleLookupItem["source"]): string {
  if (source === "vehicle_registry_checktudo_http_m01_13") return "Checktudo";
  return source ? "Base veicular" : "Não informada";
}

type LatestLookup = Awaited<ReturnType<typeof getLatestVehicleLookupSummary>>;
type LookupSummaryState =
  | { readonly kind: "loading" | "denied" | "error" }
  | { readonly kind: "ready"; readonly item: LatestLookup };

export function VehicleLookupSummary({ context, processId }: { readonly context: ProcessesApiContext; readonly processId: string }) {
  const [state, setState] = useState<LookupSummaryState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void getLatestVehicleLookupSummary(context, processId, controller.signal).then(
      (item) => { if (!controller.signal.aborted) setState({ kind: "ready", item }); },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        const denied = cause instanceof ApiError && (cause.status === 403 || cause.status === 404);
        setState({ kind: denied ? "denied" : "error" });
      },
    );
    return () => controller.abort();
  }, [context, processId, attempt]);

  return (
    <div data-testid="vehicle-lookup-summary">
      <Card title="Última consulta externa do veículo">
        {state.kind === "loading" ? <div aria-label="Carregando a consulta externa" aria-busy="true"><Skeleton lines={2} /></div> : null}
        {state.kind === "denied" ? <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode ler a consulta deste veículo." /> : null}
        {state.kind === "error" ? (
          <div role="alert">
            <p>Não foi possível carregar a última consulta externa.</p>
            <button type="button" className="pat-link" onClick={() => { setState({ kind: "loading" }); setAttempt((value) => value + 1); }}>Tentar novamente</button>
          </div>
        ) : null}
        {state.kind === "ready" && (state.item ? (
          <dl className="lookup-properties">
            <div><dt>Fonte</dt><dd>{nomeDaFonte(state.item.source)}</dd></div>
            <div><dt>Consultado em</dt><dd>{formatarDataHora(state.item.occurredAt)}</dd></div>
            <div><dt>Dados da base de</dt><dd>{formatarDataHora(state.item.observedAt)}</dd></div>
          </dl>
        ) : <p>Nenhuma consulta externa foi feita para este veículo.</p>)}
      </Card>
    </div>
  );
}

function custoDaConsulta({ unitCost, currency }: VehicleLookupItem): { display: string; exact: string } | null {
  const decimal = /^(\d+)(?:\.(\d{1,6}))?$/.exec(unitCost ?? "");
  if (!decimal || !currency || !/^[A-Z]{3}$/.test(currency)) return null;
  const [, whole, fraction = ""] = decimal;
  const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const format = (units: bigint, digits: string) => money.formatToParts(units)
    .map((part) => part.type === "fraction" ? digits : part.value)
    .join("");
  const [first, second, rounding] = fraction.padEnd(3, "0");
  const cents = BigInt(whole) * 100n + BigInt(first + second) + (rounding >= "5" ? 1n : 0n);
  return {
    display: format(cents / 100n, String(cents % 100n).padStart(2, "0")),
    exact: format(BigInt(whole), fraction.padEnd(2, "0")),
  };
}

function resultadoTexto(item: VehicleLookupItem): string {
  return item.status === "FOUND" ? "Encontrado" : item.status === "NOT_FOUND" ? "Não encontrado" : "Falhou";
}

function fichaTexto(item: VehicleLookupItem): string {
  if (item.status !== "FOUND") return "Sem alteração";
  if (item.vehicleApplication === "FILLED") return item.filledFields.length === 1 ? "1 campo preenchido" : `${item.filledFields.length} campos preenchidos`;
  if (item.vehicleApplication === "NO_EMPTY_FIELD") return "Sem campo vazio";
  return "Ficha não atualizada";
}

function restricoesTexto(item: VehicleLookupItem): string {
  if (item.status !== "FOUND" || !item.restrictions) return "Não informadas";
  return item.restrictions.length ? `${item.restrictions.length} informada${item.restrictions.length === 1 ? "" : "s"}` : "Nenhuma informada";
}

function falhaTexto(item: VehicleLookupItem): string {
  return item.failureReason === "timeout" ? "A base não respondeu a tempo." : "A base estava indisponível.";
}

const RESULT_COLOR: Readonly<Record<VehicleLookupItem["status"], string>> = { FOUND: "var(--color-status-success)", NOT_FOUND: "var(--text-muted)", FAILED: "var(--color-status-danger)" };

function Resultado({ item }: { readonly item: VehicleLookupItem }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: RESULT_COLOR[item.status] }} />
      {resultadoTexto(item)}
    </span>
  );
}

const neutralText: CSSProperties = { margin: 0, display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.5 };
const subTitle: CSSProperties = { fontSize: 11, fontWeight: 800, letterSpacing: 0.4, textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 8px" };
const noticeBox = (tone: "info" | "danger" | "success"): CSSProperties => ({
  display: "flex",
  gap: 8,
  alignItems: "flex-start",
  padding: "10px 12px",
  borderRadius: 10,
  fontSize: 13,
  lineHeight: 1.5,
  border: `1px solid ${tone === "danger" ? "color-mix(in srgb, var(--color-status-danger) 30%, var(--surface-panel))" : tone === "success" ? "color-mix(in srgb, var(--color-status-success) 30%, var(--surface-panel))" : "var(--border-subtle)"}`,
  background: tone === "danger" ? "color-mix(in srgb, var(--color-status-danger) 8%, var(--surface-panel))" : tone === "success" ? "color-mix(in srgb, var(--color-status-success) 10%, var(--surface-panel))" : "var(--surface-panel-muted)",
  color: tone === "danger" ? "var(--color-status-danger)" : "var(--text-primary)",
});

function AcessoNaoPermitido() {
  return (
    <StatePanel
      tone="forbidden"
      embedded
      title="Acesso não permitido"
      detail="Você não pode consultar a base externa nem ver as consultas deste processo. O seu perfil não tem a consulta externa, ou o pátio do processo está fora do seu acesso."
    />
  );
}

const BLOCK_TEXT: Readonly<Record<VehicleLookupBlock, readonly [string, string]>> = {
  quota_error: ["Aguardando o seu saldo de hoje", "Não foi possível ler o seu saldo de consultas. Tente carregar de novo."],
  provider_unavailable: ["Consulta externa indisponível no momento", "A ligação com a base de dados de veículos não está ativa agora. Nada é consumido e o seu limite não muda."],
  limit_reached: ["", "Se precisar de mais, fale com o administrador da organização."],
  no_daily_limit: ["Seu limite diário de consultas não foi definido", "Sem limite definido não é possível consultar. Peça ao administrador da organização."],
  in_removal: ["Disponível depois de confirmar a entrada", "O veículo ainda está em remoção. A consulta abre quando a entrada no pátio for confirmada."],
  no_plate: ["Processo sem placa", "A consulta é feita pela placa. Informe a placa em Corrigir dados."],
};

type LookupApi = ReturnType<typeof useVehicleLookup>;

/** Saldo do ator + botão. O botão só liga com `availability = AVAILABLE`; desligado, a frase diz por quê. */
function Saldo({ api, plate, buttonRef, onOpen }: { readonly api: LookupApi; readonly plate: string | null; readonly buttonRef: RefObject<HTMLButtonElement | null>; readonly onOpen: () => void }) {
  const quota = api.quotaLoad.status === "ready" ? api.quotaLoad.quota : null;
  const resetsAt = quota?.resetsAt ?? null;
  const horaRenova = formatarHora(resetsAt);
  const limit = quota?.dailyLimit ?? null;
  const used = quota?.usedToday ?? 0;
  const block = api.block;
  let title: string;
  let detail: string;
  if (block === "limit_reached") {
    title = `Você usou as ${limit ?? used} consultas de hoje`;
    detail = `O limite renova às ${horaRenova}. ${BLOCK_TEXT.limit_reached[1]}`;
  } else if (block) {
    [title, detail] = BLOCK_TEXT[block];
  } else if (quota && limit !== null) {
    title = `Suas consultas hoje: ${used} de ${limit}`;
    detail = `Restam ${quota.remainingToday ?? Math.max(0, limit - used)} · renova às ${horaRenova}${api.stale ? " · o saldo pode ter mudado" : ""}`;
  } else {
    title = "Lendo o seu saldo de consultas…";
    detail = "";
  }
  const pct = quota && limit ? Math.min(100, Math.round((used / limit) * 100)) : null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between", padding: "12px 14px", borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--surface-panel-muted)", marginBottom: 14 }}>
      <div style={{ minWidth: 220, flex: "1 1 260px" }}>
        <div style={{ fontSize: 13.5, fontWeight: 800, color: "var(--text-primary)" }}>{title}</div>
        {detail ? <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{detail}</div> : null}
        {pct !== null && !block ? (
          <div role="img" aria-label={`${used} de ${limit} consultas usadas hoje`} style={{ height: 6, borderRadius: 999, background: "var(--border-subtle)", marginTop: 8, overflow: "hidden" }}>
            <span style={{ display: "block", height: "100%", width: `${pct}%`, background: "var(--color-status-info)" }} />
          </div>
        ) : null}
      </div>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
        <button
          ref={buttonRef}
          type="button"
          className="pat-btn pat-btn--primary"
          data-cv="consultar"
          disabled={!api.canConsult}
          aria-disabled={!api.canConsult}
          title={block ? title : undefined}
          onClick={() => {
            if (api.canConsult) onOpen();
          }}
        >
          <Search size={14} aria-hidden="true" /> {api.consulting ? "Consultando…" : `Consultar placa ${plate ?? ""}`.trim()}
        </button>
        {api.consulting ? (
          <small role="status" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>Consultando a placa {plate} na base externa…</small>
        ) : api.canConsult ? (
          <small style={{ fontSize: 11.5, color: "var(--text-muted)" }}>Consome 1 consulta do seu limite diário. Só preenche campo vazio da ficha.</small>
        ) : null}
      </div>
    </div>
  );
}

function noticeText(notice: VehicleLookupNotice, horaRenova: string): { readonly tone: "info" | "danger" | "success"; readonly text: string } {
  switch (notice.kind) {
    case "done": {
      const item = notice.item;
      const when = `Consulta feita às ${formatarHora(item.occurredAt)}.`;
      if (item.status === "NOT_FOUND") return { tone: "info", text: `${when} A placa não foi encontrada na base; a ficha não mudou.` };
      if (item.status === "FAILED") return { tone: "danger", text: `${when} A base não respondeu; nada foi consumido.` };
      const fields = item.vehicleApplication === "FILLED" ? `${item.filledFields.map((field) => FIELD_LABELS[field]).join(", ")} preenchido(s) na ficha.` : item.vehicleApplication === "NO_EMPTY_FIELD" ? "Nenhum campo vazio para preencher." : "A ficha não foi atualizada.";
      return { tone: "success", text: `${when} ${fields}` };
    }
    case "provider_unavailable":
      return { tone: "danger", text: "A base externa não respondeu. Nada foi cobrado e o seu limite não mudou. Tente de novo." };
    case "daily_limit_reached":
      return { tone: "danger", text: `Você usou as consultas de hoje. Renova às ${horaRenova}.` };
    case "daily_limit_not_configured":
      return { tone: "danger", text: "Seu limite diário não foi definido. Peça ao administrador." };
    case "process_not_confirmed":
      return { tone: "info", text: "A consulta abre depois de confirmar a entrada no pátio." };
    case "plate_required":
      return { tone: "info", text: "O processo não tem placa. Informe a placa em Corrigir dados." };
    case "not_applied":
      return { tone: "danger", text: "A consulta foi feita e registrada, mas a ficha não foi atualizada. Confira e use Corrigir dados." };
    default:
      return { tone: "danger", text: "A consulta não foi concluída. Confira o histórico abaixo antes de tentar de novo." };
  }
}

/** Valor da ficha para a comparação, na mesma forma que a consulta devolve. */
function fichaValue(process: ProcessDetail, field: VehicleLookupField): string | null {
  const raw = { vehicleBrand: process.vehicleBrand, vehicleModel: process.vehicleModel, vehicleColor: process.vehicleColor, vehicleYear: process.vehicleYear, vehicleChassis: process.vehicleChassis, vehicleRenavam: process.vehicleRenavam }[field];
  return raw === null || raw === undefined || raw === "" ? null : String(raw);
}

function consultaValue(item: VehicleLookupItem, field: VehicleLookupField): string | null {
  const v = item.vehicle;
  if (!v) return null;
  const raw = { vehicleBrand: v.brand, vehicleModel: v.model, vehicleColor: v.color, vehicleYear: v.year, vehicleChassis: v.chassis, vehicleRenavam: v.renavam }[field];
  return raw === null || raw === undefined || raw === "" ? null : String(raw);
}

const SIT_STYLE: Readonly<Record<"prench" | "igual" | "difer" | "nada", readonly [string, string, string]>> = {
  prench: ["Preenchido pela consulta", "color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))", "var(--color-status-success)"],
  igual: ["Igual à ficha", "var(--surface-panel-muted)", "var(--text-secondary)"],
  difer: ["Diferente · ficha mantida", "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", "var(--color-status-warning)"],
  nada: ["A base não informou", "var(--surface-panel-muted)", "var(--text-muted)"],
};

function Comparacao({ process, item }: { readonly process: ProcessDetail; readonly item: VehicleLookupItem }) {
  return (
    <>
      <div style={{ overflowX: "auto" }}>
        <table className="ui-table">
          <thead>
            <tr>
              <th>Campo</th>
              <th>Na ficha</th>
              <th>Na consulta</th>
              <th>Situação</th>
            </tr>
          </thead>
          <tbody>
            {FIELD_ORDER.map((field) => {
              const ficha = fichaValue(process, field);
              const consulta = consultaValue(item, field);
              const sit = consulta === null ? "nada" : item.filledFields.includes(field) ? "prench" : ficha !== null && ficha.trim().toLowerCase() === consulta.trim().toLowerCase() ? "igual" : "difer";
              const [label, bg, fg] = SIT_STYLE[sit];
              return (
                <tr key={field}>
                  <td>{FIELD_LABELS[field]}</td>
                  <td>{ficha ?? "—"}</td>
                  <td>{consulta ?? "—"}</td>
                  <td>
                    <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: 999, fontSize: 11.5, fontWeight: 700, background: bg, color: fg }}>{label}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p style={{ ...neutralText, marginTop: 8, fontSize: 12 }}>
        <Info size={13} aria-hidden="true" /> <span>A consulta só preenche campo vazio. Para trocar o que já está na ficha, use Corrigir dados.</span>
      </p>
    </>
  );
}

function Restricoes({ item }: { readonly item: VehicleLookupItem | null }) {
  if (!item) return <p style={neutralText}><Info size={14} aria-hidden="true" /> <span>Restrições da base: não consultadas.</span></p>;
  if (item.status !== "FOUND" || !item.restrictions) {
    return <p style={neutralText}><Info size={14} aria-hidden="true" /> <span>A consulta de {formatarDataHora(item.occurredAt)} não trouxe dados do veículo. Restrições da base: não informadas.</span></p>;
  }
  const codes = codigosRestricao(item.restrictions);
  if (!codes.length) {
    return (
      <p style={neutralText}>
        <Info size={14} aria-hidden="true" /> <span>{fraseListaVazia(dataDaBase(item))} Isso não quer dizer que o veículo esteja livre de restrição: confira os órgãos antes de liberar.</span>
      </p>
    );
  }
  return (
    <>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
        {codes.map((code, index) => (
          <li key={`${code}-${index}`} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
            <AlertTriangle size={14} aria-hidden="true" color="var(--color-status-escalated)" />
            <span>
              Código informado pela base: {code}
            </span>
          </li>
        ))}
      </ul>
      <p style={{ ...neutralText, marginTop: 8, fontSize: 12 }}>
        <Info size={13} aria-hidden="true" /> <span>Informadas pela base em {dataDaBase(item)}. É alerta: não entra sozinha em Restrições legais e não muda a situação do processo.</span>
      </p>
    </>
  );
}

function Ultima({ process, items }: { readonly process: ProcessDetail; readonly items: readonly VehicleLookupItem[] }) {
  const last = items[0];
  if (!last) {
    return (
      <div style={{ ...noticeBox("info"), alignItems: "center" }}>
        <Search size={18} aria-hidden="true" />
        <div>
          <b>Não consultado</b>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Nenhuma consulta externa foi feita para este processo. Os dados do veículo e as restrições da base ainda não foram consultados.</div>
        </div>
      </div>
    );
  }
  const header = (
    <p style={{ ...neutralText, marginBottom: 10 }}>
      <Clock size={14} aria-hidden="true" />
      <span>
        Última consulta: <b>consultado em {formatarDataHora(last.occurredAt)}</b>
        {last.performedByName ? ` por ${last.performedByName}` : ""} · <Resultado item={last} /> · Fonte: {nomeDaFonte(last.source)}
      </span>
    </p>
  );
  if (last.status === "NOT_FOUND") {
    return (
      <>
        {header}
        <div style={noticeBox("info")}>
          <Info size={15} aria-hidden="true" />
          <span>A placa {process.vehiclePlate ?? ""} não foi encontrada na base em {formatarDataHora(last.occurredAt)}. A ficha não mudou e as restrições da base não foram informadas. A consulta contou no limite de quem consultou.</span>
        </div>
      </>
    );
  }
  if (last.status === "FAILED") {
    // A falha não apaga o que a base já informou: mostra as restrições da última consulta que encontrou o veículo.
    const found = items.find((item) => item.status === "FOUND") ?? null;
    return (
      <>
        {header}
        <div style={noticeBox("danger")}>
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{falhaTexto(last)} A ficha não mudou{found ? "" : ", as restrições da base não foram informadas"} e esta tentativa não contou no limite. Pode consultar de novo; o lançamento manual segue normal.</span>
        </div>
        {found ? (
          <div style={{ marginTop: 12 }}>
            <div style={subTitle}>Restrições da última consulta encontrada · {formatarDataHora(found.occurredAt)}</div>
            <Restricoes item={found} />
          </div>
        ) : null}
      </>
    );
  }
  return (
    <>
      {header}
      {last.vehicleApplication === "NOT_APPLIED" ? (
        <div style={{ ...noticeBox("danger"), marginBottom: 10 }}>
          <AlertTriangle size={15} aria-hidden="true" />
          <span>A consulta foi registrada, mas a ficha não foi atualizada. Confira e use Corrigir dados se precisar.</span>
        </div>
      ) : null}
      <div className="lookup-comparison">
        <div>
          <h3 className="lookup-comparison-title">Dados do veículo · ficha × consulta</h3>
          <Comparacao process={process} item={last} />
        </div>
        <div>
          <h3 className="lookup-comparison-title">Restrições informadas pela base</h3>
          <Restricoes item={last} />
        </div>
      </div>
    </>
  );
}

function Detalhe({ item }: { readonly item: VehicleLookupItem }) {
  const ficha =
    item.status !== "FOUND"
      ? "Sem alteração na ficha."
      : item.vehicleApplication === "FILLED"
        ? `Preencheu ${item.filledFields.map((field) => FIELD_LABELS[field]).join(", ")} (só campos que estavam vazios).`
        : item.vehicleApplication === "NO_EMPTY_FIELD"
          ? "Não havia campo vazio para preencher; a ficha ficou como estava."
          : "O resultado foi registrado, mas a ficha não foi atualizada. Confira e use Corrigir dados se precisar.";
  const codes = item.status === "FOUND" && item.restrictions ? codigosRestricao(item.restrictions) : null;
  const custo = custoDaConsulta(item);
  const field = (label: string, value: ReactNode) => (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{value}</span>
    </div>
  );
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 190px), 1fr))" }}>
        <div className="pat-ab-detail-col">
          {field("Consultado em", formatarDataHora(item.occurredAt))}
          {field("Por", item.performedByName ?? "—")}
          {field("Dados da base de", item.status === "FOUND" ? dataDaBase(item) : "não informado")}
          {field("Fonte", nomeDaFonte(item.source))}
          {custo === null ? null : field("Custo da consulta", <span title={custo.exact}>{custo.display}</span>)}
        </div>
        <div className="pat-ab-detail-col">
          {field("Resultado", <Resultado item={item} />)}
          {field("Ficha", ficha)}
          {item.status === "FAILED" ? field("Motivo", `${falhaTexto(item)} Não contou no limite.`) : null}
        </div>
        <div className="pat-ab-detail-col">
          {field(
            "Restrições",
            codes === null ? "Não informadas." : codes.length ? codes.map((code, index) => <span key={`${code}-${index}`} style={{ display: "block" }}>{code}</span>) : fraseListaVazia(dataDaBase(item)),
          )}
        </div>
      </div>
    </div>
  );
}

type HistFilter = "FOUND" | "NOT_FOUND" | "FAILED" | "restr" | null;
const FILTER_LABEL: Readonly<Record<Exclude<HistFilter, null>, string>> = { FOUND: "Encontradas", NOT_FOUND: "Não encontradas", FAILED: "Que falharam", restr: "Com restrição informada" };

function applyFilter(items: readonly VehicleLookupItem[], filter: HistFilter): readonly VehicleLookupItem[] {
  if (!filter) return items;
  if (filter === "restr") return items.filter((item) => item.status === "FOUND" && (item.restrictions?.length ?? 0) > 0);
  return items.filter((item) => item.status === filter);
}

const historyColumns: readonly DenseColumn<VehicleLookupItem>[] = [
  { key: "quando", header: "Consultado em", width: "22%", render: (item) => formatarDataHora(item.occurredAt) },
  { key: "resultado", header: "Resultado", width: "21%", render: (item) => <Resultado item={item} /> },
  { key: "ficha", header: "Ficha", width: "20%", render: (item) => item.status === "FOUND" && item.vehicleApplication === "FILLED" ? (item.filledFields.length === 1 ? "1 preenchido" : `${item.filledFields.length} preenchidos`) : fichaTexto(item) },
  { key: "restricoes", header: "Restrições", width: "19%", render: (item) => item.status === "FOUND" && item.restrictions?.length === 0 ? "Nenhuma" : restricoesTexto(item) },
  { key: "por", header: "Por", render: (item) => item.performedByName ?? "—" },
];
function Historico({ items, filter, onClearFilter, onFilter }: {
  readonly items: readonly VehicleLookupItem[];
  readonly filter: HistFilter;
  readonly onClearFilter: () => void;
  readonly onFilter?: (filter: HistFilter) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  if (!items.length) return null;
  const rows = applyFilter(items, filter);
  return (
    <div style={{ marginTop: 14 }}>
      <div className="pat-table__topbar credentials-toolbar">
        <span style={{ fontSize: 13, fontWeight: 800 }}>Consultas deste processo</span>
        {onFilter ? (
          <Select label="Situação" value={filter ?? ""} onChange={(event) => onFilter((event.target.value || null) as HistFilter)}>
            <option value="">Todas</option>
            {Object.entries(FILTER_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        ) : null}
        <span className="pat-table__count">
          {rows.length} de {items.length}
        </span>
      </div>
      {filter && !onFilter ? (
        <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip">
            Filtro: {FILTER_LABEL[filter]}
            <button type="button" aria-label="Tirar o filtro" onClick={onClearFilter}>
              ×
            </button>
          </span>
        </div>
      ) : null}
      {rows.length ? (
        <DenseTable columns={historyColumns} rows={rows} keyForRow={(item) => item.id} sort={null} onSort={() => {}}
          expandedKey={open} onRowClick={(item) => setOpen((current) => current === item.id ? null : item.id)}
          renderDetail={(item) => <Detalhe item={item} />}
          cellTitle={(item, key) => {
            if (key === "ficha") return fichaTexto(item);
            if (key === "restricoes") return restricoesTexto(item);
            if (key === "por") return item.performedByName ?? undefined;
            return undefined;
          }}
          detailColumnWidth={32}
        />
      ) : <p className="pat-table__empty">Nenhuma consulta com este filtro. Tire o filtro para ver todas.</p>}
    </div>
  );
}

function counts(items: readonly VehicleLookupItem[]) {
  const lastFound = items.find((item) => item.status === "FOUND") ?? null;
  return {
    total: items.length,
    found: items.filter((item) => item.status === "FOUND").length,
    notFound: items.filter((item) => item.status === "NOT_FOUND").length,
    failed: items.filter((item) => item.status === "FAILED").length,
    lastFound,
    restr: lastFound?.restrictions?.length ?? null,
  };
}

/** Pop-up de confirmação (centralizado, em paisagem): saldo, regra "só campo vazio" e o aviso de consulta repetida. */
function ConfirmModal({ plate, remaining, lastAt, onCancel, onConfirm }: { readonly plate: string | null; readonly remaining: number | null; readonly lastAt: string | null; readonly onCancel: () => void; readonly onConfirm: () => void }) {
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    confirmRef.current?.focus();
  }, []);
  const onKeyDown = (event: Pick<KeyboardEvent<HTMLDivElement>, "key" | "preventDefault" | "stopPropagation">) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };
  const info: CSSProperties = { padding: "12px 14px", borderRadius: 12, border: "1px solid var(--border-subtle)", display: "grid", alignContent: "start", gap: 4 };
  return (
    <div data-cv="modal" onKeyDown={onKeyDown}>
      <Modal title={`Consultar a placa ${plate ?? ""}?`} open onClose={onCancel} size="lg">
        <div className="lookup-confirm-fields">
          <div style={info}>
            <span style={subTitle}>Seu saldo</span>
            <b>{remaining === null ? "Usa 1 consulta do seu limite de hoje" : `Usa 1 das ${remaining} consultas que restam hoje`}</b>
            <small style={{ color: "var(--text-muted)" }}>consome 1 consulta do seu limite diário</small>
          </div>
          <div style={info}>
            <span style={subTitle}>O que muda na ficha</span>
            <b>Só os campos vazios são preenchidos</b>
            <small style={{ color: "var(--text-muted)" }}>o que já está escrito não muda</small>
          </div>
          {lastAt ? (
            <div style={info}>
              <span style={subTitle}>Consulta anterior</span>
              <span>Este processo já foi consultado em {formatarDataHora(lastAt)}. Uma nova consulta consome outra consulta do seu limite.</span>
            </div>
          ) : null}
        </div>
        <footer style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button type="button" className="pat-btn" data-cv="cancelar" onClick={onCancel}>
            Cancelar
          </button>
          <button ref={confirmRef} type="button" className="pat-btn pat-btn--primary" data-cv="confirmar" onClick={onConfirm}>
            <Search size={14} aria-hidden="true" /> Consultar
          </button>
        </footer>
      </Modal>
    </div>
  );
}

export function VehicleLookupPanel({ appearance, process, context, onFichaChanged }: { readonly appearance: Appearance; readonly process: ProcessDetail; readonly context: ProcessesApiContext; readonly onFichaChanged: () => void }) {
  const api = useVehicleLookup(context, process, onFichaChanged);
  const { estado, items } = api;
  const [modalOpen, setModalOpen] = useState(false);
  const [filter, setFilter] = useState<HistFilter>(null);
  const [tabB, setTabB] = useState<"ultima" | "restr" | "hist">("ultima");
  const [openC, setOpenC] = useState(true);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);

  // Foco devolvido ao botão quando o pop-up fecha (Escape, Cancelar ou Consultar).
  useEffect(() => {
    if (wasOpen.current && !modalOpen) buttonRef.current?.focus();
    wasOpen.current = modalOpen;
  }, [modalOpen]);

  const quota = api.quotaLoad.status === "ready" ? api.quotaLoad.quota : null;
  const horaRenovaAviso = formatarHora(quota?.resetsAt ?? null);
  const last = items[0] ?? null;
  const c = counts(items);

  const action =
    estado === "pronto" ? (
      <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontSize: 12, color: "var(--text-muted)" }}>
        <span>{last ? `consultado em ${formatarDataHora(last.occurredAt)}` : "não consultado"}</span>
        <button type="button" className="pat-link" data-cv="recarregar" onClick={api.reload}>
          Atualizar
        </button>
      </span>
    ) : undefined;

  const saldo = <Saldo api={api} plate={process.vehiclePlate} buttonRef={buttonRef} onOpen={() => setModalOpen(true)} />;
  const notice = api.notice ? noticeText(api.notice, horaRenovaAviso) : null;
  const noticeEl = notice ? (
    <div role="status" style={{ ...noticeBox(notice.tone), marginBottom: 12 }}>
      {notice.tone === "success" ? <CheckCircle2 size={15} aria-hidden="true" /> : <Info size={15} aria-hidden="true" />}
      <span>{notice.text}</span>
    </div>
  ) : null;
  const staleEl = api.stale ? <StaleDataBanner lastUpdatedAt={api.lastUpdatedAt} onRetry={api.reload} /> : null;

  const filterTo = (next: HistFilter) => setFilter((current) => (current === next ? null : next));

  function corpo(): ReactNode {
    if (estado === "carregando") {
      return (
        <div aria-busy="true">
          <Skeleton lines={4} />
          <span role="status" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
            Carregando as consultas externas…
          </span>
        </div>
      );
    }
    if (estado === "sem_acesso") return <AcessoNaoPermitido />;
    if (estado === "erro") {
      return (
        <>
          {saldo}
          <div role="alert" style={noticeBox("danger")}>
            <AlertTriangle size={15} aria-hidden="true" />
            <span style={{ flex: 1 }}>Não foi possível carregar as consultas externas deste processo. A ficha ao redor continua valendo.</span>
            <button type="button" className="pat-link" data-cv="recarregar" onClick={api.reload}>
              Tentar de novo
            </button>
          </div>
        </>
      );
    }

    if (appearance === "B") {
      const tabs = [
        { id: "ultima", label: "Última consulta" },
        { id: "restr", label: c.restr === null ? "Restrições informadas" : `Restrições informadas (${c.restr})` },
        { id: "hist", label: `Histórico (${c.total})` },
      ];
      return (
        <>
          {staleEl}
          {noticeEl}
          {items.length ? (
            <div className="pat-kpi-row pat-kpi-row--4">
              <KpiStatCard icon={User} iconColor="var(--color-status-info)" iconBg="color-mix(in srgb, var(--color-status-info) 10%, var(--surface-panel))" value={quota && quota.dailyLimit !== null ? `${quota.usedToday} de ${quota.dailyLimit}` : "—"} label="Suas consultas hoje" hint={quota && quota.dailyLimit !== null ? `restam ${quota.remainingToday ?? 0}` : "saldo não lido"} />
              <KpiStatCard icon={Search} iconColor="var(--color-status-pending)" iconBg="color-mix(in srgb, var(--color-status-pending) 10%, var(--surface-panel))" value={c.total} label="Consultas neste processo" hint={last ? `última em ${formatarDataHora(last.occurredAt)}` : ""} onClick={() => { setFilter(null); setTabB("hist"); }} pressed={tabB === "hist" && filter === null} />
              <KpiStatCard icon={CheckCircle2} iconColor="var(--color-status-success)" iconBg="color-mix(in srgb, var(--color-status-success) 10%, var(--surface-panel))" value={c.found} label="Encontradas" hint={`${c.notFound + c.failed} sem dados do veículo`} onClick={() => { filterTo("FOUND"); setTabB("hist"); }} pressed={filter === "FOUND"} />
              <KpiStatCard icon={AlertTriangle} iconColor="var(--color-status-escalated)" iconBg="color-mix(in srgb, var(--color-status-escalated) 10%, var(--surface-panel))" value={c.restr === null ? "—" : c.restr} label="Restrições informadas" hint={c.lastFound ? `na consulta de ${dataDaBase(c.lastFound)}` : "a base não trouxe dados do veículo"} onClick={() => setTabB("restr")} pressed={tabB === "restr"} />
            </div>
          ) : null}
          {saldo}
          {items.length ? (
            <>
              <div style={{ marginBottom: 12 }}>
                <Tabs tabs={tabs} active={tabB} onChange={(id) => setTabB(id as "ultima" | "restr" | "hist")} />
              </div>
              {tabB === "ultima" ? <Ultima process={process} items={items} /> : null}
              {tabB === "restr" ? <Restricoes item={c.lastFound ?? last} /> : null}
              {tabB === "hist" ? <Historico items={items} filter={filter} onClearFilter={() => setFilter(null)} /> : null}
            </>
          ) : (
            <Ultima process={process} items={items} />
          )}
        </>
      );
    }

    const blocos = items.length ? (
      <div className="pat-kpi-row pat-kpi-row--4" style={{ marginTop: 14 }}>
        <KpiStatCard icon={Search} iconColor="var(--color-status-info)" iconBg="color-mix(in srgb, var(--color-status-info) 10%, var(--surface-panel))" value={c.total} label="consultas neste processo" onClick={() => setFilter(null)} pressed={filter === null} />
        <KpiStatCard icon={CheckCircle2} iconColor="var(--color-status-success)" iconBg="color-mix(in srgb, var(--color-status-success) 10%, var(--surface-panel))" value={c.found} label={c.found === 1 ? "encontrada" : "encontradas"} onClick={() => filterTo("FOUND")} pressed={filter === "FOUND"} />
        <KpiStatCard icon={Circle} iconColor="var(--color-status-draft)" iconBg="var(--surface-panel-muted)" value={c.notFound} label={c.notFound === 1 ? "não encontrada" : "não encontradas"} onClick={() => filterTo("NOT_FOUND")} pressed={filter === "NOT_FOUND"} />
        <KpiStatCard icon={AlertTriangle} iconColor="var(--color-status-danger)" iconBg="color-mix(in srgb, var(--color-status-danger) 8%, var(--surface-panel))" value={c.failed} label={c.failed === 1 ? "falhou" : "falharam"} hint="não contou no limite" onClick={() => filterTo("FAILED")} pressed={filter === "FAILED"} />
      </div>
    ) : null;
    const historico = <Historico items={items} filter={filter} onClearFilter={() => setFilter(null)} onFilter={appearance === "C" ? setFilter : undefined} />;

    if (appearance === "C") {
      const resumo = !last
        ? "Não consultado"
        : `Consultado em ${formatarDataHora(last.occurredAt)} · ${last.status === "FOUND" ? `${last.restrictions?.length ? `${last.restrictions.length} ${last.restrictions.length === 1 ? "restrição informada" : "restrições informadas"}` : "nenhuma restrição informada nessa data"} · ${fichaTexto(last).toLowerCase()}` : last.status === "NOT_FOUND" ? "placa não encontrada na base" : "a base não respondeu"}`;
      return (
        <>
          {saldo}
          {staleEl}
          {noticeEl}
          <button
            type="button"
            aria-expanded={openC}
            onClick={() => setOpenC((current) => !current)}
            style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10, border: "1px solid var(--border-subtle)", background: "var(--surface-panel)", textAlign: "left", cursor: "pointer", font: "inherit" }}
          >
            <Search size={15} aria-hidden="true" />
            <span style={{ fontWeight: 800 }}>Última consulta</span>
            <span style={{ flex: 1, minWidth: 0, color: "var(--text-muted)", fontSize: 12.5 }}>
              {resumo}
            </span>
            <ChevronDown size={16} aria-hidden="true" style={{ transform: openC ? "rotate(180deg)" : undefined }} />
          </button>
          {openC ? (
            <div style={{ marginTop: 12 }}>
              {historico}
              <div className="lookup-latest"><Ultima process={process} items={items} /></div>
            </div>
          ) : null}
        </>
      );
    }

    return (
      <>
        {staleEl}
        {noticeEl}
        {saldo}
        <Ultima process={process} items={items} />
        {blocos}
        {historico}
      </>
    );
  }

  return (
    <div className="vehicle-lookup" data-testid="vehicle-lookup-panel" data-aparencia-painel={appearance}>
      <Card title="Consulta externa do veículo" action={action}>
        {corpo()}
      </Card>
      {modalOpen ? (
        <ConfirmModal
          plate={process.vehiclePlate}
          remaining={quota?.remainingToday ?? null}
          lastAt={last?.occurredAt ?? null}
          onCancel={() => setModalOpen(false)}
          onConfirm={() => {
            setModalOpen(false);
            void api.consult();
          }}
        />
      ) : null}
    </div>
  );
}
