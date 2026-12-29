import type { Response } from "express";

import type { MonthlyExportResult } from "./monthly-authority.service.js";

export function monthlyResponseHeaders(response: Response): void {
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
}

export function sendMonthlyExport(response: Response, result: MonthlyExportResult): void {
  monthlyResponseHeaders(response);
  if (!result.file) {
    response.status(result.status).json({ data: { status: "queued", export_job_id: result.jobId } });
    return;
  }
  response.status(result.status)
    .setHeader("Content-Disposition", 'attachment; filename="' + result.file.fileName + '"')
    .setHeader("Content-Type", result.file.contentType)
    .send(result.file.body);
}
