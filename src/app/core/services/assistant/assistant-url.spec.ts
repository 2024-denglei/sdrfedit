import assert from 'node:assert/strict';
import { it } from 'node:test';
import { assistantUrlCandidates, resolveAssistantBaseUrl } from './assistant-url.ts';

function page(url: string, settings: Record<string, unknown> = {}) {
  const scope = globalThis as Record<string, unknown>;
  Object.assign(scope, { location: new URL(url), localStorage: {getItem: () => null},
    __SDRF_ASSISTANT_URL__: undefined, __SDRF_ASSISTANT_URLS__: undefined, ...settings });
}

it('defaults to exactly the current origin on LAN, localhost and overseas deployments', () => {
  for (const url of ['http://192.0.2.2:4200', 'http://localhost:4200', 'https://editor.example']) {
    page(url + '/editor/');
    assert.deepEqual(assistantUrlCandidates(), [url]);
  }
});

it('keeps deployment prefixes and ignores previous browser overrides', () => {
  page('https://editor.example/editor/', {__SDRF_ASSISTANT_URL__: '/services/assistant/',
    localStorage: {getItem: () => 'https://old.example'}});
  assert.deepEqual(assistantUrlCandidates(), ['https://editor.example/services/assistant']);
});

it('allows only explicitly supplied failover addresses and drops duplicates', () => {
  page('https://editor.example', {__SDRF_ASSISTANT_URLS__: ['https://a.example/', 'https://a.example', 'https://b.example/api-base']});
  assert.deepEqual(assistantUrlCandidates(), ['https://a.example', 'https://b.example/api-base']);
});

it('rejects unsafe or malformed deployment settings without silently redirecting', () => {
  for (const url of ['http://mixed.example', 'javascript:foo', '//other.example', 'https://secret@site.example', 'https://api.example/?key=test']) {
    page('https://editor.example', {__SDRF_ASSISTANT_URL__:url});
    assert.equal(resolveAssistantBaseUrl(), '');
  }
});

it('supports explicitly selected local servers and embedded pages without storage', () => {
  page('https://editor.example', {localStorage:{getItem: () => 'http://localhost:8000/'}});
  assert.deepEqual(assistantUrlCandidates(), ['http://localhost:8000']);
  page('https://editor.example', {localStorage:{getItem: () => {throw new Error('blocked');}}});
  assert.deepEqual(assistantUrlCandidates(), ['https://editor.example']);
});
