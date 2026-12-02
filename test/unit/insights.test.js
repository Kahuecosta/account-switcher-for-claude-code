'use strict';
// What the figures mean: when a window runs out, and the options that shape them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { setup } = require('./helpers');
const { forecast } = require('../../lib/pace');

const env = setup({ shareHistory: true, forecast: 'both' });
const { context, home, write, vscode } = env;
test.after(env.dispose);

const dir = (id) => (id === '__default__' ? path.join(home, '.claude') : path.join(home, '.claude-accounts', id));
const MIN = 60e3;
const HOUR = 3600e3;
const T0 = Date.now();
const iso = (ms) => new Date(ms).toISOString();

// ───────── forecast ─────────

test('forecast: the recent pace when there are readings, the average otherwise', () => {
  const opts = { at: T0, lengthMs: 5 * HOUR, minSpanMs: 10 * MIN, recentMs: 45 * MIN };
  const w = { usedPct: 50, resetsAt: T0 + 4 * HOUR };
  assert.deepStrictEqual(forecast(w, opts), { runsOut: true, hitAt: T0 + HOUR }, '50% in the first hour');
  const samples = [
    { at: T0 - 50 * MIN, pct: 1 }, // too old
    { at: T0 - 40 * MIN, pct: 46 },
    { at: T0 - 5 * MIN, pct: 49 }, // too close
  ];
  assert.deepStrictEqual(forecast(w, { ...opts, samples }), { runsOut: false, hitAt: T0 + 500 * MIN }, '4% in 40 minutes');
  assert.deepStrictEqual(forecast(w, { ...opts, samples: [{ at: T0 - 30 * MIN, pct: 50 }] }), { runsOut: false, hitAt: null }, 'idle');
  assert.strictEqual(forecast({ usedPct: 5, resetsAt: T0 + 5 * HOUR - MIN }, opts), null, 'just started');
  for (const x of [null, { usedPct: 100, resetsAt: T0 + HOUR }, { usedPct: 0, resetsAt: T0 + HOUR }, { usedPct: 50, resetsAt: null }])
    assert.strictEqual(forecast(x, opts), null);
});

// ───────── in the window ─────────

// Each reading gets its own modification time: the file is read again only when that or its size
// changes, and on Windows that time can stay the same for about 15 ms.
let stamp = Date.now() - 3600e3;
const saved = (id, at, five, seven = 20) => {
  const json = id === '__default__' ? path.join(home, '.claude.json') : path.join(dir(id), '.claude.json');
  write(
    json,
    JSON.stringify({
      oauthAccount: { accountUuid: id, emailAddress: 'x@x.com' },
      cachedUsageUtilization: {
        accountUuid: id,
        fetchedAtMs: at,
        utilization: {
          five_hour: { utilization: five, resets_at: iso(T0 + HOUR) },
          seven_day: { utilization: seven, resets_at: iso(T0 + 2 * 24 * HOUR) },
        },
      },
    })
  );
  stamp += 1000;
  fs.utimesSync(json, stamp / 1000, stamp / 1000);
};
const card = (id) =>
  env
    .load('ui/panel')
    .viewModel()
    .cards.find((c) => c.id === id);

test('setup: two accounts that share their history', async () => {
  fs.mkdirSync(path.join(dir('b'), 'sessions'), { recursive: true });
  saved('__default__', T0 - 60 * MIN, 60);
  saved('b', T0 - 2 * MIN, 40, 90);
  await context.globalState.update('schemaVersion', 3);
  await context.globalState.update('accounts', [{ id: 'b', dir: dir('b'), mode: 'shared' }]);
  await context.globalState.update('accountMeta', { b: { name: 'B', icon: '2️⃣' } });
  env.respond = () => undefined;
  const ext = require('../../src/extension');
  ext.activate(context);
  await ext._internals.startupDone();
});

