/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarFile, duration, localTimeValue, parseSlot } from '../src/utils/planTime.ts';

process.env.BACKEND_URL = 'https://example.test';
const { setAccessToken } = await import('../src/services/authApi.ts');
const { plans } = await import('../src/services/plans.ts');
const { joinMatchingQueue } = await import('../src/services/matchingService.ts');

test('scheduled times round-trip local wall time and respect both booking boundaries', () => {
  const now = Date.parse('2027-01-10T08:00:00Z');
  const value = (minutes: number) => localTimeValue(new Date(now + minutes * 60000));
  assert.equal(parseSlot(value(5), now), '2027-01-10T08:05:00.000Z');
  assert.equal(parseSlot(value(30 * 1440), now), '2027-02-09T08:00:00.000Z');
  assert.throws(() => parseSlot(value(4), now));
  assert.throws(() => parseSlot(value(30 * 1440 + 1), now));
  assert.throws(() => parseSlot('2027-02-30T08:30', now), /valid local/);
  assert.throws(() => parseSlot('', now), /valid local/);
});

test('a skipped local hour during daylight saving is rejected', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    assert.throws(() => parseSlot('2027-03-14T02:30', Date.parse('2027-03-13T08:00Z')), /valid local/);
    assert.equal(
      parseSlot('2027-03-14T03:30', Date.parse('2027-03-13T08:00Z')),
      '2027-03-14T07:30:00.000Z'
    );
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('calendar export uses UTC, crosses midnight and points to the private inbox', () => {
  const file = calendarFile('example', '2027-01-11T05:15:00+05:30', 'https://example.test');
  assert.equal(duration, 30 * 60000);
  assert.ok(file.includes('DTSTART:20270110T234500Z\r\nDTEND:20270111T001500Z'));
  assert.ok(file.includes('URL:https://example.test/plans?view=upcoming\r\n'));
  assert.ok(file.includes('TRIGGER:-PT10M'));
  assert.ok(file.endsWith('END:VCALENDAR\r\n'));
});

test('recommendations keep the topic out of URLs and random matching omits goals', async () => {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 600 })).toString('base64url');
  setAccessToken('header.' + payload + '.signature');
  const original = globalThis.fetch;
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(options?.method, 'POST');
      calls.push({ url: String(url), body: JSON.parse(String(options?.body)) });
      return Response.json([]);
    };
    await plans.suggest('study', 'My private topic', 'peer', new AbortController().signal);
    await joinMatchingQueue('interest', { goal: 'study' });
    await joinMatchingQueue('random', { goal: 'study' });
    assert.deepEqual(calls[0], {
      url: 'https://example.test/api/v1/plans/suggestions',
      body: { goal: 'study', topic: 'My private topic', peer_id: 'peer' },
    });
    assert.equal(calls[1].body.goal, 'study');
    assert.equal('goal' in calls[2].body, false);
    globalThis.fetch = async () =>
      Response.json({ detail: 'This invitation has expired.' }, { status: 409 });
    await assert.rejects(plans.respond('id', 'accept'), /expired/);
  } finally {
    setAccessToken(null);
    globalThis.fetch = original;
  }
});
