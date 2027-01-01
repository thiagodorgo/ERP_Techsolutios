import { usePaletteSource } from "../../../../components/command-palette/sources";
import { fetchToNotify, fetchTrail } from "../notifications.service";
import { Bell, Gavel, User } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { DetailProp as Field, StatusPill } from "../../../../components/patterns";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { downloadCsv } from "../../../../lib/csv";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { DossieLink, NotificacoesView, NotificationAnomalyNotice, type NotificacoesViewModel } from "../components/NotificacoesView";
import { NotificationActions } from "../components/NotificationActions";
import { NotificationDispatchPanel } from "../components/NotificationDispatchPanel";
import { RegisterPerformedNotificationButton } from "../components/RegisterPerformedNotificationModal";
import { dueLabel, formatInstantDate, isQueueTarget, isWorkTarget, queueAvailabilityMessage, queueSituationLabel, readKind, readTarget, toNotifyQuery, trailQuery, STATUS_TONES, vehicleLabel } from "../notifications.adapter";
import type { NotificationKind, NotificationsTarget, ToNotifyItem, TrailItem } from "../notifications.types";
import { SealFormModal } from "../../letter-cadastros/components/SealFormModal";
import { useNotificationQueues } from "../useNotificationQueues";
import { queueRowKey, WORK_CSV_HEADER, workRowsFor, workRowToCsv } from "../workQueue";
import { useDebouncedValue } from "../useDebouncedValue";

// B-LEG-M01-08 — /patios/notificacoes. CONTÊINER no padrão do `WorkOrdersPage` (a tela-modelo): estado navegável na
// querystring (`?bloco=`, `?placa=`, `?pagina=`), uma chamada por mudança de filtro, auto-atualização em segundo plano,
// um detalhe aberto por vez, e a view PURA recebe tudo pelo modelo. Ler exige impound:read (rota e backend); registrar
// envio/dispensa exige impound:notify — o botão só aparece para quem tem, e o backend recusa quem não tem.
// B-NOTIF-OPCAO-C — a tela tem um desenho só, o C. O tipo da notificação (`?tipo=`) é o filtro que o servidor já aceitava.
// O detalhe da notificação emitida traz o painel de envios com AR.

const DEFAULT_PAGE_SIZE = 25;
const PLATE_SEARCH_DEBOUNCE_MS = 350;
const PREFERENCE_KEY = "patios:notificacoes:view";



