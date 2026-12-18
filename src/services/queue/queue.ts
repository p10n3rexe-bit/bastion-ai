type Job = { id: number; lane: number; control: AbortController; start: () => void; reject: (reason: unknown) => void };

export class WorkQueue {
  private readonly jobs = new Map<number, Job>();
  private readonly waiting: Job[] = [];
  private readonly activeLanes = new Set<number>();
  private closed = false;
  private resumeAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private concurrency: number, readonly capacity = 40) {}

  get size() { return this.jobs.size; }
  get limit() { return this.concurrency; }
  get running() { return this.activeLanes.size; }
  get pending() { return this.waiting.length; }
  get stopped() { return this.closed; }
  has(id: number) { return this.jobs.has(id); }
  position(id: number) {
    return this.has(id) ? this.waiting.findIndex(job => job.id === id) + 1 : undefined;
  }
  setLimit(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('invalid_queue_limit');
    this.concurrency = limit;
    this.pump();
  }
  pauseUntil(time: number) {
    this.resumeAt = Math.max(this.resumeAt, time);
    this.pump();
  }

  private pump() {
    clearTimeout(this.timer);
    if (this.closed || !this.pending || this.running >= this.limit) return;
    if (this.resumeAt > Date.now()) {
      this.timer = setTimeout(() => this.pump(), Math.min(2147483647, this.resumeAt - Date.now()));
      return;
    }
    while (this.waiting.length && this.running < this.limit) {
      const index = this.waiting.findIndex(job => !this.activeLanes.has(job.lane));
      if (index < 0) break;
      this.waiting.splice(index,1)[0].start();
    }
  }

  run<T>(id: number, work: (signal: AbortSignal) => Promise<T>, timeout = 120000, lane = id): Promise<T> {
    if (this.closed || this.jobs.size >= this.capacity || this.jobs.has(id)) return Promise.reject(new Error('queue_busy'));
    const control = new AbortController();
    return new Promise<T>((resolve, reject) => {
      const job = {
        id, lane, control, reject,
        start: () => {
          this.activeLanes.add(lane);
          const signal = AbortSignal.any([control.signal, AbortSignal.timeout(timeout)]);
          void Promise.resolve().then(() => {
            signal.throwIfAborted();
            return work(signal);
          }).then(resolve, reject).finally(() => {
            this.jobs.delete(id);
            this.activeLanes.delete(lane);
            this.pump();
          });
        },
      };
      this.jobs.set(id, job);
      this.waiting.push(job);
      this.pump();
    });
  }

  cancel(id: number) {
    const job = this.jobs.get(id);
    if (!job) return false;
    const index = this.waiting.indexOf(job);
    job.control.abort();
    if (index >= 0) {
      this.waiting.splice(index, 1);
      this.jobs.delete(id);
      job.reject(job.control.signal.reason);
      this.pump();
    }
    return true;
  }

  stop() {
    this.closed = true;
    clearTimeout(this.timer);
    for (const id of this.jobs.keys()) this.cancel(id);
  }

  async drain() {
    while (this.jobs.size) await new Promise(resolve => setTimeout(resolve, 25));
  }
}
