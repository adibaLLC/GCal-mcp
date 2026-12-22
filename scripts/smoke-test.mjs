#!/usr/bin/env node
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const bundlePath = join(rootDir, 'build', '.smoke-bundle.mjs');

const BASELINE = {
  searchEventsSchemaChars: 2444,
  findAvailableSlotsSchemaChars: 936,
};

mkdirSync(join(rootDir, 'build'), { recursive: true });

await esbuild.build({
  stdin: {
    contents: `
      export { formatLocalWallTime } from './src/utils/datetime.ts';
      export { FindAvailableSlotsHandler, sampleAvailableSlots, MAX_SLOTS } from './src/handlers/core/FindAvailableSlotsHandler.ts';
      export { SearchEventsHandler, compactSearchEvent, clampSearchMaxResults } from './src/handlers/core/SearchEventsHandler.ts';
      export { GoogleCalendarMcpServer } from './src/server.ts';
      export { authContext, resolveBaserowProfile } from './src/context.ts';
      export { convertGoogleEventToStructured } from './src/types/structured-responses.ts';
    `,
    resolveDir: rootDir,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  target: 'node18',
  outfile: bundlePath,
  format: 'esm',
  packages: 'external',
});

const estTokens = (chars) => Math.ceil(chars / 4);

try {
  const {
    formatLocalWallTime,
    FindAvailableSlotsHandler,
    sampleAvailableSlots,
    MAX_SLOTS,
    SearchEventsHandler,
    clampSearchMaxResults,
    GoogleCalendarMcpServer,
    authContext,
    resolveBaserowProfile,
    convertGoogleEventToStructured,
  } = await import(bundlePath);

  // 1. Midnight formatting edge case (must emit 00:00:00, never 24:00:00)
  const midnightLocal = formatLocalWallTime(new Date('2026-12-14T03:00:00Z'), 'America/Bahia', true);
  assert.equal(midnightLocal, '2026-12-14T00:00:00 (Mon)');
  assert.equal(
    formatLocalWallTime(new Date('2026-12-14T03:00:00Z'), 'America/Bahia', false),
    '2026-12-14T00:00:00'
  );

  // 2. sampleAvailableSlots <= 24 returns all slots unchanged
  const fewSlots = [new Date('2026-12-14T12:00:00Z'), new Date('2026-12-14T12:30:00Z'), new Date('2026-12-14T13:00:00Z')];
  assert.deepEqual(sampleAvailableSlots(fewSlots, fewSlots[1].getTime(), MAX_SLOTS), fewSlots);

  // 3. find-available-slots end-to-end with mocked Baserow fetch & freebusy
  const futureDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const futureDateStr = formatLocalWallTime(futureDate, 'America/Bahia', false).slice(0, 10);
  const targetTimeIso = `${futureDateStr}T14:15:00-03:00`;

  const origFetch = globalThis.fetch;
  const origBaserowToken = process.env.BASEROW_DATABASE_TOKEN;
  process.env.BASEROW_DATABASE_TOKEN = 'test-token';

  let findResText = '';
  try {
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/table/759/')) {
        return {
          ok: true,
          json: async () => ({
            Clinic: [{ id: 1 }],
            Calendar_ID: 'primary',
            Opening_Time: '09:00:00',
            Closing_Time: '17:00:00',
            Slot_Duration: '30',
          }),
        };
      }
      if (urlStr.includes('/table/754/')) {
        return {
          ok: true,
          json: async () => ({
            Default_Calendar_ID: 'primary',
            Opening_Time: '09:00:00',
            Closing_Time: '17:00:00',
            Slot_Duration: '30',
            Timezone: { value: 'America/Bahia' },
          }),
        };
      }
      throw new Error(`Unexpected fetch URL in smoke test: ${urlStr}`);
    };

    const handler = new FindAvailableSlotsHandler();
    handler.getClient = async () => ({});
    handler.getCalendar = () => ({
      freebusy: {
        query: async () => ({
          data: { calendars: { primary: { busy: [] } } },
        }),
      },
    });

    const profile = resolveBaserowProfile('dent');
    const result = await authContext.run({ rowId: '1', timezone: 'UTC', profile }, () =>
      handler.runTool({
        dentist_id: '1',
        target_time: targetTimeIso,
        duration_minutes: 30,
      })
    );

    findResText = result.content[0].text;
    const data = JSON.parse(findResText);

    assert.deepEqual(Object.keys(data), [
      'status',
      'timezone',
      'duration_used',
      'slots_found',
      'available_slots',
    ]);
    assert.equal(data.status, 'success');
    assert.equal(data.timezone, 'America/Bahia');
    assert.equal(data.duration_used, 30);
    assert.ok(data.slots_found > 24, `expected > 24 slots, got ${data.slots_found}`);
    assert.ok(
      data.available_slots.length > 0 && data.available_slots.length <= MAX_SLOTS,
      `expected 1..${MAX_SLOTS} slots, got ${data.available_slots.length}`
    );

    const slotRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00 \((Sun|Mon|Tue|Wed|Thu|Fri|Sat)\)$/;
    for (const s of data.available_slots) {
      assert.match(s, slotRegex);
    }
    assert.equal(new Set(data.available_slots).size, data.available_slots.length);
    const sorted = [...data.available_slots].sort();
    assert.deepEqual(data.available_slots, sorted);
    assert.ok(data.available_slots.some((s) => s.includes('T09:00:00')), 'missing morning slot T09:00:00');
    assert.ok(data.available_slots.some((s) => s.includes('T16:30:00')), 'missing afternoon slot T16:30:00');
    assert.ok(
      data.available_slots.some((s) => s.startsWith(`${futureDateStr}T14:15:00`)),
      `missing closest target_time slot ${futureDateStr}T14:15:00`
    );
  } finally {
    globalThis.fetch = origFetch;
    if (origBaserowToken === undefined) delete process.env.BASEROW_DATABASE_TOKEN;
    else process.env.BASEROW_DATABASE_TOKEN = origBaserowToken;
  }

  // 4. search-events end-to-end with rich Google event bloat & maxResults clamping
  assert.equal(clampSearchMaxResults(undefined), 10);
  assert.equal(clampSearchMaxResults(0), 1);
  assert.equal(clampSearchMaxResults(50), 20);

  const makeRichEvent = (idx) => ({
    kind: 'calendar#event',
    etag: `"etag-${idx}-abcdef1234567890"`,
    id: `evt-${idx}`,
    status: 'confirmed',
    htmlLink: `https://www.google.com/calendar/event?eid=evt${idx}examplelongid`,
    iCalUID: `evt-${idx}@google.com`,
    sequence: idx,
    summary: `Patient Visit ${idx}`,
    creator: { email: 'clinic@example.com', displayName: 'Clinic Desk', self: true },
    organizer: { email: 'clinic@example.com', displayName: 'Clinic Desk', self: true },
    reminders: { useDefault: true, overrides: [{ method: 'popup', minutes: 30 }] },
    conferenceData: { conferenceId: `conf-${idx}`, entryPoints: [{ entryPointType: 'video', uri: `https://meet.google.com/abc-${idx}` }] },
    start: idx === 1 ? { date: '2026-12-15' } : { dateTime: '2026-12-14T15:00:00Z' },
    end: idx === 1 ? { date: '2026-12-16' } : { dateTime: '2026-12-14T15:30:00Z' },
  });

  const richEvents25 = Array.from({ length: 25 }, (_, i) => makeRichEvent(i));
  const recordedCalls = [];
  const searchHandler = new SearchEventsHandler();
  searchHandler.getClient = async () => ({});
  searchHandler.getCalendar = () => ({
    events: {
      list: async (params) => {
        recordedCalls.push(params);
        return {
          data: {
            timeZone: 'America/Bahia',
            items: richEvents25,
          },
        };
      },
    },
  });

  const defaultSearchRes = await searchHandler.runTool({ query: 'Patient', calendarId: 'primary' });
  assert.equal(recordedCalls[0].maxResults, 10);
  assert.equal(recordedCalls[0].fields, 'timeZone,items(id,summary,start,end)');
  const defaultSearchData = JSON.parse(defaultSearchRes.content[0].text);
  assert.equal(defaultSearchData.status, 'success');
  assert.equal(defaultSearchData.events.length, 10);

  for (const ev of defaultSearchData.events) {
    assert.deepEqual(Object.keys(ev).sort(), ['end', 'id', 'start', 'summary']);
  }
  assert.equal(defaultSearchData.events[0].start, '2026-12-14T12:00:00');
  assert.equal(defaultSearchData.events[0].end, '2026-12-14T12:30:00');
  assert.equal(defaultSearchData.events[1].start, '2026-12-15');
  assert.equal(defaultSearchData.events[1].end, '2026-12-16');

  const clampedSearchRes = await searchHandler.runTool({ query: 'Patient', calendarId: 'primary', maxResults: 50 });
  assert.equal(recordedCalls[1].maxResults, 20);
  const clampedSearchData = JSON.parse(clampedSearchRes.content[0].text);
  assert.equal(clampedSearchData.events.length, 20);

  // 5. ListTools determinism & backwards compatibility
  const s1 = new GoogleCalendarMcpServer({});
  const s2 = new GoogleCalendarMcpServer({});
  const list1 = await s1.getServer().server._requestHandlers.get('tools/list')({ method: 'tools/list', params: {} }, {});
  const list2 = await s2.getServer().server._requestHandlers.get('tools/list')({ method: 'tools/list', params: {} }, {});
  assert.equal(JSON.stringify(list1), JSON.stringify(list2));

  const names = list1.tools.map((t) => t.name);
  for (const requiredTool of [
    'list-events',
    'create-event',
    'update-event',
    'delete-event',
    'find-available-slots',
    'search-events',
  ]) {
    assert.ok(names.includes(requiredTool), `missing tool ${requiredTool}`);
  }

  const searchTool = list1.tools.find((t) => t.name === 'search-events');
  const searchProps = searchTool.inputSchema.properties;
  assert.ok('maxResults' in searchProps, 'search-events missing maxResults');
  assert.ok(!('fields' in searchProps), 'search-events should not have fields');
  assert.ok(!('privateExtendedProperty' in searchProps), 'search-events should not have privateExtendedProperty');
  assert.ok(!('sharedExtendedProperty' in searchProps), 'search-events should not have sharedExtendedProperty');
  for (const req of ['dentist_id', 'calendarId', 'query', 'timeMin', 'timeMax']) {
    assert.ok(searchTool.inputSchema.required.includes(req), `search-events missing required ${req}`);
  }

  const findTool = list1.tools.find((t) => t.name === 'find-available-slots');
  const findProps = Object.keys(findTool.inputSchema.properties);
  for (const p of ['dentist_id', 'target_time', 'treatment_id', 'duration_minutes', 'buffer_minutes', 'search_days']) {
    assert.ok(findProps.includes(p), `find-available-slots missing prop ${p}`);
  }
  for (const req of ['dentist_id', 'target_time']) {
    assert.ok(findTool.inputSchema.required.includes(req), `find-available-slots missing required ${req}`);
  }

  // Before/After char & estimated token report (chars / 4)
  const searchSchemaAfter = JSON.stringify(searchTool).length;
  const findSchemaAfter = JSON.stringify(findTool).length;

  const oldFindSlots62 = JSON.stringify({
    status: 'success',
    calendar_id: 'primary',
    timezone: 'America/Bahia',
    duration_used: 30,
    slots_found: 62,
    available_slots: Array.from({ length: 62 }, (_, i) => {
      const start = new Date(Date.UTC(2026, 11, 14, 12, i * 15));
      const end = new Date(start.getTime() + 30 * 60 * 1000);
      const bookingEnd = new Date(end.getTime() - 60 * 1000);
      return {
        start: start.toISOString(),
        end: end.toISOString(),
        booking_end: bookingEnd.toISOString(),
        display_text: 'Monday Dec 14 09:00',
      };
    }),
  }).length;
  const newFindSlots = findResText.length;

  const oldSearch10 = JSON.stringify({
    events: richEvents25.slice(0, 10).map((e) => convertGoogleEventToStructured(e, 'primary', 'default')),
    totalCount: 10,
  }).length;
  const newSearch10 = defaultSearchRes.content[0].text.length;

  const rows = [
    ['search-events schema', BASELINE.searchEventsSchemaChars, searchSchemaAfter],
    ['find-available-slots schema', BASELINE.findAvailableSlotsSchemaChars, findSchemaAfter],
    ['2-tool schemas combined', BASELINE.searchEventsSchemaChars + BASELINE.findAvailableSlotsSchemaChars, searchSchemaAfter + findSchemaAfter],
    ['find-available-slots (62 slots)', oldFindSlots62, newFindSlots],
    ['search-events (10 events)', oldSearch10, newSearch10],
  ];

  console.log('\nPASS: all smoke-test assertions succeeded.\n');
  console.log('Before/After (chars, ~est tokens = ceil(chars/4)):');
  for (const [label, before, after] of rows) {
    const pct = (((after - before) / before) * 100).toFixed(1);
    console.log(`  ${label.padEnd(32)} ${String(before).padStart(5)} (~${estTokens(before)} tok) -> ${String(after).padStart(4)} (~${estTokens(after)} tok)  [${pct}%]`);
  }
} finally {
  rmSync(bundlePath, { force: true });
}
