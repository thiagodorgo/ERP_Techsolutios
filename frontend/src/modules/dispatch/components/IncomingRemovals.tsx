import { CheckCircle2, Inbox, BellRing, ListChecks } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list";
import { KpiStatCard, StaleDataBanner, StatePanel } from "../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { formatDateTime } from "../../patios/processes/processes.adapter";
import { RequestDetail } from "../../patios/requests/components/RequestDetail";
import type { TriageEdits } from "../../patios/requests/components/RequestDetail";
import { PENDING_LABELS } from "../../patios/requests/requests.adapter";
import type { RemovalItem } from "../../patios/requests/requests.types";
import { createAlarmSound } from "../alarm-sound";
import { useIncomingRemovals } from "../useIncomingRemovals";
import { AlarmSoundToggle } from "./AlarmSoundToggle";

// Chamados das autoridades dentro do Console: blocos que filtram e linha que abre o detalhe (D-PADRAO-BLOCOS-CLICAVEIS).
// A triagem e o aceite são os MESMOS de "Pedidos das autoridades" (RequestDetail). O servidor decide a permissão.

type Focus = "informacao" | "incompletos" | "prontos";

const VISIBLE = 6;

const BLOCKS: ReadonlyArray<{ readonly key: Focus | null; readonly label: string; readonly hint: string; readonly icon: LucideIcon; readonly color: string; readonly match: (item: RemovalItem) => boolean }> = [
  { key: null, label: "Chamados em aberto", hint: "aguardando aceite", icon: Inbox, color: "var(--color-status-info)", match: () => true },
  { key: "informacao", label: "Com informação nova", hint: "o órgão mandou algo depois", icon: BellRing, color: "var(--color-status-pending)", match: (item) => item.hasNewInfo },
  { key: "incompletos", label: "Incompletos", hint: "falta dado do chamado", icon: ListChecks, color: "var(--color-status-danger)", match: (item) => item.pendingFields.length > 0 },
  { key: "prontos", label: "Prontos para aceitar", hint: "nada falta", icon: CheckCircle2, color: "var(--color-status-success)", match: (item) => item.pendingFields.length === 0 },
];

