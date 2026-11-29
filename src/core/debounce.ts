/**
 * Collects the items of calls made within `delay` ms of each other and passes them to
 * `handler` once, after the last call: each distinct item once (by `key`), first-seen order.
 */
export function createDebouncedHandler<T>(
  handler: (items: T[]) => void,
  delay: number,
  key: (item: T) => string = String
): (item: T) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let items = new Map<string, T>();
  return (item: T) => {
    items.set(key(item), item);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const batch = [...items.values()];
      items = new Map();
      handler(batch);
    }, delay);
  };
}
