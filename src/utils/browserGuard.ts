/**
 * Guards against read-only `window.fetch` getter descriptors injected by
 * preview containers or browser extensions (e.g. `chrome-extension://...`)
 * that subsequently attempt `window.fetch = ...` in strict mode and throw:
 * `TypeError: Cannot set property fetch of #<Window> which has only a getter`
 */

export interface ErrorLikeEvent {
  message?: string;
  filename?: string;
  error?: { message?: string; stack?: string } | null;
}

/**
 * Normalizes a property descriptor for `fetch` so that getter-only or
 * non-writable descriptors become safely assignable via `window.fetch = ...`.
 */
export function normalizeFetchDescriptor(
  descriptor: PropertyDescriptor
): PropertyDescriptor {
  if (descriptor.configurable === false) {
    return descriptor;
  }

  if (typeof descriptor.get === 'function' && typeof descriptor.set !== 'function') {
    const originalGetter = descriptor.get;
    let customFetch: unknown = undefined;
    return {
      configurable: true,
      enumerable: descriptor.enumerable ?? true,
      get() {
        return customFetch !== undefined ? customFetch : originalGetter.call(this);
      },
      set(nextFetch: unknown) {
        customFetch = nextFetch;
      },
    };
  }

  if ('value' in descriptor && descriptor.writable === false) {
    return {
      ...descriptor,
      configurable: true,
      writable: true,
    };
  }

  return descriptor;
}

/**
 * Ensures that `fetch` on the given target object (e.g. `window`) can be
 * assigned (`target.fetch = customFetch`) without throwing a getter-only TypeError,
 * while preserving the underlying getter implementation by default.
 */
export function ensureWritableFetch(target: Record<string, unknown> | Window): boolean {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) {
    return false;
  }

  try {
    const ownDesc = Object.getOwnPropertyDescriptor(target, 'fetch');
    if (ownDesc && ownDesc.configurable !== false) {
      if (
        (typeof ownDesc.get === 'function' && typeof ownDesc.set !== 'function') ||
        ('value' in ownDesc && ownDesc.writable === false)
      ) {
        Object.defineProperty(target, 'fetch', normalizeFetchDescriptor(ownDesc));
        return true;
      }
    }

    const proto = Object.getPrototypeOf(target);
    if (proto) {
      const protoDesc = Object.getOwnPropertyDescriptor(proto, 'fetch');
      if (
        protoDesc &&
        protoDesc.configurable !== false &&
        ((typeof protoDesc.get === 'function' && typeof protoDesc.set !== 'function') ||
          ('value' in protoDesc && protoDesc.writable === false))
      ) {
        Object.defineProperty(proto, 'fetch', normalizeFetchDescriptor(protoDesc));
        return true;
      }
    }
  } catch {
    // Ignore descriptor lock errors
  }

  return false;
}

/**
 * Detects whether an unhandled window error comes from a browser extension or
 * read-only `window.fetch` monkey-patch conflict.
 */
export function isExtensionFetchOverrideError(info: ErrorLikeEvent): boolean {
  const msg = String(info.message || info.error?.message || '');
  const filename = String(info.filename || '');
  const stack = String(info.error?.stack || '');

  if (msg.includes('Cannot set property fetch of #<Window>')) {
    return true;
  }

  const isBrowserExtensionSource =
    filename.startsWith('chrome-extension://') ||
    filename.startsWith('moz-extension://') ||
    stack.includes('chrome-extension://') ||
    stack.includes('moz-extension://');

  if (isBrowserExtensionSource && msg.includes('Cannot set property fetch')) {
    return true;
  }

  return false;
}

/**
 * Installs runtime guards on `window` so extensions or injected scripts that
 * assign `window.fetch = ...` do not crash the page.
 */
export function installBrowserEnvironmentGuards(win: Window = window): void {
  ensureWritableFetch(win);

  win.addEventListener(
    'error',
    (event: ErrorEvent) => {
      if (
        isExtensionFetchOverrideError({
          message: event.message,
          filename: event.filename,
          error: event.error,
        })
      ) {
        ensureWritableFetch(win);
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );
}
