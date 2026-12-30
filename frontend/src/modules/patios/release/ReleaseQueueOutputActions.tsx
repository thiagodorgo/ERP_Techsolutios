import { FileSpreadsheet, Printer } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { Alert, Button } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { saveReportFile } from "../../process-reports/process-reports.service";
import { downloadReleaseQueue, type ReleaseQueueOutputFilters, type ReleaseQueueOutputFormat } from "./release-queue-output.service";

type Props = {
  readonly filters: ReleaseQueueOutputFilters;
  readonly context: Parameters<typeof downloadReleaseQueue>[2];
  readonly busyReading: boolean;
};

export function ReleaseQueueOutputActions({ filters, context, busyReading }: Props) {
  const request = useRef<AbortController | null>(null);
  const [format, setFormat] = useState<ReleaseQueueOutputFormat | null>(null);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => () => request.current?.abort(), []);

  const output = async (kind: ReleaseQueueOutputFormat) => {
    if (request.current || busyReading) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(75_000)]);
    request.current = controller;
    setFormat(kind);
    setError(null);

    try {
      const file = await downloadReleaseQueue(filters, kind, context, signal);
      signal.throwIfAborted();
      if (kind === "xlsx") {
        saveReportFile(file);
      } else {
        if (file.blob.type.split(";")[0] !== "text/html") throw new Error("Formato de impressão inválido.");
        await printQueue(await file.blob.text(), signal);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      const denied = cause instanceof ApiError && [401, 403].includes(cause.status);
      setError(denied ? "Sua sessão expirou ou seu perfil não pode gerar esta saída."
        : kind === "print" ? "Não foi possível preparar a impressão. Tente de novo."
        : "Não foi possível preparar a planilha. Tente de novo.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setFormat(null);
    }
  };

  return (
    <>
      <Button size="sm" variant="secondary" type="button" disabled={busyReading || format !== null} onClick={() => void output("xlsx")}>
        <FileSpreadsheet size={15} aria-hidden="true" />
        {format === "xlsx" ? "Preparando a planilha…" : "Baixar planilha"}
      </Button>
      <Button size="sm" variant="secondary" type="button" disabled={busyReading || format !== null} onClick={() => void output("print")}>
        <Printer size={15} aria-hidden="true" />
        {format === "print" ? "Preparando a impressão…" : "Imprimir fila"}
      </Button>
      {error ? <div role="alert"><Alert tone="danger" title="Não foi possível gerar o documento">{error}</Alert></div> : null}
    </>
  );
}

function printQueue(html: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.title = "Impressão da fila de liberações";
    frame.style.cssText = "position:fixed;width:0;height:0;border:0";
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");
    const dispose = () => {
      signal.removeEventListener("abort", abort);
      frame.remove();
    };
    const abort = () => { dispose(); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    frame.addEventListener("load", () => {
      try {
        const printer = frame.contentWindow;
        if (!printer) throw new Error("Impressora indisponível");
        printer.addEventListener("afterprint", () => { dispose(); resolve(); }, { once: true });
        printer.focus();
        printer.print();
      } catch (cause) {
        dispose();
        reject(cause);
      }
    }, { once: true });
    frame.srcdoc = html;
    document.body.append(frame);
  });
}
