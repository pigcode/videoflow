import { useLayoutEffect, useRef } from 'react';

/**
 * Keep the last committed version. Switching workbenches also unmounts the editor
 * through tabs and shortcuts, bypassing the title bar's close button.
 */
export function useSaveOnLeave<T>(
  value: T | null,
  dirty: boolean,
  save: (current: T) => Promise<unknown>,
  onNotify?: (message: string) => void,
): void {
  const pending = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    pending.current =
      dirty && value !== null
        ? () => {
            void save(value).catch((error) => {
              const detail = error instanceof Error ? error.message : String(error);
              onNotify?.(`自动保存失败，${detail}`);
            });
          }
        : null;
  });
  useLayoutEffect(
    () => () => {
      pending.current?.();
      pending.current = null;
    },
    [],
  );
}
