import { afterEach, describe, expect, it, vi } from 'vitest';
import * as backend from './backend';
import * as times from './schedule-times';
import {
  ownTimeZone,
  timeZoneFromText,
  timeZoneLabel,
  timeZoneNames,
  zoneNote,
} from './time-zones';

const { validTimezone } = times;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('time zone search', () => {
  it('reads back every label it shows', () => {
    for (const zone of ['local', 'utc', '+02:00', '-03:30', ...timeZoneNames()]) {
      expect(timeZoneFromText(timeZoneLabel(zone)), zone).toBe(zone);
      expect(validTimezone(zone), zone).toBe(true);
    }
  });

  it('takes a city, any letter case, older names and offsets', () => {
    expect(timeZoneFromText(' brussels ')).toBe('Europe/Brussels');
    expect(timeZoneFromText('EUROPE/BRUSSELS')).toBe('Europe/Brussels');
    expect(timeZoneFromText('Los Angeles')).toBe('America/Los_Angeles');
    expect(timeZoneFromText('US/Pacific')).toBe('US/Pacific');
    expect(timeZoneFromText('utc +5:30')).toBe('+05:30');
    expect(timeZoneFromText('UTC')).toBe('utc');
  });

  it('refuses what is not a zone', () => {
    for (const text of ['', 'Bru', 'Atlantis', 'Mars/Olympus', '+24:00', 'EST'])
      expect(timeZoneFromText(text), text).toBeUndefined();
  });

  it('does not name the zone of a computer that is somewhere else', () => {
    vi.spyOn(backend, 'pairedBrowser').mockReturnValue({} as backend.PairedBrowser);
    expect(timeZoneLabel('local')).toBe('The computer’s time zone');
    expect(timeZoneFromText('The computer’s time zone')).toBe('local');
  });

  it('keeps the times of a paired browser in the zone of that browser', () => {
    const daily = { kind: 'daily' };
    expect(ownTimeZone()).toBe('local');
    expect(zoneNote(daily, 'local')).toBe('');
    expect(zoneNote(daily, 'Asia/Tokyo')).toBe(' (Asia/Tokyo)');
    vi.spyOn(backend, 'pairedBrowser').mockReturnValue({} as backend.PairedBrowser);
    const zone = vi.spyOn(times, 'computerTimeZone').mockReturnValue('Asia/Tokyo');
    expect(ownTimeZone()).toBe('Asia/Tokyo');
    expect(zoneNote(daily, 'Asia/Tokyo')).toBe('');
    expect(zoneNote(daily, 'local')).toBe(' (The computer’s time zone)');
    // A single date is shown in the time of the person who reads it.
    expect(zoneNote({ kind: 'oneTime' }, 'local')).toBe('');
    zone.mockReturnValue('Not/AZone');
    expect(ownTimeZone()).toBe('local');
  });

  it('still offers this computer in a browser without the zone list', () => {
    vi.spyOn(Intl, 'supportedValuesOf').mockImplementation(() => {
      throw new RangeError('unknown key');
    });
    expect(timeZoneNames().length).toBeLessThanOrEqual(1);
    expect(timeZoneFromText('Europe/Brussels')).toBe('Europe/Brussels');
  });
});
