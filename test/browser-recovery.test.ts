import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Rpc } from '../src/rpc.ts';
import { Codex } from '../src/codex.ts';
import { Store } from '../src/store.ts';
import { Bridge } from '../src/bridge.ts';
import type { Config } from '../src/config.ts';

const fake = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
const config: Config = { root: tmpdir(), teamId: 'T123', allowedUserIds: ['U123'], channels: { C123: { cwd: tmpdir() } }, stateDir: '/unused', agent: { driver: 'codex', command: 'unused' }, scheduledBrowserUse: true };

test('browser recovery reconnects an idle backend, resumes the saved thread and never replays a turn', async t => {
  const rpc = new Rpc(process.execPath, [fake]); const codex = new Codex(rpc);
  t.after(() => codex.close());
  const thread = await codex.create(tmpdir());
  await rpc.request('test/config', { marker: 'old backend' });
  t.mock.method(rpc, 'browserBridgeConfigured', () => true);
  let checked = '';
  t.mock.method(rpc, 'checkBrowserAttachment', async (id: string) => { checked = id; });
  assert.match(await codex.refreshBrowser(thread, tmpdir()), /authorized/);
  assert.equal(checked, thread);
  assert.deepEqual(await rpc.request('config/read', {}), { config: {} });
  const result = await rpc.request('thread/read', { threadId: thread }) as { thread: { turns: unknown[]; resumeParams: { threadId: string } } };
  assert.deepEqual(result.thread.turns, []);
  assert.equal(result.thread.resumeParams.threadId, thread);
});

test('browser recovery refuses active turns and pending requests without disconnecting the backend', async t => {
  const rpc = new Rpc(process.execPath, [fake]); const codex = new Codex(rpc);
  t.after(() => codex.close());
  await rpc.start();
  t.mock.method(rpc, 'browserBridgeConfigured', () => true);
  codex.active.set('other-session', 'active-turn');
  assert.match(await codex.refreshBrowser('saved', tmpdir()), /busy/);
  assert.equal(await rpc.request('test/fragmented', {}), '🦊 fragmented reply');
  codex.active.clear();
  const pending = assert.rejects(rpc.request('test/hang', {}), /Bridge stopped/);
  assert.match(await codex.refreshBrowser('saved', tmpdir()), /busy/);
  assert.equal(await rpc.request('test/fragmented', {}), '🦊 fragmented reply');
  codex.close(); await pending;
});

test('plain Codex does not enable or install a browser wrapper', async t => {
  const rpc = new Rpc(process.execPath, [fake]); const codex = new Codex(rpc);
  t.after(() => codex.close());
  assert.match(await codex.refreshBrowser('saved', tmpdir()), /requires agent.command/);
});

test('signed doctor checks omit Slack tokens and redact failure output', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'slack-browser-doctor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wrapper = path.join(dir, 'codex-browser.mjs');
  const id = '01a156bb-9c46-7121-9d51-0779ee29c7ad';
  writeFileSync(wrapper, `#!${process.execPath}
if (process.argv[2] !== 'doctor' || process.argv[3] !== '${id}') process.exit(4);
if (process.env.SLACK_BOT_TOKEN !== undefined || process.env.SLACK_APP_TOKEN !== undefined) process.exit(5);
console.error('private host context must not escape');
process.exit(process.env.TEST_DOCTOR_DENY === '1' ? 1 : 0);
`, { mode: 0o700 });
  const env = { ...process.env, SLACK_BOT_TOKEN: 'xoxb-test', SLACK_APP_TOKEN: 'xapp-test', TEST_DOCTOR_DENY: '0' };
  const rpc = new Rpc(wrapper, ['app-server'], 30_000, env);
  await rpc.checkBrowserAttachment(id);
  await assert.rejects(rpc.checkBrowserAttachment('--help'), /invalid/);
  const denied = new Rpc(wrapper, ['app-server'], 30_000, { ...env, TEST_DOCTOR_DENY: '1' });
  await assert.rejects(denied.checkBrowserAttachment(id), error => {
    assert.equal((error as Error).message, 'Desktop browser authorization could not be verified.'); return true;
  });
});

test('!browser stays operator-only, preserves the binding and sends no model prompt', async t => {
  const rpc = new Rpc(process.execPath, [fake]); const codex = new Codex(rpc); const store = new Store(':memory:');
  const output: string[] = []; const calls: string[] = [];
  t.mock.method(codex, 'refreshBrowser', async (thread: string) => { calls.push(thread); return 'Attachment authorized.'; });
  const bridge = new Bridge(config, store, codex, async (_, message) => { output.push(message.text); });
  t.after(async () => { await bridge.stop(); store.close(); });
  const event = { user: 'U123', channel: 'C123', ts: '1.1', text: '!browser' };
  assert.equal(bridge.ingest('T123', { ...event, user: 'UOTHER' }), false);
  bridge.ingest('T123', event);
  for (let i = 0; i < 100 && !output.length; i++) await sleep(10);
  assert.match(output[0]!, /No Codex session/);
  store.bind('T123:C123:1.1', 'saved-session');
  bridge.ingest('T123', { ...event, ts: '2.1', thread_ts: '1.1' });
  for (let i = 0; i < 100 && !output.includes('Attachment authorized.'); i++) await sleep(10);
  assert.deepEqual(calls, ['saved-session']);
  assert.equal(store.get('T123:C123:1.1')?.thread, 'saved-session');
  assert.equal(output.includes('Attachment authorized.'), true);
  assert.equal(codex.active.size, 0);
});
