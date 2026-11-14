export interface HistoryState<T> {
  past: T[];
  present: T;
  future: T[];
  lastCoalesceKey: string | null;
  lastPushTime: number;
}

export interface PushHistoryOptions<T> {
  coalesceKey?: string;
  coalesceWindowMs?: number;
  maxEntries?: number;
  areEqual?: (a: T, b: T) => boolean;
}

const DEFAULT_MAX_ENTRIES = 60;
const DEFAULT_COALESCE_MS = 600;

export function createHistory<T>(initialPresent: T): HistoryState<T> {
  return {
    past: [],
    present: initialPresent,
    future: [],
    lastCoalesceKey: null,
    lastPushTime: 0,
  };
}

export function resetHistory<T>(nextPresent: T): HistoryState<T> {
  return createHistory(nextPresent);
}

export function canUndo<T>(history: HistoryState<T>): boolean {
  return history.past.length > 0;
}

export function canRedo<T>(history: HistoryState<T>): boolean {
  return history.future.length > 0;
}

export function pushHistory<T>(
  history: HistoryState<T>,
  nextPresent: T,
  options: PushHistoryOptions<T> & { now?: number } = {}
): HistoryState<T> {
  const {
    coalesceKey = null,
    coalesceWindowMs = DEFAULT_COALESCE_MS,
    maxEntries = DEFAULT_MAX_ENTRIES,
    areEqual,
    now = Date.now(),
  } = options;

  if (areEqual && areEqual(history.present, nextPresent)) {
    return history;
  }

  const shouldCoalesce =
    coalesceKey !== null &&
    history.lastCoalesceKey === coalesceKey &&
    history.past.length > 0 &&
    now - history.lastPushTime <= coalesceWindowMs;

  if (shouldCoalesce) {
    return {
      past: history.past,
      present: nextPresent,
      future: [],
      lastCoalesceKey: coalesceKey,
      lastPushTime: now,
    };
  }

  const nextPast = [...history.past, history.present];
  const trimmedPast =
    nextPast.length > maxEntries
      ? nextPast.slice(nextPast.length - maxEntries)
      : nextPast;

  return {
    past: trimmedPast,
    present: nextPresent,
    future: [],
    lastCoalesceKey: coalesceKey,
    lastPushTime: now,
  };
}

export function replacePresent<T>(
  history: HistoryState<T>,
  nextPresent: T
): HistoryState<T> {
  return {
    ...history,
    present: nextPresent,
  };
}

export function undoHistory<T>(history: HistoryState<T>): HistoryState<T> {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  const nextPast = history.past.slice(0, -1);
  return {
    past: nextPast,
    present: previous,
    future: [history.present, ...history.future],
    lastCoalesceKey: null,
    lastPushTime: 0,
  };
}

export function redoHistory<T>(history: HistoryState<T>): HistoryState<T> {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  const nextFuture = history.future.slice(1);
  return {
    past: [...history.past, history.present],
    present: next,
    future: nextFuture,
    lastCoalesceKey: null,
    lastPushTime: 0,
  };
}
