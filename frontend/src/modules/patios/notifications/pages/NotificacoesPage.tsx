import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { StatusPill } from "../../../../components/patterns";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { DossieLink, NotificacoesView, type NotificacoesViewModel } from "../components/NotificacoesView";
import { NotificationActions } from "../components/NotificationActions";
import { dueLabel, formatInstantDate, queueAvailabilityMessage, queueSituationLabel, readTarget, STATUS_TONES, vehicleLabel } from "../notifications.adapter";
import type { NotificationsTarget, ToNotifyItem, TrailItem } from "../notifications.types";
import { useNotificationQueues } from "../useNotificationQueues";
import { useDebouncedValue } from "../useDebouncedValue";

// B-LEG-M01-08 — /patios/notificacoes. CONTÊINER no padrão do `WorkOrdersPage` (a tela-modelo): estado navegável na
// querystring (`?bloco=`, `?placa=`, `?pagina=`), uma chamada por mudança de filtro, auto-atualização em segundo plano,
// um detalhe aberto por vez, e a view PURA recebe tudo pelo modelo. Ler exige impound:read (rota e backend); registrar
// emissão/dispensa exige impound:notify — o botão só aparece para quem tem, e o backend recusa quem não tem.

const DEFAULT_PAGE_SIZE = 25;
const PLATE_SEARCH_DEBOUNCE_MS = 350;
const PREFERENCE_KEY = "patios:notificacoes:view";

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

export function NotificacoesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { can } = usePermissions();
  const canNotify = can("impound:notify");

  const target = readTarget(searchParams.get("bloco"));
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
      const saved = JSON.parse(window.localStorage.getItem(PREFERENCE_KEY) ?? "null") as { readonly bloco?: string; readonly placa?: string } | null;
      if (!saved) {
        preferenceHydrated.current = true;
        return;
      }
      const params = new URLSearchParams();
      if (readTarget(saved.bloco ?? null)) params.set("bloco", saved.bloco!);
      if (saved.placa?.trim()) params.set("placa", saved.placa.trim());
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
    window.localStorage.setItem(PREFERENCE_KEY, JSON.stringify({ bloco: target, placa: plate }));
  }, [plate, target]);

  const debouncedPlate = useDebouncedValue(plate, PLATE_SEARCH_DEBOUNCE_MS);
  const { queue, trail, status, stale, lastUpdatedAt, refresh, context } = useNotificationQueues(target, debouncedPlate, page, pageSize);
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });

  const write = (next: { bloco?: NotificationsTarget | null; placa?: string; pagina?: number }) => {
    const params = new URLSearchParams(searchParams);
    const put = (key: string, value: string | null) => (value ? params.set(key, value) : params.delete(key));
    if ("bloco" in next) put("bloco", next.bloco ?? null);
    if ("placa" in next) put("placa", next.placa?.trim() ? next.placa : null);
    put("pagina", next.pagina && next.pagina > 1 ? String(next.pagina) : null);
    setOpenKey(null);
    setSearchParams(params, { replace: true });
  };

  const afterAction = () => {
    setOpenKey(null);
    void refresh();
  };

  const renderQueueDetail = (item: ToNotifyItem) => (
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
      {item.notificationId && item.notificationStatus === "DUE" && canNotify ? (
        <NotificationActions context={context} processId={item.processId} notificationId={item.notificationId} kind={item.kind} preferredChannel={queue.preferredChannel} onDone={afterAction} />
      ) : !item.notificationId && !item.overdue && canNotify ? (
        <>
          <p className="pat-ab-detail-note">{queueAvailabilityMessage(item)}</p>
          <NotificationActions context={context} processId={item.processId} kind={item.kind} preferredChannel={queue.preferredChannel} onDone={afterAction} />
        </>
      ) : !item.notificationId && item.overdue ? (
        <p className="pat-ab-detail-note">{queueAvailabilityMessage(item)}</p>
      ) : null}
      <div className="pat-ab-detail-actions">
        <DossieLink processId={item.processId} />
      </div>
    </div>
  );

  const renderTrailDetail = (item: TrailItem) => (
    <div className="pat-ab-detail-content">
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
      {item.status === "DUE" && canNotify ? <NotificationActions context={context} processId={item.processId} notificationId={item.id} kind={item.kind} preferredChannel={queue.preferredChannel} onDone={afterAction} /> : null}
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
    target,
    plate,
    page,
    pageSize,
    openKey,
    onTarget: (next) => write({ bloco: next }),
    onPlate: (next) => write({ placa: next }),
    onPage: (next) => write({ pagina: next }),
    onPageSize: (size) => {
      setPageSize(size);
      write({ pagina: 1 });
    },
    onToggle: (key) => setOpenKey((current) => (current === key ? null : key)),
    onRetry: () => void refresh(),
    onOpenNextStep: (key) => setOpenKey(key),
    renderQueueDetail,
    renderTrailDetail,
  };

  return <NotificacoesView {...model} />;
}

export default NotificacoesPage;
