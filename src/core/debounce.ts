export interface Debounced<T> {
  (item: T): void;
  /** Drops the collected items; the handler is not called for them. */
  cancel(): void;
}

/**
 * Collects the items of calls made within `delay` ms of each other and passes them to
 * `handler` once, after the last call: each distinct item once (by `key`), first-seen order.
 */
export function createDebouncedHandler<T>(
  handler: (items: T[]) => void,
  delay: number,
  key: (item: T) => string
): Debounced<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let items = new Map<string, T>();
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    items = new Map();
  };
  const debounced = (item: T) => {
    items.set(key(item), item);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const batch = [...items.values()];
      cancel();
      handler(batch);
    }, delay);
  };
  return Object.assign(debounced, { cancel });
}
