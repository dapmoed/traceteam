/** Import of the Russian production calendar from a local XMLCalendar JSON file (T24, §6). */
import type { DateOnly, DayKind, ImportedDay, Workspace } from '../domain/model';
import { weekdayIndex } from '../domain/model';

/** Official Russian public holiday names used by the import (verifiable reference). */
export const RU_HOLIDAY_NAMES: readonly string[] = [
  'Новогодние каникулы',
  'Рождество Христово',
  'День защитника Отечества',
  'Международный женский день',
  'День Победы',
  'День России',
  'День народного единства',
];

const HOLIDAY_ALIASES: Record<string, string> = {
  'новогодние каникулы': 'Новогодние каникулы',
  'рождество христово': 'Рождество Христово',
  'рождество христово (рождественские каникулы)': 'Рождество Христово',
  'день защитника отечества': 'День защитника Отечества',
  'международный женский день': 'Международный женский день',
  'день победы': 'День Победы',
  'день россии': 'День России',
  'день народного единства': 'День народного единства',
};

/** Canonical holiday name or null for an unknown name. */
export function holidayName(value: string | null | undefined): string | null {
  if (!value) return null;
  const key = value.trim().toLowerCase();
  if (HOLIDAY_ALIASES[key]) return HOLIDAY_ALIASES[key];
  if (RU_HOLIDAY_NAMES.some((name) => name.toLowerCase() === key)) {
    return RU_HOLIDAY_NAMES.find((name) => name.toLowerCase() === key)!;
  }
  return null;
}

/** True when the name belongs to the official holiday reference. */
export function isKnownHolidayName(value: string | null | undefined): boolean {
  return holidayName(value) !== null;
}

export interface CalendarDayInput {
  day: number;
  weekday?: string;
  isWorking?: boolean;
  isDayOff?: boolean;
  isShortened?: boolean;
  holiday?: { name?: string; description?: string } | null;
  transfer?: { name?: string; description?: string } | null;
}

export interface CalendarMonthInput {
  month: number;
  days?: CalendarDayInput[];
}

export interface XmlCalendarInput {
  year?: number;
  lang?: string;
  country?: string;
  version?: string;
  months?: CalendarMonthInput[];
}

/** Markers shown in the preview and in the calendar header. */
export const DAY_MARKERS: Record<DayKind, string> = {
  workday: '',
  weekend: 'выходной',
  holiday: 'праздник',
  short: '*',
  working_weekend: 'рабочий выходной',
};

export const TRANSFERRED_MARKER = '+';

export interface CalendarChange {
  day: DateOnly;
  kind: DayKind;
  minutes: number;
  label: string | null;
  marker: string;
  /** Working calendar value before the import, null when the day was a usual weekday. */
  previous: { kind: DayKind; minutes: number; label: string | null } | null;
  /** Manual corrections are never overwritten by the import. */
  manual: boolean;
}

export interface CalendarPreview {
  ok: boolean;
  year: number;
  region: string;
  /** The file has no country: the region has to be confirmed before applying. */
  regionConfirmed: boolean;
  issues: string[];
  days: ImportedDay[];
  changes: CalendarChange[];
  summary: {
    holidays: number;
    daysOff: number;
    shortened: number;
    workingSaturdays: number;
    total: number;
  };
}

export interface PreviewOptions {
  /** Standard length of a working day in minutes. */
  standardMinutes?: number;
  /** Shortened day length: standard minus one hour by default (§6). */
  shortByMinutes?: number;
  source?: string;
}

const DEFAULT_STANDARD_MINUTES = 480;
const DEFAULT_SHORT_BY = 60;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function parseInput(bytes: string | Uint8Array): { value: XmlCalendarInput | null; error: string | null } {
  let text: string;
  if (typeof bytes === 'string') {
    text = bytes;
  } else {
    try {
      text = new TextDecoder('utf-8').decode(bytes);
    } catch {
      return { value: null, error: 'Файл прочитан в неподдерживаемой кодировке' };
    }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object') return { value: null, error: 'Неизвестный формат календаря' };
    const value = parsed as XmlCalendarInput;
    if (!Array.isArray(value.months) || value.months.length === 0) {
      return { value: null, error: 'Неизвестный формат календаря: нет списка месяцев' };
    }
    return { value, error: null };
  } catch {
    return { value: null, error: 'Неизвестный формат календаря: ожидается JSON XMLCalendar' };
  }
}

/**
 * Preview of the calendar import. The function never changes the workspace:
 * it only reads the file and compares the result with the current calendar.
 */
