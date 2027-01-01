import type { Response } from "express";

export class PasswordWorkBusy extends Error {
  constructor() { super("Password processing capacity unavailable."); }
}

// One budget for every password derivation in this process (ERP and portals).
// Waiting work expires; running native work retains its slot until completion.
export class PasswordWorkPool {
  private active = 0;
  private readonly waiting: Array<{ start: () => void }> = [];

  constructor(private readonly concurrency = 2, private readonly queueSize = 4, private readonly waitMs = 1500) {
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
        const entry = { start: () => { clearTimeout(timer); resolve(); } };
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
      const next = this.waiting.shift();
      if (next) next.start(); // Transfer the occupied slot, without oversubscription.
      else this.active--;
    }
  }
}

export const passwordWork = new PasswordWorkPool();

export function sendPasswordWorkBusy(response: Response, error: unknown): boolean {
  if (!(error instanceof PasswordWorkBusy)) return false;
  response.setHeader("Retry-After", "2");
  response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", reason: "password_processing_busy", message: "Tente novamente em instantes." } });
  return true;
}
