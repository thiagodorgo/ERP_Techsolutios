import type { Response } from "express";

export class PasswordWorkBusy extends Error {
  constructor() { super("Password processing capacity unavailable."); }
}

// Waiting work expires; running native work retains its slot until completion.
export class PasswordWorkPool {
  private active = 0;
  private readonly waiting: Array<{ start: () => boolean }> = [];

  constructor(private readonly concurrency: number, private readonly queueSize: number, private readonly waitMs = 1500) {
    if (!Number.isInteger(concurrency) || concurrency < 1 || !Number.isInteger(queueSize) || queueSize < 0 || !Number.isFinite(waitMs) || waitMs <= 0) {
      throw new RangeError("Invalid password work capacity.");
    }
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active < this.concurrency) {
      this.active++;
    } else {
      if (this.waiting.length >= this.queueSize) throw new PasswordWorkBusy();
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + this.waitMs;
        const entry = { start: () => {
          clearTimeout(timer);
          // A busy event loop may run the completion callback before an expired timer.
          if (Date.now() >= deadline) {
            reject(new PasswordWorkBusy());
            return false;
          }
          resolve();
          return true;
        } };
        const timer = setTimeout(() => {
          const index = this.waiting.indexOf(entry);
          if (index >= 0) this.waiting.splice(index, 1);
          reject(new PasswordWorkBusy());
        }, this.waitMs);
        this.waiting.push(entry);
      });
    }
    try {
      return await work();
    } finally {
      let transferred = false;
      while (this.waiting.length > 0 && !transferred) {
        transferred = this.waiting.shift()!.start();
      }
      if (!transferred) this.active--;
    }
  }
}

// Two budgets, so that nobody outside can hold the ERP login by spending the portal's capacity.
// ERP format: ~16 MiB per derivation. Long queue, so that a whole shift signing in together is not refused; the wait
// stays under the 5 s of the login database transaction.
export const passwordWork = new PasswordWorkPool(2, 60, 3000);
// Authority format: ~128 MiB per derivation, so at most ~256 MiB in flight in the whole process. The wait is longer
// than one derivation on the small production CPU; the app gives up at 15 s.
export const authorityPasswordWork = new PasswordWorkPool(2, 6, 6000);

export function sendPasswordWorkBusy(response: Response, error: unknown): boolean {
  if (!(error instanceof PasswordWorkBusy)) return false;
  response.setHeader("Retry-After", "2");
  response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", reason: "password_processing_busy", message: "Tente novamente em instantes." } });
  return true;
}
