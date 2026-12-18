// datetime-local carries wall time with no offset. Check the local round trip
// before sending UTC, including nonexistent hours at the start of DST.
export function localTimeValue(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function parseSlot(input: string, now: number) {
  const slot = new Date(input);
  if (!Number.isFinite(slot.getTime()) || localTimeValue(slot) !== input)
    throw new Error('Choose a valid local date and time.');
  if (slot.getTime() < now + 5 * 60000 || slot.getTime() > now + 30 * 86400000)
    throw new Error('Choose a time between 5 minutes and 30 days from now.');
  return slot.toISOString();
}

export const duration = 30 * 60000;

export function calendarFile(planId: string, start: string, origin: string) {
  const stamp = (date: Date) => date.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  // Keep member names and the private topic out of shared calendars.
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BeyondPeer//Chat plans//EN',
    'BEGIN:VEVENT',
    'UID:' + planId + '@beyondpeer',
    'DTSTAMP:' + stamp(new Date()),
    'DTSTART:' + stamp(new Date(start)),
    'DTEND:' + stamp(new Date(Date.parse(start) + duration)),
    'SUMMARY:BeyondPeer chat',
    'URL:' + origin + '/plans?view=upcoming',
    'BEGIN:VALARM',
    'TRIGGER:-PT10M',
    'ACTION:DISPLAY',
    'DESCRIPTION:BeyondPeer chat starts in 10 minutes',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
