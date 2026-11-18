import { useCallback, useEffect, useRef, useState } from 'react';
import {
  canRedo as hasRedo,
  canUndo as hasUndo,
  createHistory,
  pushHistory,
  redoHistory,
  replacePresent,
  resetHistory,
  undoHistory,
  type HistoryState,
  type PushHistoryOptions,
} from '../utils/history';

function blurIfDisabled(): void {
  requestAnimationFrame(() => {
    const el = document.activeElement;
    if (el instanceof HTMLButtonElement && el.disabled) {
      el.blur();
    }
  });
}

export function useStudioHistory<T>(
  initialState: T,
  areEqual: (a: T, b: T) => boolean,
  onHistoryJump?: () => void,
  locked = false
) {
  const [history, setHistory] = useState<HistoryState<T>>(() =>
    createHistory(initialState)
  );
  const historyRef = useRef(history);
  historyRef.current = history;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const commitSnapshot = useCallback(
    (
      updater: (curr: T) => T,
      options?: PushHistoryOptions<T>
    ) => {
      if (lockedRef.current) return;
      setHistory((prev) => {
        const nextSnap = updater(prev.present);
        const nextHistory = pushHistory(prev, nextSnap, {
          areEqual,
          ...options,
        });
        historyRef.current = nextHistory;
        return nextHistory;
      });
    },
    [areEqual]
  );

  const previewSnapshot = useCallback((updater: (curr: T) => T) => {
    if (lockedRef.current) return;
    setHistory((prev) => {
      const nextSnap = updater(prev.present);
      const nextHistory = replacePresent(prev, nextSnap);
      historyRef.current = nextHistory;
      return nextHistory;
    });
  }, []);

  const resetStudioSnapshot = useCallback((nextSnap: T) => {
    const nextHistory = resetHistory(nextSnap);
    historyRef.current = nextHistory;
    setHistory(nextHistory);
  }, []);

  const replaceWithBasePush = useCallback(
    (baseSnap: T, nextSnap: T) => {
      if (lockedRef.current) return;
      setHistory((prev) => {
        const restored = { ...prev, present: baseSnap };
        const pushed = pushHistory(restored, nextSnap, { areEqual });
        historyRef.current = pushed;
        return pushed;
      });
    },
    [areEqual]
  );

  const handleUndo = useCallback(() => {
    if (lockedRef.current || !hasUndo(historyRef.current)) return;
    onHistoryJump?.();
    setHistory((prev) => {
      const next = undoHistory(prev);
      historyRef.current = next;
      return next;
    });
    blurIfDisabled();
  }, [onHistoryJump]);

  const handleRedo = useCallback(() => {
    if (lockedRef.current || !hasRedo(historyRef.current)) return;
    onHistoryJump?.();
    setHistory((prev) => {
      const next = redoHistory(prev);
      historyRef.current = next;
      return next;
    });
    blurIfDisabled();
  }, [onHistoryJump]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (lockedRef.current) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (target.isContentEditable || tag === 'TEXTAREA') return;
        if (
          tag === 'INPUT' &&
          !['range', 'checkbox', 'radio', 'button', 'file'].includes(
            (target as HTMLInputElement).type
          )
        ) {
          return;
        }
      }

      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        e.preventDefault();
        handleRedo();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleUndo, handleRedo]);

  return {
    history,
    historyRef,
    present: history.present,
    canUndo: hasUndo(history),
    canRedo: hasRedo(history),
    commitSnapshot,
    previewSnapshot,
    resetStudioSnapshot,
    replaceWithBasePush,
    handleUndo,
    handleRedo,
  };
}