function neutralize(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** "Data do AR" que vai para o leilão: a do último envio postal; emitida antes do registro, a data da emissão. */
function auctionArDate(item: TrailItem): string {
  if (item.delivery.lastSentAt) return `${formatInstantDate(item.delivery.lastSentAt)} (último envio)`;
  if (!item.delivery.detailed && item.channel === "POSTAL" && item.issuedAt) return `${formatInstantDate(item.issuedAt)} (data da emissão)`;
  return "não se aplica";
}

export function NotificacoesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { can } = usePermissions();
  const canNotify = can("impound:notify");
  const [sealsOpen, setSealsOpen] = useState(false);

  const target = readTarget(searchParams.get("bloco"));
  const kind = readKind(searchParams.get("tipo"));
  const plate = searchParams.get("placa") ?? "";
  const pageRaw = Number(searchParams.get("pagina") ?? "1");
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const preferenceHydrated = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined" || preferenceHydrated.current) return;
    if (searchParams.size > 0) {
      preferenceHydrated.current = true;
      return;
    }
    try {
      const saved = JSON.parse(window.localStorage.getItem(PREFERENCE_KEY) ?? "null") as { readonly bloco?: string; readonly placa?: string; readonly tipo?: string } | null;
      if (!saved) {
        preferenceHydrated.current = true;
        return;
      }
      const params = new URLSearchParams();
      if (readTarget(saved.bloco ?? null)) params.set("bloco", saved.bloco!);
      if (saved.placa?.trim()) params.set("placa", saved.placa.trim());
      if (readKind(saved.tipo ?? null)) params.set("tipo", saved.tipo!);
      if (params.size > 0) {
        setSearchParams(params, { replace: true });
        return;
      }
    } catch {
      // Preferência local inválida não bloqueia a tela.
    }
    preferenceHydrated.current = true;
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (typeof window === "undefined" || !preferenceHydrated.current) return;
    window.localStorage.setItem(PREFERENCE_KEY, JSON.stringify({ bloco: target, placa: plate, ...(kind ? { tipo: kind } : {}) }));
  }, [kind, plate, target]);

  const debouncedPlate = useDebouncedValue(plate, PLATE_SEARCH_DEBOUNCE_MS);
  const { queue, trail, work, dataTarget, dueOutside, status, stale, lastUpdatedAt, refresh, context } = useNotificationQueues(target, debouncedPlate, page, pageSize, kind);
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });

  const write = (next: { bloco?: NotificationsTarget | null; placa?: string; tipo?: NotificationKind | null; pagina?: number }) => {
    const params = new URLSearchParams(searchParams);
    const put = (key: string, value: string | null) => (value ? params.set(key, value) : params.delete(key));
    if ("bloco" in next) put("bloco", next.bloco ?? null);
    if ("placa" in next) put("placa", next.placa?.trim() ? next.placa : null);
    if ("tipo" in next) put("tipo", next.tipo ?? null);
    put("pagina", next.pagina && next.pagina > 1 ? String(next.pagina) : null);
    setOpenKey(null);
    setSearchParams(params, { replace: true });
  };

  const paletteOpen = useRef<(term: string, key: string) => void>(() => undefined);
  paletteOpen.current = (term, key) => { write({ placa: term, pagina: 1 }); setOpenKey(key); };
  const paletteSource = useCallback(async (term: string) => {
    const openQueue = (item: ToNotifyItem) => ({ id: queueRowKey(item), label: `${item.plate ?? "Sem placa"} · ${item.kindLabel}`, open: () => paletteOpen.current(term, queueRowKey(item)) });
    const openTrail = (item: TrailItem) => ({ id: item.id, label: `${item.vehicle.plate ?? "Sem placa"} · ${item.kindLabel}`, open: () => paletteOpen.current(term, item.id) });
    if (target === null) {
      const [due, awaiting, returned] = await Promise.all([
        fetchToNotify(context, toNotifyQuery(null, term, 1, pageSize, kind)),
        fetchTrail(context, trailQuery("aguardando-retorno", term, 1, pageSize, kind)),
        fetchTrail(context, trailQuery("cartas-devolvidas", term, 1, pageSize, kind)),
      ]);
      const letters = new Map([...awaiting.items, ...returned.items].map((item) => [item.id, item]));
      return [...due.items.map(openQueue), ...[...letters.values()].map(openTrail)].slice(0, 8);
    }
    if (isQueueTarget(target)) return (await fetchToNotify(context, toNotifyQuery(target, term, 1, pageSize, kind))).items.slice(0, 8).map(openQueue);
    return (await fetchTrail(context, trailQuery(target, term, 1, pageSize, kind))).items.slice(0, 8).map(openTrail);
  }, [context, target, pageSize, kind]);
  usePaletteSource(status === "ready" ? paletteSource : null);

  const afterAction = () => {
    setOpenKey(null);
    void refresh();
  };

  const exportList = () => {
    if (isWorkTarget(target)) {
      downloadCsv("notificacoes-fila-de-trabalho.csv", [...WORK_CSV_HEADER], workRowsFor(dataTarget === undefined ? target : dataTarget, queue.items, trail.items, work, new Date()).map((row) => workRowToCsv(row).map(neutralize)));
      return;
    }
    downloadCsv(
      "notificacoes-registradas.csv",
      ["Placa", "Veículo", "Notificação", "Emissão", "Canal", "Envios", "Último retorno", "Situação"],
      trail.items.map((item) =>
        [
          item.vehicle.plate ?? "sem placa",
          vehicleLabel(item.vehicle),
          item.kindLabel,
          formatInstantDate(item.issuedAt),
          item.channelLabel ?? "—",
          String(item.delivery.dispatchCount),
          item.delivery.openDispatches > 0 ? "Aguardando retorno" : (item.delivery.lastResultLabel ?? "—"),
          item.statusLabel,
        ].map(neutralize),
      ),
    );
  };

  const renderQueueDetail = (item: ToNotifyItem) => {
    const isUnmaterializedOwner = item.kind === "OWNER_INITIAL" && !item.notificationId;
    const showPerformedAction = canNotify && isUnmaterializedOwner;
    return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <Field label="Placa">{item.plate ?? "sem placa"}</Field>
          <Field label="Veículo">{vehicleLabel(item)}</Field>
          <Field label="Entrada">{formatInstantDate(item.enteredAt)}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <Field label="Notificação">{item.kindLabel}</Field>
          <Field label="Prazo">{`${formatInstantDate(item.dueAt)} · ${dueLabel(item)}`}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <Field label="Situação">{queueSituationLabel(item)}</Field>
        </div>
      </div>
      <NotificationAnomalyNotice item={item} />
      {item.notificationId && item.notificationStatus === "DUE" && canNotify ? (
        <NotificationActions context={context} processId={item.processId} notificationId={item.notificationId} kind={item.kind} preferredChannel={queue.preferredChannel} onDone={afterAction} />
      ) : showPerformedAction ? (
        <RegisterPerformedNotificationButton context={context} processId={item.processId} preferredChannel={queue.preferredChannel} onDone={afterAction} />
      ) : !item.notificationId ? (
        <p className="pat-ab-detail-note">{queueAvailabilityMessage(item)}</p>
      ) : null}
      <div className="pat-ab-detail-actions">
        <DossieLink processId={item.processId} />
      </div>
    </div>
    );
  };

  const trailProperties = (item: TrailItem) => (
    <div className="nt-props">
      <div className="nt-props__g">
        <div className="nt-props__t">
          <Bell size={14} aria-hidden="true" /> Notificação
        </div>
        <Field label="Prazo">{formatInstantDate(item.dueAt)}</Field>
        <Field label="Emitida">{`${formatInstantDate(item.issuedAt)}${item.channelLabel ? ` · ${item.channelLabel}` : ""}`}</Field>
        <Field label="Registrada">{formatInstantDate(item.createdAt)}</Field>
        {item.issueNote ? <Field label="Observação">{item.issueNote}</Field> : null}
      </div>
      <div className="nt-props__g">
        <div className="nt-props__t">
          <User size={14} aria-hidden="true" /> Destinatário
        </div>
        <Field label="Pessoa">{item.recipientRef ?? "—"}</Field>
      </div>
      <div className="nt-props__g">
        <div className="nt-props__t">
          <Gavel size={14} aria-hidden="true" /> Para o leilão
        </div>
        <Field label="Data do AR">{auctionArDate(item)}</Field>
        <span className="nt-props__nota">Nome e endereço completos só na carta.</span>
      </div>
    </div>
  );

  const renderTrailDetail = (item: TrailItem) => (
    <div className="pat-ab-detail-content">
      {item.status === "ISSUED" ? (
        <NotificationDispatchPanel
          context={context}
          processId={item.processId}
          notificationId={item.id}
          canNotify={canNotify}
          delivery={item.delivery}
          layout="tabela"
          properties={trailProperties(item)}
          onChanged={() => void refresh()}
        />
      ) : (
        <>
          <div className="pat-ab-detail-grid">
            <div className="pat-ab-detail-col">
              <Field label="Placa">{item.vehicle.plate ?? "sem placa"}</Field>
              <Field label="Veículo">{vehicleLabel(item.vehicle)}</Field>
              <Field label="Notificação">{item.kindLabel}</Field>
            </div>
            <div className="pat-ab-detail-col">
              <Field label="Prazo">{formatInstantDate(item.dueAt)}</Field>
              <Field label="Situação">
                <StatusPill sm label={item.statusLabel} bg={STATUS_TONES[item.status].bg} fg={STATUS_TONES[item.status].fg} />
              </Field>
              <Field label="Emitida em">{formatInstantDate(item.issuedAt)}</Field>
            </div>
            <div className="pat-ab-detail-col">
              <Field label="Canal">{item.channelLabel ?? "—"}</Field>
              <Field label="Destinatário">{item.recipientRef ?? "—"}</Field>
              <Field label="Fundamento">{item.reason ?? "—"}</Field>
            </div>
          </div>
          <NotificationAnomalyNotice item={item} />
          {item.status === "DUE" && canNotify ? (
            <NotificationActions context={context} processId={item.processId} notificationId={item.id} kind={item.kind} preferredChannel={queue.preferredChannel} onDone={afterAction} />
          ) : null}
        </>
      )}
      <div className="pat-ab-detail-actions">
        <DossieLink processId={item.processId} />
      </div>
    </div>
  );

  const model: NotificacoesViewModel = {
    status,
    stale,
    lastUpdatedAt,
    queue,
    trail,
    work,
    dataTarget,
    dueOutside,
    target,
    kind,
    plate,
    page,
    pageSize,
    openKey,
    onTarget: (next) => write({ bloco: next }),
    onKind: (next) => write({ tipo: next }),
    onClearFilters: () => write({ bloco: isWorkTarget(target) ? null : "registradas", placa: "", tipo: null }),
    onPlate: (next) => write({ placa: next }),
    onPage: (next) => write({ pagina: next }),
    onPageSize: (size) => {
      setPageSize(size);
      write({ pagina: 1 });
    },
    onToggle: (key) => setOpenKey((current) => (current === key ? null : key)),
    onRetry: () => void refresh(),
    onExport: exportList,
    onSeals: can("impound:read") ? () => setSealsOpen(true) : undefined,
    renderQueueDetail,
    renderTrailDetail,
  };

  return (
    <>
      <NotificacoesView {...model} />
      {sealsOpen && can("impound:read") ? (
        <SealFormModal key={context.tenantId} context={context} onClose={() => setSealsOpen(false)} />
      ) : null}
    </>
  );
}

export default NotificacoesPage;