test('pace: readings are remembered, for this window only, and shown with the bars', async () => {
  const quota = env.load('quota');
  const b = env.load('accounts').findAccount('b');
  await env.load('state').update('usageSamples', {
    b: [
      [T0 - 32 * MIN, 10, T0 + HOUR],
      [T0 - 31 * MIN, 99, T0 - HOUR],
    ],
  });
  saved('b', T0 - MIN, 70, 90);
  await quota.refreshQuota(b);
  await quota.refreshQuota(b);
  const stored = env.stored('usageSamples').b;
  assert.strictEqual(stored.filter((s) => s[0] === T0 - MIN).length, 1, 'once');
  const p = quota.paceOf('b', T0);
  assert.ok(p.fiveHour.runsOut, '60% in half an hour');
  assert.ok(Math.abs(p.fiveHour.hitAt - (T0 + 14.5 * MIN)) < MIN, new Date(p.fiveHour.hitAt).toISOString());
  assert.ok(p.sevenDay.runsOut, '90% with two days to go');
  const c = card('b');
  assert.match(c.windows[0].pace, /^At this pace it runs out at /);
  assert.strictEqual(c.windows[0].runsOut, true);
  assert.strictEqual(quota.paceOf('b', T0 + HOUR / 2).fiveHour, null, 'not from an old reading');
  assert.deepStrictEqual(quota.paceOf('nobody'), { fiveHour: null, sevenDay: null });
});

test('status bar: one window, both, or every account; a click on another account never switches', () => {
  const sb = env.load('ui/statusBar');
  const items = [];
  const orig = vscode.window.createStatusBarItem;
  vscode.window.createStatusBarItem = (id) => {
    const it = { id, show() {}, dispose: () => (it.disposed = true) };
    items.push(it);
    return it;
  };
  try {
    sb.create();
    const show = (mode) => {
      env.settings.claudeAccounts.statusBarUsage = mode;
      sb.update();
      return items.filter((i) => !i.disposed);
    };
    assert.match(show('window')[0].text, / · 60%/);
    assert.match(show('both')[0].text, / · 5h 60% · 7d 20%/);
    assert.strictEqual(show('both').length, 1);
    const [main, other] = show('all');
    assert.match(main.text, /5h 60% · 7d 20%/);
    assert.strictEqual(other.text, '2️⃣ 5h 70% · 7d 90%');
    assert.strictEqual(other.command, 'claudeAccounts.panel.focus');
    assert.match(other.tooltip.value, /weekly: 90%/);
    assert.match(other.tooltip.value, /At this pace it runs out/);
    assert.strictEqual(show('all').length, 2, 'updated, not added again');
    assert.strictEqual(show('both').length, 1, 'and removed');
    show('all');
    sb.dispose();
    assert.strictEqual(items.filter((i) => !i.disposed).length, 1);
  } finally {
    vscode.window.createStatusBarItem = orig;
    env.settings.claudeAccounts.statusBarUsage = 'window';
  }
});

// ───────── options ─────────

test('forecast: for both windows, only the weekly one, or none', () => {
  const quota = env.load('quota');
  const known = () => {
    const p = quota.paceOf('b', T0);
    return [!!p.fiveHour, !!p.sevenDay];
  };
  assert.deepStrictEqual(known(), [true, true]);
  env.settings.claudeAccounts.forecast = 'weekly';
  assert.deepStrictEqual(known(), [false, true]);
  const c = card('b');
  assert.deepStrictEqual([c.windows[0].pace, /^At this pace/.test(c.windows[1].pace)], ['', true]);
  env.settings.claudeAccounts.forecast = 'off';
  assert.deepStrictEqual(known(), [false, false]);
  const { configuration } = context.extension.packageJSON.contributes;
  assert.strictEqual(configuration.properties['claudeAccounts.forecast'].default, 'weekly');
});

test('forecast: earlier readings are kept only when they are used', async () => {
  const quota = env.load('quota');
  const b = env.load('accounts').findAccount('b');
  const count = () => env.stored('usageSamples').b.length;
  const before = count();
  env.settings.claudeAccounts.forecast = 'weekly';
  saved('b', T0, 71, 90);
  await quota.refreshQuota(b);
  assert.strictEqual(count(), before);
  env.settings.claudeAccounts.forecast = 'both';
  await quota.refreshQuota(b);
  assert.strictEqual(count(), before + 1);
});

test('the organization can be hidden', async () => {
  const identity = env.load('identity');
  const b = env.load('accounts').findAccount('b');
  await env.load('accounts').setIdentity('b', { email: 'x@x.com', organization: 'x@x.com Organization', plan: 'Pro', loggedIn: true });
  assert.match(identity.identityLine(b), /Organization$/);
  env.settings.claudeAccounts.showOrganization = false;
  assert.strictEqual(identity.identityLine(b), 'x@x.com · Pro');
  env.settings.claudeAccounts.showOrganization = true;
});
