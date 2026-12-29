import { measureRehearsal, type RehearsalMeasurement, type RehearsalMeasurementInput } from "./rehearsal-measurement.js";
import { writeRehearsalReceipt, type RehearsalReceiptWriter } from "./rehearsal-receipt.js";

export type RehearsalServiceInput = RehearsalMeasurementInput & {
  readonly destination: string;
  readonly writer: RehearsalReceiptWriter;
};

export async function runRehearsal(input: RehearsalServiceInput): Promise<RehearsalMeasurement> {
  const measurement = await measureRehearsal(input);
  await writeRehearsalReceipt(input.destination, measurement.evidence, input.writer);
  return measurement;
}
