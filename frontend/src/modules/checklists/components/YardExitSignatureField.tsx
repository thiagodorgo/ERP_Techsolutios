import { useState } from "react";

import { Button } from "../../../components/ui";
import { ChecklistAttachmentUploader } from "./ChecklistAttachmentUploader";
import type { ChecklistApiContext, ChecklistAttachment } from "../types";

export function YardExitSignatureField({ context, runId, componentId, role, value, onChange, onAttachmentUploaded }: {
  readonly context: ChecklistApiContext;
  readonly runId: string;
  readonly componentId: string;
  readonly role: string;
  readonly value: unknown;
  readonly onChange: (value: unknown) => void;
  readonly onAttachmentUploaded: (attachment: ChecklistAttachment) => void;
}) {
  const [name, setName] = useState("");
  const [refused, setRefused] = useState(false);
  const recorded = value && typeof value === "object" && "status" in value ? value.status : undefined;
  const signerName = name.trim();

  return (
    <div className="page-stack">
      {recorded === "signed" || recorded === "refused" ? (
        <p role="status">{recorded === "signed" ? "Assinatura informada." : "Recusa de assinatura informada."}</p>
      ) : null}
      <label className="ui-field">
        <span>Nome de quem assina</span>
        <input className="ui-input" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      {role === "responsible" ? (
        <label>
          <input type="checkbox" checked={refused} onChange={(event) => setRefused(event.target.checked)} />
          {" "}A pessoa recusou-se a assinar
        </label>
      ) : null}
      {signerName && (refused ? (
        <Button type="button" variant="secondary" onClick={() => onChange({ status: "refused", role, name: signerName })}>
          Informar recusa de assinatura
        </Button>
      ) : (
        <ChecklistAttachmentUploader
          context={context}
          runId={runId}
          componentId={componentId}
          allowedMimeTypes={["image/png", "image/jpeg", "image/webp"]}
          metadata={{ signatureRole: role, signatureStatus: "signed", signerName }}
          onUploaded={(attachment) => {
            onAttachmentUploaded(attachment);
            onChange({ status: "signed", role, name: signerName, attachmentId: attachment.id });
          }}
        />
      ))}
    </div>
  );
}