const ellipsis = { display: "block", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" } as const;
const cell = (value: string | null, fallback = "—") => <span style={ellipsis} title={value ?? undefined}>{value || fallback}</span>;
const joined = (parts: ReadonlyArray<string | null>) => parts.filter(Boolean).join(" · ") || null;

const COLUMNS: readonly DenseColumn<RemovalItem>[] = [
  { key: "date", header: "Recebido", width: "15%", tabular: true, render: (item) => cell(formatDateTime(item.requestedAt)) },
  {
    key: "plate",
    header: "Placa",
    width: "13%",
    render: (item) => (
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <strong className="pat-mono">{item.plate || "Sem placa"}</strong>
        {item.hasNewInfo ? (
          <span title="Informação nova" aria-label="Informação nova" role="img" style={{ display: "inline-flex", color: "var(--color-status-pending)" }}>
            <BellRing size={13} aria-hidden="true" />
          </span>
        ) : null}
      </span>
    ),
  },
  { key: "vehicle", header: "Veículo", width: "15%", render: (item) => cell(joined([item.vehicleModel, item.vehicleColor])) },
  { key: "authority", header: "Órgão", width: "20%", render: (item) => cell(joined([item.authorityName, item.authorityUnitName])) },
  { key: "yard", header: "Pátio", width: "14%", render: (item) => cell(item.yardName, "Sem pátio") },
  { key: "place", header: "Local", width: "14%", render: (item) => cell(joined([item.address, item.city])) },
  {
    key: "missing",
    header: "Falta",
    width: "9%",
    render: (item) => {
      const list = item.pendingFields.map((field) => PENDING_LABELS[field]).join(", ");
      return (
        <span style={ellipsis} title={list ? `Falta: ${list}` : undefined}>
          {item.pendingFields.length === 0 ? "—" : `${item.pendingFields.length} ${item.pendingFields.length === 1 ? "item" : "itens"}`}
        </span>
      );
    },
  },
];

export function IncomingRemovals() {
  const { can } = usePermissions();
  const [sound] = useState(createAlarmSound);
  useEffect(() => () => sound.close(), [sound]);
  const soundOn = useRef(false);
  const setSoundOn = useCallback((active: boolean) => {
    soundOn.current = active;
  }, []);
  const { items, total, loading, error, denied, stale, lastUpdatedAt, context, refresh } = useIncomingRemovals((count) => {
    if (soundOn.current) sound.play(count);
  });
  const [focus, setFocus] = useState<Focus | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [edits, setEdits] = useState<Readonly<Record<string, TriageEdits>>>({});
  const [notice, setNotice] = useState<{ readonly tone: "info" | "warning"; readonly text: string } | null>(null);

  const current = BLOCKS.find((block) => block.key === focus) ?? BLOCKS[0]!;
  const filtered = items.filter(current.match);
  // O chamado aberto não some do quadro porque chegaram outros na frente dele.
  const rows = filtered.filter((item, index) => index < VISIBLE || item.id === expanded);
  // Só o total do servidor vale quando a fila não veio inteira: os demais números não são conhecidos.
  const whole = items.length >= total;
  const known = !loading && !error && !denied;

  return (
    <section aria-label="Chamados das autoridades" data-block="removals" data-state={loading ? "loading" : denied ? "forbidden" : error ? "error" : stale ? "stale" : items.length === 0 ? "empty" : "ok"} style={{ marginBottom: 14 }}>
      {notice ? (
        <div role={notice.tone === "info" ? "status" : "alert"}>
          <Alert tone={notice.tone} title={notice.tone === "info" ? "Feito" : "O chamado não foi aceito"}>{notice.text}</Alert>
        </div>
      ) : null}
      {denied ? null : (
        <div className="pat-kpi-row pat-kpi-row--4 pat-kpi-row--patios" aria-live="polite">
          {BLOCKS.map((block) => {
            const value = !known ? null : block.key === null ? total : whole ? items.filter(block.match).length : null;
            return (
              <KpiStatCard
                key={block.label}
                icon={block.icon}
                iconColor={block.color}
                iconBg={`color-mix(in srgb, ${block.color} 12%, var(--surface-panel))`}
                value={value ?? "—"}
                label={block.label}
                hint={value === null ? "sem número agora" : block.hint}
                pressed={focus === block.key}
                onClick={() => setFocus(focus === block.key ? null : block.key)}
              />
            );
          })}
        </div>
      )}
      <Card
        title="Chamados das autoridades"
        action={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 12, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {denied || !context.ready ? null : <AlarmSoundToggle context={context} sound={sound} onActive={setSoundOn} />}
            <Link className="pat-link" to="/patios/pedidos">Ver todos os pedidos</Link>
          </span>
        }
      >
        {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}
        {focus ? (
          <p style={{ margin: "0 0 8px", display: "flex", gap: 8, alignItems: "center", fontSize: "var(--text-sm)" }}>
            Filtro: {current.label}
            <button type="button" className="pat-link" onClick={() => setFocus(null)}>Limpar o filtro</button>
          </p>
        ) : null}
        {loading ? <Skeleton lines={3} /> : null}
        {denied ? (
          <StatePanel tone="forbidden" embedded title="Sem permissão para ver os chamados" detail="O seu perfil não tem permissão para ver os chamados das autoridades. Peça acesso ao administrador da organização." />
        ) : null}
        {error ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os chamados"
            detail="Tente novamente em instantes."
            actions={<Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>Tentar novamente</Button>}
          />
        ) : null}
        {known && filtered.length === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={focus ? "Nenhum chamado com este filtro" : "Nenhum chamado em aberto"}
            detail={focus ? "Limpe o filtro para ver todos os chamados em aberto." : "Quando um órgão pedir uma remoção, o chamado aparece aqui."}
          />
        ) : null}
        {known && filtered.length > 0 ? (
          <div style={{ overflowX: "auto" }}>
            <div style={{ minWidth: 640 }}>
              <DenseTable
                rows={rows}
                keyForRow={(item) => item.id}
                columns={COLUMNS}
                sort={null}
                onSort={() => undefined}
                onRowClick={(item) => {
                  setNotice(null);
                  setExpanded((open) => (open === item.id ? null : item.id));
                }}
                expandedKey={expanded}
                renderDetail={(item) => (
                  <RequestDetail
                    key={item.id}
                    item={item}
                    context={context}
                    canReceive={can("authority_removals:receive")}
                    canOpenWorkOrder={can("work_orders:read")}
                    edits={edits[item.id] ?? {}}
                    onEdits={(update) => setEdits((all) => ({ ...all, [item.id]: update(all[item.id] ?? {}) }))}
                    onConflict={(text) => setNotice({ tone: "warning", text })}
                    onChanged={(message) => {
                      if (message) setNotice({ tone: "info", text: message });
                      void refresh();
                    }}
                  />
                )}
              />
            </div>
          </div>
        ) : null}
        {known && filtered.length > rows.length ? (
          <p style={{ margin: "8px 0 0", fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>
            Mostrando {rows.length} de {filtered.length}. Os demais estão em Pedidos das autoridades.
          </p>
        ) : null}
      </Card>
    </section>
  );
}
