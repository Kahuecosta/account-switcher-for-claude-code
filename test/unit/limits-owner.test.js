'use strict';
// A conversation already open keeps its account after a switch, and with shared history the new account's
// watcher sees its log too. A limit it hits belongs to the account its claude process runs as.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { setup } = require('./helpers');

const env = setup({ onUsageLimit: 'switch' });
const { context, home, write, watchers, messages } = env;
test.after(env.dispose);

const dir = (id) => path.join(home, '.claude-accounts', id);
const continued = [];
const isLimited = (id) => env.load('accounts').activeLimit(id) !== null;

// A running claude process of account `id` with the conversation open (this test's own pid is alive).
const running = (id, sessionId, startedAt) =>
  write(
    path.join(dir(id), 'sessions', `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId, cwd: home, startedAt, entrypoint: 'claude-vscode' })
  );
// Claude Code logs a limit in the conversation; the window's watcher (account "b") reports the change.
const hitLimit = async (sessionId, at) => {
  const file = path.join(dir('b'), 'projects', 'p', `${sessionId}.jsonl`);
  const entry = {
    type: 'assistant',
    timestamp: new Date(at).toISOString(),
    cwd: home,
    sessionId,
    isApiErrorMessage: true,
    message: { content: [{ type: 'text', text: "You've hit your session limit" }] },
  };
  write(file, JSON.stringify(entry) + '\n');
  const w = watchers.filter((x) => !x.disposed && x.pattern.pattern.endsWith('*.jsonl')).at(-1);
  for (const h of w.handlers) await h({ fsPath: file });
};

test('setup: this window moved from "a" to "b"; "c" is free', async () => {
  for (const id of ['a', 'b', 'c']) {
    fs.mkdirSync(path.join(dir(id), 'projects', 'p'), { recursive: true });
    write(path.join(dir(id), '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: id, emailAddress: `${id}@x.com` } }));
  }
  await context.globalState.update('schemaVersion', 3);
  await context.globalState.update(
    'accounts',
    ['a', 'b', 'c'].map((id) => ({ id, dir: dir(id), mode: 'isolated' }))
  );
  await context.workspaceState.update('selectedAccount', 'b');
  env.respond = () => undefined;
  const ext = require('../../src/extension');
  ext.activate(context);
  await ext._internals.startupDone();
  env.load('limits').init({
    select: async () => undefined,
    choose: async () => undefined,
    continueIn: async (a) => continued.push(a.id),
  });
});

test('a conversation still running as "a" hits the limit: "a" is limited, not this window\'s "b"', async () => {
  running('a', 'still-on-a', Date.now() - 60e3);
  await hitLimit('still-on-a', Date.now());
  assert.deepStrictEqual([isLimited('a'), isLimited('b')], [true, false]);
  assert.deepStrictEqual(continued, [], 'the window stays on "b", which has quota left');
  assert.ok(!messages.some((m) => /hit its usage limit/.test(m.text)), messages.map((m) => m.text).join(' | '));
});

test('a limit from before the process started came along with the conversation: nobody is limited', async () => {
  await env.load('accounts').setLimit('a', null);
  fs.rmSync(path.join(dir('a'), 'sessions'), { recursive: true });
  running('b', 'carried', Date.now());
  await hitLimit('carried', Date.now() - 60e3);
  assert.deepStrictEqual([isLimited('a'), isLimited('b')], [false, false]);
});

test("a conversation running as this window's account hits the limit: it moves on, as before", async () => {
  running('b', 'own', Date.now() - 60e3);
  await hitLimit('own', Date.now());
  assert.deepStrictEqual([isLimited('a'), isLimited('b')], [false, true]);
  assert.strictEqual(continued.length, 1);
});
