/**
 * Tests for the WhatsApp Web version resolver used by bridge.js on connect.
 *
 * WhatsApp closes the connection with 405 when the announced version is too
 * old. These tests pin the order the resolver trusts its sources in, and that
 * a version Baileys hands back without isLatest: true is never announced.
 *
 * Run: node scripts/whatsapp-bridge/bridge.version.test.mjs
 */

import { strict as assert } from 'node:assert';

import { createWaVersionResolver, isWaVersion } from './bridge_helpers.js';

const LIVE = [2, 3000, 1056653580];
const PUBLISHED = [2, 3000, 1043857760];
const BUILT_IN = [2, 3000, 1035194821];

const ok = version => async () => ({ version, isLatest: true });
// What both Baileys lookups return when their fetch fails: the built-in
// version, flagged as not latest, plus the error.
const swallowedFailure = async () => ({ version: BUILT_IN, isLatest: false, error: new Error('fetch failed') });
const throws = async () => { throw new Error('network down'); };
const hangs = () => new Promise(() => {});

function counting(fn) {
  const wrapped = async (...args) => {
    wrapped.calls.push(args);
    return fn(...args);
  };
  wrapped.calls = [];
  return wrapped;
}

// -- isWaVersion ------------------------------------------------------------
{
  assert.equal(isWaVersion(LIVE), true);
  assert.equal(isWaVersion([2, 3000]), false);
  assert.equal(isWaVersion([2, 3000, '1056653580']), false);
  assert.equal(isWaVersion([2, 3000, -1]), false);
  assert.equal(isWaVersion(null), false);
  console.log('  ✓ isWaVersion accepts only a triple of non-negative integers');
}

// -- the live WhatsApp Web answer beats the Baileys list ---------------------
{
  const fetchPublished = counting(ok(PUBLISHED));
  const resolver = createWaVersionResolver({ fetchLive: ok(LIVE), fetchPublished });
  const result = await resolver.resolve();
  assert.deepEqual(result.version, LIVE);
  assert.equal(result.source, 'web.whatsapp.com');
  assert.equal(fetchPublished.calls.length, 0, 'Baileys list is not consulted when the live lookup works');
  console.log('  ✓ live WhatsApp Web version wins even when the Baileys list claims isLatest');
}

// -- the live lookup gets an abort signal so a stuck request cannot pile up --
{
  const fetchLive = counting(ok(LIVE));
  await createWaVersionResolver({ fetchLive, fetchPublished: ok(PUBLISHED) }).resolve();
  assert.ok(fetchLive.calls[0][0]?.signal instanceof AbortSignal);
  console.log('  ✓ live lookup is called with an AbortSignal');
}

// -- a swallowed failure (built-in version, isLatest: false) is not trusted --
{
  const resolver = createWaVersionResolver({ fetchLive: swallowedFailure, fetchPublished: ok(PUBLISHED) });
  const result = await resolver.resolve();
  assert.deepEqual(result.version, PUBLISHED);
  assert.equal(result.source, 'Baileys version list');
  console.log('  ✓ live lookup returning the built-in version falls through to the Baileys list');
}

// -- a thrown or hung live lookup falls through instead of blocking connect --
{
  const thrown = await createWaVersionResolver({ fetchLive: throws, fetchPublished: ok(PUBLISHED) }).resolve();
  assert.deepEqual(thrown.version, PUBLISHED);

  const hung = await createWaVersionResolver({ fetchLive: hangs, fetchPublished: ok(PUBLISHED), timeoutMs: 50 }).resolve();
  assert.deepEqual(hung.version, PUBLISHED);
  console.log('  ✓ thrown or hung live lookup falls through to the Baileys list');
}

// -- a later live failure reuses the last live answer, not the Baileys list --
{
  let liveUp = true;
  const fetchLive = async () => (liveUp ? { version: LIVE, isLatest: true } : swallowedFailure());
  const fetchPublished = counting(ok(PUBLISHED));
  const resolver = createWaVersionResolver({ fetchLive, fetchPublished });

  await resolver.resolve();
  liveUp = false;
  const result = await resolver.resolve();
  assert.deepEqual(result.version, LIVE);
  assert.equal(result.source, 'last web.whatsapp.com lookup');
  assert.equal(fetchPublished.calls.length, 0);
  console.log('  ✓ reconnect during a live-lookup outage reuses the last live version');
}

// -- after a 405, the rejected version is not resent from the cache ----------
{
  let liveUp = true;
  const fetchLive = async () => (liveUp ? { version: LIVE, isLatest: true } : swallowedFailure());
  const resolver = createWaVersionResolver({ fetchLive, fetchPublished: ok(PUBLISHED) });

  await resolver.resolve();
  liveUp = false;
  resolver.invalidate();
  const result = await resolver.resolve();
  assert.deepEqual(result.version, PUBLISHED);
  assert.equal(result.source, 'Baileys version list');
  console.log('  ✓ invalidate() drops the cached live version');
}

// -- nothing usable: hand back null so Baileys uses its own default ----------
{
  const result = await createWaVersionResolver({ fetchLive: swallowedFailure, fetchPublished: throws }).resolve();
  assert.equal(result.version, null);
  assert.equal(result.source, 'Baileys built-in default');

  const missing = await createWaVersionResolver().resolve();
  assert.equal(missing.version, null);
  console.log('  ✓ no usable source yields null instead of a guessed version');
}

// -- callers cannot corrupt the cached version by mutating the result --------
{
  let liveUp = true;
  const fetchLive = async () => (liveUp ? { version: LIVE, isLatest: true } : swallowedFailure());
  const resolver = createWaVersionResolver({ fetchLive, fetchPublished: ok(PUBLISHED) });
  const first = await resolver.resolve();
  first.version[2] = 0;
  liveUp = false;
  const second = await resolver.resolve();
  assert.equal(second.source, 'last web.whatsapp.com lookup');
  assert.deepEqual(second.version, LIVE);
  console.log('  ✓ resolved versions are copies');
}

console.log('\n✅ All WhatsApp version resolver tests passed.');
