/** Keep document transitions in request order even when a native open is slow. */
export function createSerialExecutor() {
  let tail: Promise<void> = Promise.resolve();
  return <T>(operation: () => T | Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