export function previewCalendar(
  bytes: string | Uint8Array,
  year: number,
  region: string,
  workspace?: Workspace | null,
  options: PreviewOptions = {},
): CalendarPreview {
  const standardMinutes = options.standardMinutes ?? DEFAULT_STANDARD_MINUTES;
  const shortBy = options.shortByMinutes ?? DEFAULT_SHORT_BY;
  const source = options.source ?? 'xmlcalendar.ru';
  const issues: string[] = [];
  const { value, error } = parseInput(bytes);
  if (!value) {
    return {
      ok: false,
      year,
      region,
      regionConfirmed: false,
      issues: [error ?? 'Неизвестный формат календаря'],
      days: [],
      changes: [],
      summary: { holidays: 0, daysOff: 0, shortened: 0, workingSaturdays: 0, total: 0 },
    };
  }

  const fileYear = typeof value.year === 'number' ? value.year : null;
  const fileCountry = typeof value.country === 'string' ? value.country.trim().toLowerCase() : '';
  const regionConfirmed = fileCountry !== '' && fileCountry === region.trim().toLowerCase();
  if (fileCountry === '') {
    issues.push('В файле не указан регион: подтвердите, что это календарь России');
  } else if (!regionConfirmed) {
    issues.push(`Регион файла «${fileCountry}» не совпадает с «${region}»`);
  }
  if (fileYear !== null && fileYear !== year) {
    issues.push(`Год файла ${fileYear} не совпадает с выбранным ${year}`);
  }

  const months = value.months ?? [];
  const seenMonths = new Set<number>();
  const dayEntries: Array<{ day: DateOnly; input: CalendarDayInput }> = [];
  for (const month of months) {
    if (typeof month.month !== 'number' || month.month < 1 || month.month > 12) {
      issues.push(`Неизвестный месяц ${String(month.month)}`);
      continue;
    }
    if (seenMonths.has(month.month)) {
      issues.push(`Месяц ${month.month} повторяется`);
      continue;
    }
    seenMonths.add(month.month);
    const days = Array.isArray(month.days) ? month.days : [];
    for (const day of days) {
      const number = typeof day.day === 'number' ? day.day : Number.NaN;
      const limit = daysInMonth(year, month.month);
      if (!Number.isInteger(number) || number < 1 || number > limit) {
        issues.push(`Недопустимое число дня: ${month.month}.${String(day.day)}`);
        continue;
      }
      dayEntries.push({ day: `${year}-${pad(month.month)}-${pad(number)}`, input: day });
    }
  }
  const complete = seenMonths.size === 12 && dayEntries.length >= 365;
  if (!complete && issues.length === 0) {
    issues.push('Год неполный: рабочие субботы определить нельзя');
  }

  const days: ImportedDay[] = [];
  const summary = { holidays: 0, daysOff: 0, shortened: 0, workingSaturdays: 0, total: 0 };
  const dayOffDays = new Set<string>();

  for (const entry of dayEntries) {
    const input = entry.input;
    const holiday = input.holiday ?? null;
    const transfer = input.transfer ?? null;
    const isDayOff = input.isDayOff === true;
    const isShortened = input.isShortened === true;
    const isWorking = input.isWorking === true;
    let kind: DayKind;
    let minutes = 0;
    let label: string | null = null;
    if (isDayOff) {
      kind = 'weekend';
      const name = holidayName(holiday?.name) ?? (holiday?.name ?? null);
      if (name) {
        kind = 'holiday';
        label = name;
        summary.holidays += 1;
      } else if (transfer) {
        label = 'Перенесённый выходной';
      }
      dayOffDays.add(entry.day);
      summary.daysOff += 1;
    } else if (isShortened) {
      kind = 'short';
      minutes = Math.max(0, standardMinutes - shortBy);
      label = 'Сокращённый рабочий день';
      summary.shortened += 1;
    } else if (isWorking) {
      kind = 'workday';
      minutes = standardMinutes;
      if (weekdayIndex(entry.day) === 5) {
        kind = 'working_weekend';
        summary.workingSaturdays += 1;
      }
    } else {
      kind = 'weekend';
      dayOffDays.add(entry.day);
      summary.daysOff += 1;
    }
    if (transfer && kind === 'weekend') label = label ?? 'Перенесённый выходной';
    days.push({
      day: entry.day,
      kind,
      minutes,
      label,
      year,
      source,
    });
  }

  // A complete verified year makes every Saturday that is not a day off a working day.
  if (complete) {
    for (const entry of dayEntries) {
      if (weekdayIndex(entry.day) !== 5) continue;
      if (dayOffDays.has(entry.day)) continue;
      const existing = days.find((d) => d.day === entry.day);
      if (existing) {
        existing.kind = 'working_weekend';
        existing.minutes = standardMinutes;
        summary.workingSaturdays += 1;
      }
    }
  }
  summary.total = days.length;

  // Compare with the working calendar; manual corrections keep their priority.
  const changes: CalendarChange[] = [];
  const cal = workspace?.calendar;
  for (const day of days) {
    const override = cal?.overrides?.[day.day] ?? null;
    const previousImport = cal?.imports?.[day.day] ?? null;
    const manual = override !== null;
    const previous = override
      ? { kind: override.kind, minutes: override.minutes, label: override.label }
      : previousImport
        ? { kind: previousImport.kind, minutes: previousImport.minutes, label: previousImport.label }
        : null;
    const marker = day.kind === 'short' ? DAY_MARKERS.short : day.kind === 'holiday' && day.label?.startsWith('Перенесённый') ? TRANSFERRED_MARKER : DAY_MARKERS[day.kind];
    changes.push({
      day: day.day,
      kind: day.kind,
      minutes: day.minutes,
      label: day.label,
      marker,
      previous,
      manual,
    });
  }

  return {
    ok: issues.length === 0 || (regionConfirmed && fileYear === year && complete),
    year,
    region,
    regionConfirmed,
    issues,
    days,
    changes,
    summary,
  };
}

/** Import days to write: manual corrections are skipped, the import layer is replaced. */
export function importWrites(preview: CalendarPreview, importId: string): Array<{ day: DateOnly; data: Record<string, unknown> }> {
  return preview.days
    .filter((day) => !preview.changes.find((c) => c.day === day.day)?.manual)
    .map((day) => ({
      day: day.day,
      data: {
        day: day.day,
        layer: 'import',
        kind: day.kind,
        minutes: day.minutes,
        label: day.label,
        year: day.year,
        source: day.source,
        importId,
        importDay: day.day,
      },
    }));
}
