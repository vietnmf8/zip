import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import { AUTOPLAY_GATE_SCRIPT, injectAutoplayGateHtml } from '../viewer/autoplay-gate.js';

test('injectAutoplayGateHtml injects gate right after <head> (or <!doctype>) and stays idempotent', () => {
  const storyHtml = '<!doctype html><html lang="vi"><head><meta charset="utf-8"><script src="app.js"></script></head><body></body></html>';
  const patched = injectAutoplayGateHtml(storyHtml);
  assert.match(patched, /<head><script data-dsv-autoplay-gate>/);
  assert.ok(patched.indexOf('data-dsv-autoplay-gate') < patched.indexOf('<script src="app.js">'));

  // Idempotent on second call
  assert.equal(injectAutoplayGateHtml(patched), patched);

  // Handles HTML without <head>
  const minimal = '<!doctype html><script src="a.js"></script><h1>Hi</h1>';
  const patchedMinimal = injectAutoplayGateHtml(minimal);
  assert.match(patchedMinimal, /^<!doctype html><script data-dsv-autoplay-gate>/);
});

test('AUTOPLAY_GATE_SCRIPT holds AudioContext suspended & blocks unmuted play() until first trusted gesture, then restores cleanly', async () => {
  const listeners = new Map();
  let realPlayCalls = 0;
  let realResumeCalls = 0;
  let realSuspendCalls = 0;

  class FakeBaseAudioContext {
    constructor() {
      this._state = 'running'; // Simulate high-MEI Chrome origin where AudioContext starts running!
    }
    get state() {
      return this._state;
    }
    suspend() {
      realSuspendCalls += 1;
      this._state = 'suspended';
      return Promise.resolve();
    }
    resume() {
      realResumeCalls += 1;
      this._state = 'running';
      return Promise.resolve();
    }
  }
  class FakeAudioContext extends FakeBaseAudioContext {}

  class FakeMediaElement {
    constructor(muted = false) {
      this.muted = muted;
      this.paused = false;
    }
    pause() {
      this.paused = true;
    }
    play() {
      realPlayCalls += 1;
      this.paused = false;
      return Promise.resolve('native-played');
    }
  }

  const sandbox = {
    window: null,
    DOMException,
    BaseAudioContext: FakeBaseAudioContext,
    AudioContext: FakeAudioContext,
    webkitAudioContext: FakeAudioContext,
    HTMLMediaElement: FakeMediaElement,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };
  sandbox.window = sandbox;

  vm.runInNewContext(AUTOPLAY_GATE_SCRIPT, sandbox);

  // 1. Before user gesture: new AudioContext starts suspended even on high-MEI Chrome
  const ctx = new sandbox.AudioContext();
  assert.equal(ctx.state, 'suspended');
  assert.equal(realSuspendCalls, 1);

  // Storyline calls ctx.resume() and checks ctx.state === 'suspended' inside .then()
  await ctx.resume();
  assert.equal(ctx.state, 'suspended', 'Must remain suspended before gesture so Storyline shows Play Overlay');
  assert.equal(realResumeCalls, 0);

  // Unmuted media play() rejects with NotAllowedError; muted play() is allowed
  const unmutedVid = new sandbox.HTMLMediaElement(false);
  await assert.rejects(() => unmutedVid.play(), (e) => e.name === 'NotAllowedError');
  assert.equal(unmutedVid.paused, true);
  assert.equal(realPlayCalls, 0);

  const mutedVid = new sandbox.HTMLMediaElement(true);
  assert.equal(await mutedVid.play(), 'native-played');
  assert.equal(realPlayCalls, 1);

  // 2. Non-trusted event or non-Enter/Space keydown (e.g. Alt / F5) MUST NOT unlock
  for (const fn of [...(listeners.get('pointerdown') || [])]) fn({ type: 'pointerdown', isTrusted: false });
  for (const fn of [...(listeners.get('keydown') || [])]) fn({ type: 'keydown', key: 'Alt', isTrusted: true });
  assert.equal(ctx.state, 'suspended');

  // 3. Trusted pointerdown (user clicks Play button) unlocks immediately, resumes ctx, restores native APIs & removes listeners
  for (const fn of [...(listeners.get('pointerdown') || [])]) fn({ type: 'pointerdown', isTrusted: true });
  assert.equal(realResumeCalls, 1);
  assert.equal(ctx.state, 'running');
  assert.equal(sandbox.AudioContext, FakeAudioContext);
  assert.equal(sandbox.HTMLMediaElement.prototype.play, FakeMediaElement.prototype.play);
  assert.equal(await unmutedVid.play(), 'native-played');
  assert.equal(realPlayCalls, 2);

  // All listeners cleaned up (zero leak)
  for (const set of listeners.values()) {
    assert.equal(set.size, 0);
  }
});
