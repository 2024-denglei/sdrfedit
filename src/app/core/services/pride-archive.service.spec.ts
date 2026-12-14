import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fetchPrideRawFileNames } from './pride-archive.service.ts';
import { verifiedPrideActions } from '../utils/pride-import.ts';
import type { WizardAction } from '../models/assistant.ts';

const accession = 'PXD000070';
const url = 'ftp://ftp.pride.ebi.ac.uk/pride/data/archive/2014/04/PXD000070/a.raw';
const catalogue = { accession, fileNames: ['a.raw', 'b.raw'], fileUrls: { 'a.raw': url } };

it('uses the configured backend and active session for the same PRIDE project', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    accession, rawFileNames: catalogue.fileNames, rawFileCount: 2,
    fileUrls: { ...catalogue.fileUrls, 'b.raw': 'invalid', 'other.raw': url },
  }));
  const result = await fetchPrideRawFileNames('70', { baseUrl: '/service/', sessionId: 'chat' });
  assert.equal(fetch.mock.calls[0].arguments[0], '/service/api/pride/PXD000070/raw-files');
  assert.equal(fetch.mock.calls[0].arguments[1].headers['X-Session-Id'], 'chat');
  assert.deepEqual(result.fileNames, catalogue.fileNames);
  assert.deepEqual({ ...result.fileUrls }, catalogue.fileUrls);
});

it('distinguishes missing projects, timeouts, invalid responses and empty RAW lists', async t => {
  const responses = [
    Response.json({ detail: 'Project PXD000070 was not found in PRIDE.' }, { status: 404 }),
    new Response('', { status: 504 }),
    Response.json({ accession: 'PXD000071', rawFileNames: ['a.raw'], rawFileCount: 1 }),
    Response.json({ accession, rawFileNames: [], rawFileCount: 0 }),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  for (const message of [/not found/, /timed out/, /incomplete/, /No RAW files/]) {
    await assert.rejects(fetchPrideRawFileNames(accession), message);
  }
});

it('does not start invalid or cancelled requests', async t => {
  const fetch = t.mock.method(globalThis, 'fetch');
  await assert.rejects(fetchPrideRawFileNames('bad'), /Invalid PXD/);
  await assert.rejects(fetchPrideRawFileNames(accession, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 0);
});

const action = (op: string, arg: unknown): WizardAction => ({
  op, step: 'runs-files', args: [arg], reasoning: '', confidence: 'high', label: op, citations: [],
});
const plan = action('applyRunsFilesPlan', { groups: [{ files: [{ fileName: 'a.raw' }, { fileName: 'b.raw' }] }] });

it('fills a missing or partial import once and preserves existing unassigned and mapped files', async () => {
  const files = [{ fileName: 'user.raw' }, { fileName: 'assigned.raw', runId: 'one' }];
  const partial = action('replaceWithUnassignedFileNames', ['a.raw']);
  partial.args.push({ 'a.raw': 'https://example.org/invented' });
  for (const actions of [[plan], [plan, partial, partial]]) {
    const prepared = await verifiedPrideActions(actions, files, async () => catalogue);
    assert.equal(prepared.length, 2);
    assert.equal(prepared[0].op, 'replaceWithUnassignedFileNames');
    assert.deepEqual(prepared[0].args, [['user.raw', 'a.raw', 'b.raw'], catalogue.fileUrls]);
    assert.equal(prepared[1], plan);
  }
});

it('only imports exact missing names, and never imports a hallucinated file or URL', async () => {
  const assign = action('assignFilesToRunsByName', [['group', [['a.raw', 1, 1], 'user.raw']]]);
  const files = [{ fileName: 'user.raw' }];
  const [added] = await verifiedPrideActions([assign], files, async () => catalogue);
  assert.deepEqual(added.args, [['user.raw', 'a.raw'], catalogue.fileUrls]);
  const wrong = action('replaceWithUnassignedFileNames', ['A.raw']);
  await assert.rejects(verifiedPrideActions([wrong, plan], files, async () => catalogue), /PXD000070: A.raw/);
  await assert.rejects(verifiedPrideActions([plan], files, async () => { throw new Error('offline'); }), /offline/);
  assert.deepEqual(files, [{ fileName: 'user.raw' }]);
});

it('skips the network and redundant import when all names already exist', async () => {
  const files = catalogue.fileNames.map(fileName => ({ fileName }));
  const actions = [action('replaceWithUnassignedFileNames', ['a.raw']), plan];
  assert.deepEqual(await verifiedPrideActions(actions, files, async () => assert.fail()), [plan]);
});
