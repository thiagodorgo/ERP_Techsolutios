import { STATE_PANEL_LABELS } from "../../../../components/patterns/statePanelLabels";
import { Printer, QrCode as QrCodeIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { QrCode } from "../../../../components/QrCode";
import { StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Modal } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { ApiError } from "../../../../services/api/client";
import type { ProcessesApiContext } from "../processes.types";
import { formatQrVehicleLabel } from "./format-qr-vehicle-label";
import { issueQrLabel } from "./qr-label.adapter";

// B-PATIO-ETIQUETA-QR (F2) — "Imprimir QR Code" no detalhe da lista de Processos e na ficha do processo. A ação só existe
// com `impound:read` (o alcance de pátio é o servidor que aplica: 404). A etiqueta leva só o QR (endereço web autenticado
// desta leitura) e a placa, ou "S/PL nn". Nunca imprime sozinha: o botão só libera com o QR desenhado. Nada é gravado.

const PRINT_CLASS = "etiqueta-printing";

type Failure = "forbidden" | "not-found" | "unavailable";

const FAILURES: Readonly<Record<Failure, { readonly tone: "forbidden" | "empty" | "error"; readonly title: string; readonly detail: string }>> = {
  forbidden: { tone: "forbidden", title: STATE_PANEL_LABELS.forbidden, detail: "Seu usuário não tem permissão para imprimir esta etiqueta." },
  "not-found": { tone: "empty", title: "Processo não encontrado", detail: "Atualize a lista e confira o processo." },
  unavailable: { tone: "error", title: "Não foi possível preparar a etiqueta", detail: "Confira a conexão e tente de novo." },
};

export function qrLabelUrl(code: string): string {
  return `${globalThis.window?.location?.origin ?? ""}/patios/processos/qr/${encodeURIComponent(code)}`;
}

/** A folha: o QR e a identificação do veículo, nada mais. */
export function QrVehicleLabelSheet({ code, plate, onDrawn }: { readonly code: string; readonly plate: string | null | undefined; readonly onDrawn?: (node: unknown) => void }) {
  return (
    <div className="etiqueta-folha" ref={onDrawn} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
      <QrCode value={qrLabelUrl(code)} label="QR Code da etiqueta do veículo" size={240} />
      <strong style={{ fontSize: 34, letterSpacing: "0.04em" }}>{formatQrVehicleLabel(plate, code)}</strong>
    </div>
  );
}

function printSheet() {
  const body = globalThis.document.body;
  const done = () => {
    body.classList.remove(PRINT_CLASS);
    globalThis.window.removeEventListener("afterprint", done);
  };
  body.classList.add(PRINT_CLASS);
  globalThis.window.addEventListener("afterprint", done);
  try {
    globalThis.window.print();
  } catch {
    done();
  }
}

function QrLabelDialog({ processId, plate, context, onClose }: { readonly processId: string; readonly plate: string | null | undefined; readonly context: ProcessesApiContext; readonly onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    let current = true;
    setFailure(null);
    void issueQrLabel(context, processId).then(
      (issued) => {
        if (!current) return;
        if (typeof issued === "string" && issued.trim()) setCode(issued);
        else setFailure("unavailable");
      },
      (error: unknown) => {
        if (!current) return;
        const status = error instanceof ApiError ? error.status : undefined;
        setFailure(status === 404 ? "not-found" : status === 403 || status === 401 ? "forbidden" : "unavailable");
      },
    );
    return () => {
      current = false;
    };
  }, [attempt, context, processId]);

  const failed = failure ? FAILURES[failure] : null;
  return (
    <Modal title="Etiqueta do veículo" open onClose={onClose}>
      {failed ? (
        <StatePanel
          embedded
          tone={failed.tone}
          title={failed.title}
          detail={failed.detail}
          actions={failure === "unavailable" ? <StatePanelAction label="Tentar de novo" onClick={() => setAttempt((previous) => previous + 1)} /> : undefined}
        />
      ) : code ? (
        <QrVehicleLabelSheet code={code} plate={plate} onDrawn={(node) => node && setDrawn(true)} />
      ) : (
        <p role="status" aria-busy="true">
          Preparando a etiqueta…
        </p>
      )}
      <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
        <button type="button" className="pat-btn" onClick={onClose}>
          Fechar
        </button>
        {failed ? null : (
          <button type="button" className="pat-btn pat-btn--primary" data-acao="imprimir-etiqueta" disabled={!code || !drawn} onClick={printSheet}>
            <Printer size={14} aria-hidden="true" /> Imprimir
          </button>
        )}
      </div>
      {code && !failed && globalThis.document?.body
        ? createPortal(
            <div className="etiqueta-print">
              <QrVehicleLabelSheet code={code} plate={plate} />
            </div>,
            globalThis.document.body,
          )
        : null}
    </Modal>
  );
}

/** O botão e a janela. Trocar de organização ou de processo fecha a janela e descarta o que ainda não chegou. */
export function QrLabelPrintAction({ processId, plate, appearance = "detail" }: { readonly processId: string; readonly plate: string | null | undefined; readonly appearance?: "detail" | "header" }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [context, setContext] = useState<ProcessesApiContext>({});
  const key = `${activeContext?.tenantId ?? ""}:${processId}`;

  useEffect(() => {
    if (openFor !== null && openFor !== key) setOpenFor(null);
  }, [key, openFor]);

  if (!can("impound:read")) return null;

  const open = () => {
    setContext({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    });
    setOpenFor(key);
  };

  return (
    <>
      <button type="button" className={appearance === "header" ? "ui-button ui-button--secondary ui-button--md" : "pat-btn"} data-acao="imprimir-qr" onClick={open}>
        <QrCodeIcon size={14} aria-hidden="true" /> Imprimir QR Code
      </button>
      {openFor === key ? <QrLabelDialog key={key} processId={processId} plate={plate} context={context} onClose={() => setOpenFor(null)} /> : null}
    </>
  );
}
