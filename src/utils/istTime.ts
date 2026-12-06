export const IST_OFFSET_MS = 330 * 60 * 1000;

export interface IstNowParts {
  year: number;
  month: number;
  day: number;
  hours24: number;
  minutes: number;
  dayOfWeek: number;
  isoDate: string;
  totalMinutes: number;
  timeLabel: string;
}

export function getIstNowParts(referenceDate: Date = new Date()): IstNowParts {
  const shifted = new Date(referenceDate.getTime() + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hours24 = shifted.getUTCHours();
  const minutes = shifted.getUTCMinutes();
  const dayOfWeek = shifted.getUTCDay();
  const isoDate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const totalMinutes = hours24 * 60 + minutes;
  const meridiem = hours24 >= 12 ? "PM" : "AM";
  const hr12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const timeLabel = `${String(hr12).padStart(2, "0")}:${String(minutes).padStart(2, "0")} ${meridiem}`;
  return {
    year,
    month,
    day,
    hours24,
    minutes,
    dayOfWeek,
    isoDate,
    totalMinutes,
    timeLabel,
  };
}

export function getIstDateOffset(
  daysFromToday: number,
  referenceDate: Date = new Date(),
): string {
  const shifted = new Date(referenceDate.getTime() + IST_OFFSET_MS);
  shifted.setUTCDate(shifted.getUTCDate() + daysFromToday);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function formatIstDateReadable(
  dateIso: string,
  referenceDate: Date = new Date(),
): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso.trim());
  if (!m) return dateIso;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  const formatted = dt.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  void referenceDate;
  return formatted;
}

export function parseSlotTime24h(
  timeStr: string,
): { hours24: number; minutes: number; totalMinutes: number } | null {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(timeStr.trim());
  if (!m) return null;
  let hours24 = Number(m[1]);
  const minutes = Number(m[2]);
  if (!Number.isFinite(hours24) || !Number.isFinite(minutes) || minutes < 0 || minutes > 59) {
    return null;
  }
  const meridiem = m[3]?.toUpperCase();
  if (meridiem === "PM" && hours24 < 12) hours24 += 12;
  if (meridiem === "AM" && hours24 === 12) hours24 = 0;
  if (hours24 < 0 || hours24 > 23) return null;
  return { hours24, minutes, totalMinutes: hours24 * 60 + minutes };
}

export function isSlotInPastIst(
  dateStr: string,
  timeStr?: string,
  referenceDate: Date = new Date(),
): boolean {
  const cleanDate = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return true;
  const nowParts = getIstNowParts(referenceDate);
  if (cleanDate < nowParts.isoDate) return true;
  if (cleanDate > nowParts.isoDate) return false;
  if (!timeStr) return false;
  const parsed = parseSlotTime24h(timeStr);
  if (!parsed) return false;
  return parsed.totalMinutes <= nowParts.totalMinutes;
}

const MONTH_INDEX_BY_NAME: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function parseRequestedDateAndPeriodIst(
  text: string,
  referenceDate: Date = new Date(),
): {
  date?: string;
  period?: "Morning" | "Afternoon" | "Evening";
} {
  const lower = text.trim().toLowerCase();
  if (!lower) return {};

  let period: "Morning" | "Afternoon" | "Evening" | undefined;
  if (/morning|ఉదయం|सुबह/i.test(lower)) {
    period = "Morning";
  } else if (/afternoon|మధ్యాహ్నం|दोपहर/i.test(lower)) {
    period = "Afternoon";
  } else if (/evening|సాయంత్రం|शाम/i.test(lower)) {
    period = "Evening";
  }

  let date: string | undefined;
  const isoMatch = lower.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    date = isoMatch[1];
  } else if (/day\s+after\s+tomorrow|ఎల్లుండి|परसों/i.test(lower)) {
    date = getIstDateOffset(2, referenceDate);
  } else if (/\btomorrow\b|రేపు|कल/i.test(lower)) {
    date = getIstDateOffset(1, referenceDate);
  } else if (/\btoday\b|ఈరోజు|ఈ రోజు|आज/i.test(lower)) {
    date = getIstDateOffset(0, referenceDate);
  } else {
    const dayMonthMatch = lower.match(
      /\b(\d{1,2})\s+(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)\b/,
    );
    const monthDayMatch = lower.match(
      /\b(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)\s+(\d{1,2})\b/,
    );
    const nowParts = getIstNowParts(referenceDate);
    if (dayMonthMatch || monthDayMatch) {
      const dayNum = Number(dayMonthMatch ? dayMonthMatch[1] : monthDayMatch![2]);
      const monthName = dayMonthMatch ? dayMonthMatch[2] : monthDayMatch![1];
      const monthNum = MONTH_INDEX_BY_NAME[monthName];
      if (monthNum && dayNum >= 1 && dayNum <= 31) {
        date = `${nowParts.year}-${String(monthNum).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
      }
    } else {
      const weekdayPatterns: Array<{ dayIndex: number; pattern: RegExp }> = [
        { dayIndex: 0, pattern: /\b(sun|sunday)\b|ఆదివారం|रविवार/i },
        { dayIndex: 1, pattern: /\b(mon|monday)\b|సోమవారం|सोमवार/i },
        { dayIndex: 2, pattern: /\b(tue|tuesday)\b|మంగళవారం|मंगलवार/i },
        { dayIndex: 3, pattern: /\b(wed|wednesday)\b|బుధవారం|बुधवार/i },
        { dayIndex: 4, pattern: /\b(thu|thursday)\b|గురువారం|गुरुवार/i },
        { dayIndex: 5, pattern: /\b(fri|friday)\b|శుక్రవారం|शुक्रवार/i },
        { dayIndex: 6, pattern: /\b(sat|saturday)\b|శనివారం|शनिवार/i },
      ];
      const matchedWeekday = weekdayPatterns.find((w) => w.pattern.test(lower));
      if (matchedWeekday) {
        const diff = (matchedWeekday.dayIndex - nowParts.dayOfWeek + 7) % 7;
        date = getIstDateOffset(diff, referenceDate);
      }
    }
  }

  return { date, period };
}
