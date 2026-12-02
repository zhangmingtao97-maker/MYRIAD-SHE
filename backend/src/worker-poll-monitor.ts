import { Logger } from '@nestjs/common';

type QueueCounts = { pending: number; failed: number };

/** Records aggregate worker health without logging work items or upstream payloads. */
export class WorkerPollMonitor {
  private running: Promise<void> | null = null;
  private lastSuccessAt: string | null = null;
  private consecutiveFailures = 0;
  private nextSampleAt = 0;

  constructor(private readonly logger: Logger) {}

  poll(process: () => Promise<{ processed: number }>, readCounts: () => Promise<QueueCounts>) {
    if (this.running) return;
    this.running = this.run(process, readCounts).finally(() => { this.running = null; });
  }

  wait() { return this.running ?? Promise.resolve(); }

  private async run(process: () => Promise<{ processed: number }>, readCounts: () => Promise<QueueCounts>) {
    let processed: number;
    try {
      ({ processed } = await process());
    } catch {
      this.consecutiveFailures += 1;
      this.logger.warn(JSON.stringify({ event: 'worker_poll_failed', consecutiveFailures: this.consecutiveFailures, lastSuccessAt: this.lastSuccessAt }));
      return;
    }
    this.lastSuccessAt = new Date().toISOString();
    if (this.consecutiveFailures) {
      this.logger.log(JSON.stringify({ event: 'worker_poll_recovered', lastSuccessAt: this.lastSuccessAt }));
      this.consecutiveFailures = 0;
    }
    if (Date.now() < this.nextSampleAt) return;
    this.nextSampleAt = Date.now() + 5 * 60_000;
    try {
      const counts = await readCounts();
      this.logger.log(JSON.stringify({ event: 'worker_queue_snapshot', ...counts, processed, lastSuccessAt: this.lastSuccessAt }));
    } catch {
      this.logger.warn(JSON.stringify({ event: 'worker_queue_snapshot_failed', lastSuccessAt: this.lastSuccessAt }));
    }
  }
}
