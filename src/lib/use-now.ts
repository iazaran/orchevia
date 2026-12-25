import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Reads what the last render was given, for code that waited: for an answer, or
 * for a window of the system. Another device can have changed it meanwhile.
 */
export function useNow<T>(value: T): () => T {
  const last = useRef(value);
  useLayoutEffect(() => {
    last.current = value;
  });
  return useCallback(() => last.current, []);
}
