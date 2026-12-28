import { writeFile } from "node:fs/promises";
import { sanitizeCutoverEvidence } from "./cutover-gates.js";

export type RehearsalReceiptWriter = (destination: string, json: string) => Promise<void>;

/** Writes only validated public evidence using the supplied storage adapter. */
export async function writeRehearsalReceipt(
  destination: string,
  evidence: unknown,
  writer: RehearsalReceiptWriter,
): Promise<void> {
  const publicEvidence = sanitizeCutoverEvidence(evidence);
  await writer(destination, `${JSON.stringify(publicEvidence, null, 2)}\n`);
}

/** Exclusively creates the public receipt; an existing destination is preserved. */
export async function writeRehearsalReceiptFile(destination: string, json: string): Promise<void> {
  await writeFile(destination, json, { encoding: "utf8", flag: "wx" });
}
