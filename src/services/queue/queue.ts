export class WorkQueue {
  private readonly jobs = new Map<number, AbortController>();
  private readonly waiting: (() => void)[] = [];
  private active = 0;
  private closed = false;
  constructor(readonly limit: number, readonly capacity = 40) {}
  get size() { return this.jobs.size; }
  has(id: number) { return this.jobs.has(id); }

  run<T>(id: number, work: (signal: AbortSignal) => Promise<T>, timeout = 120000): Promise<T> {
    if (this.closed || this.jobs.size >= this.capacity || this.jobs.has(id)) return Promise.reject(new Error('queue_busy'));
    const control = new AbortController();
    this.jobs.set(id, control);
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active++;
        const signal = AbortSignal.any([control.signal, AbortSignal.timeout(timeout)]);
        void Promise.resolve().then(() => {
          signal.throwIfAborted();
          return work(signal);
        }).then(resolve, reject).finally(() => {
          this.jobs.delete(id);
          this.active--;
          this.waiting.shift()?.();
        });
      };
      if (this.active < this.limit) start();
      else this.waiting.push(start);
    });
  }
  cancel(id: number) { this.jobs.get(id)?.abort(); }
  stop() {
    this.closed = true;
    for (const controller of this.jobs.values()) controller.abort();
  }
  async drain() {
    while (this.jobs.size) await new Promise(resolve => setTimeout(resolve, 25));
  }
}
