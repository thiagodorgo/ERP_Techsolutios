import { useLayoutEffect, useRef, useState } from "react";
import { AuctionActionError } from "./auction.service";
import { importResultFile, previewResultFile, RESULT_FILE_MAX_BYTES, ResultFileError, type ResultFilePreview, type ResultImportReceipt } from "./auction-result-import";
import type { AuctionApiContext } from "./auction.types";

type State =
  | { readonly phase: "idle" | "reading"; readonly message?: string }
  | { readonly phase: "preview" | "sending"; readonly file: ResultFilePreview; readonly message?: string }
  | { readonly phase: "receipt"; readonly receipt: ResultImportReceipt; readonly message?: string }
  | { readonly phase: "forbidden" };

export function useEventResultImport(context: AuctionApiContext, eventId: string, onChanged: () => void) {
  const [state, setState] = useState<State>({ phase: "idle" });
  const generation = useRef(0);
  const sending = useRef(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => { generation.current++; request.current?.abort(); }, []);

  async function choose(file: File | undefined) {
    if (sending.current) return;
    const current = ++generation.current;
    if (!file) { setState({ phase: "idle" }); return; }
    setState({ phase: "reading" });
    try {
      if (file.size > RESULT_FILE_MAX_BYTES) throw new ResultFileError("O arquivo deve ter até 1 MB. Divida-o em arquivos menores.");
      const preview = previewResultFile(file.name, await file.text());
      if (current === generation.current) setState({ phase: "preview", file: preview });
    } catch (error) {
      if (current === generation.current) setState({ phase: "idle", message: error instanceof ResultFileError ? error.message : "Não foi possível ler o arquivo. Escolha-o novamente." });
    }
  }

  async function send() {
    if (state.phase !== "preview" || sending.current) return;
    sending.current = true;
    const current = generation.current;
    const controller = new AbortController();
    request.current = controller;
    setState({ phase: "sending", file: state.file });
    try {
      const receipt = await importResultFile(context, eventId, state.file, controller.signal);
      if (current !== generation.current) return;
      setState({ phase: "receipt", receipt });
      try { await onChanged(); } catch {
        if (current === generation.current) setState({ phase: "receipt", receipt, message: "Os resultados foram recebidos. Recarregue a lista de veículos para conferir a situação atual." });
      }
    } catch (error) {
      if (current !== generation.current) return;
      if (error instanceof AuctionActionError && error.status === 403) setState({ phase: "forbidden" });
      else setState({ phase: "preview", file: state.file, message: error instanceof AuctionActionError ? error.message : "A importação não pôde ser confirmada. Confira os veículos antes de reenviar o mesmo arquivo." });
    } finally {
      sending.current = false;
      if (request.current === controller) request.current = null;
    }
  }

  return { state, choose, send };
}
