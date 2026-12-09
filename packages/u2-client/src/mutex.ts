/**
 * 轻量 FIFO 异步互斥锁：确保单台设备在同一时刻只有一条控制/读屏通道在飞。
 * 使用 Promise 链实现，无轮询开销，支持嵌套重入区分或独占队列。
 */
export class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.tail;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
