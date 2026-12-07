import type { InvestmentsService } from './investments.service';

export class InvestmentWorker {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  constructor(private readonly investments: InvestmentsService) {}
  private tick() {
    if (this.running) return;
    this.running = this.investments
      .processDue()
      .catch((error: unknown) => {
        console.error(
          'Investment scheduler:',
          error instanceof Error ? error.message : 'processing failed',
        );
      })
      .finally(() => {
        this.running = null;
      });
  }
  onModuleInit() {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), 60000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }
}
