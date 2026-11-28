// The Apple sync engine takes an exclusive lock; ordinary writes can still run
// concurrently across unrelated books and reader windows.
export async function libraryWrite<T>(operation: () => Promise<T>): Promise<T> {
  return typeof navigator !== 'undefined' && navigator.locks
    ? await navigator.locks.request('marginalia-library-files', { mode: 'shared' }, operation)
    : operation();
}
