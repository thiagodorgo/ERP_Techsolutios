import { useEffect, useRef, useState } from "react";

import { Input } from "../../../../components/ui";
import { uploadAttachment } from "../../../attachments/attachments.service";
import type { AttachmentsApiContext } from "../../../attachments/attachments.types";

type Props = {
  readonly context: AttachmentsApiContext;
  readonly entityType: "impound_presentation" | "process_notification";
  readonly entityId: string;
  readonly disabled: boolean;
  readonly onProof: (id: string | undefined) => void;
};

export function PresentationProofField({ context, entityType, entityId, disabled, onProof }: Props) {
  const generation = useRef(0);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => () => { generation.current += 1; }, []);

  const select = async (file: File | undefined) => {
    const request = ++generation.current;
    onProof(undefined);
    setMessage("");
    if (!file) return;
    setLoading(true);
    try {
      const saved = await uploadAttachment(context, entityType, entityId, file);
      if (generation.current !== request) return;
      if (saved?.status === "stored" && saved.entityType === entityType && saved.entityId === entityId) {
        onProof(saved.id);
        setMessage("Comprovante armazenado.");
      } else {
        setMessage("O comprovante ainda não está armazenado.");
      }
    } catch {
      if (generation.current === request) setMessage("Não foi possível enviar o comprovante.");
    } finally {
      if (generation.current === request) setLoading(false);
    }
  };

  return (
    <div>
      <Input label="Comprovante" type="file" required disabled={disabled || loading}
        onChange={event => void select(event.target.files?.[0])} />
      <span role="status">{loading ? "Enviando comprovante…" : message}</span>
    </div>
  );
}
