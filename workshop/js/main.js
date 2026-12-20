/**
 * workshop/js/main.js
 * PC Desktop Entry Point (Zero-Framework Native ES Modules + Import Map):
 *  1. Immediately short-circuits on mobile / narrow touch-screen (`<=768px` or `<=900px & coarse`),
 *     preventing any desktop JS modules from being fetched or parsed on phones.
 *  2. Loads self-hosted conditional polyfills SERIALLY (`popover` -> `invokers`) BEFORE importing
 *     `#core/app`, strictly avoiding Safari 15–26.6 concurrent Top-Level `await` + sibling import race.
 *  3. Boots the unified desktop shell via `bootDesktop()`.
 */

function isMobileGateViewport() {
  const root = document.documentElement;
  if (root && root.getAttribute('data-viewport') === 'mobile-gate') {
    return true;
  }
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return (
    window.matchMedia('(max-width: 768px)').matches ||
    window.matchMedia('(max-width: 900px) and (pointer: coarse)').matches
  );
}

async function boot() {
  if (isMobileGateViewport()) {
    document.documentElement.setAttribute('data-viewport', 'mobile-gate');
    return;
  }

  // Serial conditional polyfill loading (zero third-party CDN, zero Safari <27 race)
  if (
    typeof HTMLElement !== 'undefined' &&
    !Object.hasOwn(HTMLElement.prototype, 'popover')
  ) {
    try {
      await import('#vendor/popover-polyfill');
    } catch (err) {
      console.warn('[main] Popover polyfill load skipped:', err);
    }
  }

  if (
    typeof HTMLButtonElement !== 'undefined' &&
    !('commandForElement' in HTMLButtonElement.prototype)
  ) {
    try {
      await import('#vendor/invokers-polyfill');
    } catch (err) {
      console.warn('[main] Invokers polyfill load skipped:', err);
    }
  }

  const { bootDesktop } = await import('#core/app');
  await bootDesktop();
}

function startWhenReady() {
  boot().catch((err) => {
    console.error('[main] Desktop boot error:', err);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startWhenReady, { once: true });
} else {
  startWhenReady();
}
