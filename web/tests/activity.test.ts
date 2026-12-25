import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_PLUGINS } from '../src/plugins/builtins.ts';
import { createPluginHost, type PluginSnapshot } from '../src/plugins/host.ts';
import { loadPersonalPreferences, parseSpaceFeatures } from '../src/lib/space-features.ts';
import { report, midnight, shift, duration, summaryMarkdown } from '../src/plugins/activity/report.ts';

test('screen time only follows device preferences, never a Space file', () => {
  const features = parseSpaceFeatures({ features: { modules: { activity: true, recording: true } } });
  const snapshot: PluginSnapshot = { space: { id: 'local', local: true }, activation: 1, readiness: 'ready', features };
  const host = createPluginHost({ definitions: BUILTIN_PLUGINS, getSnapshot: () => snapshot, pages: () => { throw Error(); } });
  assert.equal(host.viewAvailable('screen-time'), false);
  const storage = (value: unknown) => ({ getItem: () => JSON.stringify(value), setItem() {} });
  snapshot.preferences = loadPersonalPreferences(storage({ recording: 'true' }));
  assert.ok(!snapshot.preferences.recording);
  assert.equal(host.viewAvailable('screen-time'), true);
  const device = BUILTIN_PLUGINS.find(p => p.id === 'screen-time')!.device!;
  snapshot.preferences = device.update({ ...snapshot.preferences, recording: true }, false);
  assert.ok(!snapshot.preferences.recording);
  assert.equal(host.viewAvailable('screen-time'), false);
  snapshot.preferences = loadPersonalPreferences(storage(snapshot.preferences));
  assert.equal(host.viewAvailable('screen-time'), false);
  snapshot.preferences = device.update(snapshot.preferences, true);
  assert.ok(!snapshot.preferences.recording);
  assert.equal(host.viewAvailable('screen-time'), true);
  snapshot.space!.local = false;
  assert.equal(host.viewAvailable('screen-time'), false);
});

const day = midnight(new Date(2026, 11, 25));
test('split midnight and hour boundaries; overlapping history never inflates screen time', () => {
  const rows = [
    { app: 'Editor', start: day + 3500, end: day + 3700 },
    { app: 'Browser', start: day - 100, end: day + 80, site: 'example.org' },
    { app: 'Editor', start: day + 3500, end: day + 3700 },
    { app: 'Other', start: day + 3600, end: day + 3720 },
    { app: 'Future', start: day + 4000, end: day + 4900 },
  ];
  const result = report(rows, day, day + 3800);
  assert.equal(result.total, 300);
  assert.deepEqual(result.apps.map(a => [a.name, a.seconds]), [['Editor', 200], ['Browser', 80], ['Other', 20]]);
  assert.equal(result.hours[0].total, 180);
  assert.equal(result.hours[1].total, 120);
  assert.equal(report(rows, shift(day, -1)).total, 100);
  const md = summaryMarkdown(result, 'en');
  assert.match(md, /2026-12-25/);
  assert.match(md, /Editor/);
  assert.doesNotMatch(md, /example.org|00:00/);
  assert.equal(duration(29, 'en'), '29s');
  assert.equal(duration(3660, 'zh-CN'), '1小时 1分');
});

test('calendar ranges use local days, including repeated and missing hours', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    for (const [at, hours] of [[new Date(2026, 2, 8), 23], [new Date(2026, 10, 1), 25]] as const) {
      const start = midnight(at);
      const end = shift(start, 1);
      const result = report([{ start, end, app: 'Mail' }], start, end);
      assert.equal(result.total, hours * 3600);
      assert.equal(result.hours.length, hours);
      assert.equal(result.hours.reduce((n, h) => n + h.total, 0), result.total);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
