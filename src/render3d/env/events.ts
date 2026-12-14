/**
 * Minimal ordered event emitter (port of folio-2025 Events.js).
 * Callbacks run in ascending `order`, then in registration order.
 */
export type EventCallback = () => void

export class Events {
  private readonly callbacks = new Map<string, EventCallback[][]>()

  on(name: string, callback: EventCallback, order = 1): this {
    let orders = this.callbacks.get(name)
    if (!orders) {
      orders = []
      this.callbacks.set(name, orders)
    }
    let bucket = orders[order]
    if (!bucket) {
      bucket = []
      orders[order] = bucket
    }
    bucket.push(callback)
    return this
  }

  off(name: string, callback?: EventCallback): this {
    const orders = this.callbacks.get(name)
    if (!orders) return this
    if (!callback) {
      this.callbacks.delete(name)
      return this
    }
    for (const bucket of orders) {
      if (!bucket) continue
      const index = bucket.indexOf(callback)
      if (index !== -1) bucket.splice(index, 1)
    }
    return this
  }

  trigger(name: string): this {
    const orders = this.callbacks.get(name)
    if (!orders) return this
    for (const bucket of orders) {
      if (!bucket) continue
      // Copy so callbacks may unsubscribe while we iterate.
      for (const callback of [...bucket]) callback()
    }
    return this
  }
}
