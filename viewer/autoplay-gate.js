// Pre-gesture autoplay gate injected into previewed HTML documents.
// Mirrors Chrome's strict local file:// autoplay policy per iframe load (ignoring origin MEI)
// so Articulate Storyline 360 consistently displays its native Play Overlay before entering Slide 1,
// while leaving Rise 360 and plain HTML unaffected and self-removing on the first user gesture.

export const AUTOPLAY_GATE_SCRIPT = `(() => {
  if (window.__DSV_AUTOPLAY_GATE__) return;
  window.__DSV_AUTOPLAY_GATE__ = true;

  let unlocked = false;
  const contexts = new Set();
  const OrigAC = window.AudioContext || window.webkitAudioContext;
  const origPlay = window.HTMLMediaElement && HTMLMediaElement.prototype.play;
  const baseProto = (window.BaseAudioContext || OrigAC) && (window.BaseAudioContext || OrigAC).prototype;
  const origStateDesc = baseProto && Object.getOwnPropertyDescriptor(baseProto, 'state');
  const origResume = OrigAC && OrigAC.prototype && OrigAC.prototype.resume;

  const makeBlockedError = () => {
    try {
      return new DOMException('Autoplay blocked until user gesture', 'NotAllowedError');
    } catch {
      const e = new Error('Autoplay blocked until user gesture');
      e.name = 'NotAllowedError';
      return e;
    }
  };

  if (OrigAC && origStateDesc && origStateDesc.get && origResume) {
    const patchCtx = (ctx) => {
      contexts.add(ctx);
      try {
        if (origStateDesc.get.call(ctx) === 'running' && typeof ctx.suspend === 'function') {
          ctx.suspend().catch(() => {});
        }
      } catch {}
      try {
        Object.defineProperty(ctx, 'state', {
          configurable: true,
          get() {
            if (!unlocked) return 'suspended';
            return origStateDesc.get.call(this);
          },
        });
        ctx.resume = function () {
          if (!unlocked) {
            // Resolve while keeping state === 'suspended' so Storyline sets checkNeedsApproval=true
            // without triggering an unhandled rejection before requestAnimationFrame attaches .catch()
            return Promise.resolve();
          }
          delete ctx.resume;
          delete ctx.state;
          return origResume.call(this);
        };
      } catch {}
      return ctx;
    };

    const WrappedAC = function (...args) {
      return patchCtx(new OrigAC(...args));
    };
    WrappedAC.prototype = OrigAC.prototype;
    try {
      Object.setPrototypeOf(WrappedAC, OrigAC);
    } catch {}
    if (window.AudioContext) window.AudioContext = WrappedAC;
    if (window.webkitAudioContext) window.webkitAudioContext = WrappedAC;
  }

  if (origPlay) {
    HTMLMediaElement.prototype.play = function (...args) {
      if (!unlocked && !this.muted) {
        try {
          this.pause();
        } catch {}
        return Promise.reject(makeBlockedError());
      }
      return origPlay.apply(this, args);
    };
  }

  const GESTURE_EVENTS = ['pointerdown', 'mousedown', 'touchstart', 'keydown'];
  const unlock = (ev) => {
    if (unlocked) return;
    if (ev && ev.isTrusted === false) return;
    if (ev && ev.type === 'keydown' && !['Enter', ' ', 'Spacebar'].includes(ev.key)) return;
    unlocked = true;

    if (OrigAC) {
      if (window.AudioContext) window.AudioContext = OrigAC;
      if (window.webkitAudioContext) window.webkitAudioContext = OrigAC;
    }
    if (origPlay) {
      HTMLMediaElement.prototype.play = origPlay;
    }
    for (const ctx of contexts) {
      try {
        delete ctx.state;
        delete ctx.resume;
        if (origStateDesc && origStateDesc.get && origStateDesc.get.call(ctx) === 'suspended') {
          origResume.call(ctx).catch(() => {});
        }
      } catch {}
    }
    contexts.clear();
    for (const t of GESTURE_EVENTS) {
      window.removeEventListener(t, unlock, true);
    }
  };

  for (const t of GESTURE_EVENTS) {
    window.addEventListener(t, unlock, true);
  }
})();`;

export function injectAutoplayGateHtml(html) {
  const source = String(html || '');
  if (!source || source.includes('data-dsv-autoplay-gate')) {
    return source;
  }
  const tag = `<script data-dsv-autoplay-gate>${AUTOPLAY_GATE_SCRIPT}</script>`;
  if (/<head\b[^>]*>/i.test(source)) {
    return source.replace(/<head\b[^>]*>/i, (match) => `${match}${tag}`);
  }
  if (/<!doctype\b[^>]*>/i.test(source)) {
    return source.replace(/<!doctype\b[^>]*>/i, (match) => `${match}${tag}`);
  }
  return `${tag}${source}`;
}
