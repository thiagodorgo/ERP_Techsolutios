import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { saveReportFile } from "../process-reports/process-reports.service";
import { downloadNotificationEdictPdf, fetchNotificationEdictPreview } from "./notificationEdict.service";
import type { EdictDownloadState, EdictPreview, EdictStatus } from "./notificationEdict.types";

const CHANGED = "changed_after_conference";
const IDLE: EdictDownloadState = { busy: false, error: null };

/**
 * Prévia e PDF do edital de um mês. Tudo vale só para a organização, o pátio e o mês que pediram (`key`): resposta
 * atrasada não aparece na tela nem vira arquivo.
 */
export function useNotificationEdict(month: string) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly preview: EdictPreview; readonly at: string } | null>(null);
  const [failure, setFailure] = useState<{ readonly key: string; readonly forbidden: boolean } | null>(null);
  const [download, setDownload] = useState<{ readonly key: string; readonly state: EdictDownloadState } | null>(null);

  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken],
  );
  const key = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${month}`;
  const currentKey = useRef<string | null>(null);
  useEffect(() => { currentKey.current = key; return () => { currentKey.current = null; }; }, [key]);

  /** Devolve false só quando a releitura falhou. */
  const refresh = useCallback(async (): Promise<boolean> => {
    const current = ++sequence.current;
    try {
      const preview = await fetchNotificationEdictPreview(month, context);
      if (current !== sequence.current) return true;
      setLoaded({ key, preview, at: new Date().toISOString() });
      setFailure(null);
      return true;
    } catch (cause) {
      if (current !== sequence.current) return true;
      setFailure({ key, forbidden: cause instanceof ApiError && cause.status === 403 });
      return false;
    }
  }, [key, month, context]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  // A trava é a chave do pedido em curso: o clique duplo chega antes de o botão desligar.
  const inFlight = useRef<string | null>(null);
  const downloadPdf = useCallback(async (conferenceMark: string) => {
    if (inFlight.current === key) return;
    inFlight.current = key;
    setDownload({ key, state: { busy: true, error: null } });
    let error: string | null = null;
    try {
      const file = await downloadNotificationEdictPdf(month, conferenceMark, context);
      if (currentKey.current === key) saveReportFile(file);
    } catch (cause) {
      error = downloadError(cause);
      const reason = cause instanceof ApiError ? cause.reason : undefined;
      if (currentKey.current === key && reason === "incomplete_rows") void refresh();
      // Espera a lista nova antes de soltar o botão: o próximo pedido leva a marca do que está à vista.
      if (currentKey.current === key && reason === CHANGED && !(await refresh())) error = "A relação mudou depois da conferência e a lista não pôde ser atualizada. Volte e tente atualizar.";
    }
    if (inFlight.current === key) inFlight.current = null;
    if (currentKey.current === key) setDownload({ key, state: { busy: false, error } });
  }, [key, month, context, refresh]);

  const failed = failure?.key === key ? failure : null;
  // Falha depois de um mês vazio é erro: não há lista boa para manter, e "nenhum veículo" deixaria de ser certo.
  const kept = failed && (failed.forbidden || loaded?.preview.items.length === 0) ? null : loaded;
  const current = kept?.key === key ? kept : null;
  const status: EdictStatus = failed?.forbidden ? "forbidden" : current ? (current.preview.items.length === 0 ? "empty" : "ready") : failed ? "error" : "loading";
  return {
    key, status, preview: current?.preview ?? null, updatedAt: current?.at ?? null, stale: Boolean(current && failed), refresh,
    downloadPdf, download: download?.key === key ? download.state : IDLE,
  };
}

function downloadError(cause: unknown): string {
  if (cause instanceof ApiError && cause.reason === CHANGED) return "A relação mudou depois da conferência. A lista foi atualizada: confira de novo antes de baixar o PDF.";
  if (cause instanceof ApiError && cause.reason === "incomplete_rows") return "O PDF não foi gerado: há veículos com dados faltando. A lista foi atualizada; complete o cadastro e tente de novo.";
  if (cause instanceof ApiError && cause.status === 403) return "Seu perfil não pode baixar o edital.";
  return "Não foi possível baixar o PDF. Tente de novo.";
}
