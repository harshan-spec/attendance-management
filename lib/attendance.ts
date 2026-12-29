import type {
  AttendanceHealth,
  AttendanceRecord,
  AttendanceTotals,
  TimetableEntry,
} from "@/lib/types";

export function getTotals(records: AttendanceRecord[]): AttendanceTotals {
  const attended = records.reduce((sum, record) => sum + record.attended, 0);
  const conducted = records.reduce((sum, record) => sum + record.periods, 0);
  return {
    attended,
    conducted,
    percentage: conducted === 0 ? null : (attended / conducted) * 100,
  };
}

export function getHealth(
  percentage: number | null,
  target: number,
): AttendanceHealth {
  if (percentage === null) return "empty";
  if (percentage < target) return "critical";
  if (percentage < Math.min(100, target + 5)) return "watch";
  return "safe";
}

export function getRecordStatus(
  record: AttendanceRecord,
): "present" | "absent" | "partial" {
  if (record.attended === 0) return "absent";
  if (record.attended === record.periods) return "present";
  return "partial";
}

export function formatPercentage(value: number | null, digits = 2): string {
  return value === null ? "—" : `${value.toFixed(digits)}%`;
}

export function formatDay(dateString: string): string {
  const date = localDate(dateString);
  return new Intl.DateTimeFormat("en", { weekday: "long" }).format(date);
}

export function formatDate(dateString: string, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en", options ?? {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(localDate(dateString));
}

export function localDate(dateString: string): Date {
  const [year, month, day] = dateString.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

export function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function afterAttending(
  totals: AttendanceTotals,
  futureClasses: number,
): number | null {
  if (totals.conducted + futureClasses === 0) return null;
  return ((totals.attended + futureClasses) / (totals.conducted + futureClasses)) * 100;
}

export function afterMissing(
  totals: AttendanceTotals,
  futureClasses: number,
): number | null {
  if (totals.conducted + futureClasses === 0) return null;
  return (totals.attended / (totals.conducted + futureClasses)) * 100;
}

export function classesNeeded(
  totals: AttendanceTotals,
  targetPercent: number,
): number | null {
  if (targetPercent > 100) return null;
  const target = targetPercent / 100;
  if (target <= 0 || (totals.percentage !== null && totals.percentage >= targetPercent)) return 0;
  if (target >= 1) return totals.conducted === 0 ? 1 : null;
  const needed = Math.max(0, Math.ceil((target * totals.conducted - totals.attended) / (1 - target) - 1e-10));
  let answer = needed;
  while ((totals.attended + answer) / Math.max(1, totals.conducted + answer) + 1e-10 < target) {
    answer += 1;
  }
  while (answer > 0 && (totals.attended + answer - 1) / Math.max(1, totals.conducted + answer - 1) + 1e-10 >= target) {
    answer -= 1;
  }
  return answer;
}

export function classesToAttendWithinUpcoming(
  totals: AttendanceTotals,
  targetPercent: number,
  upcomingClasses: number,
): number | null {
  if (targetPercent > 100) return null;
  if (upcomingClasses <= 0 && totals.conducted === 0) return null;
  const target = targetPercent / 100;
  const required = target * (totals.conducted + upcomingClasses) - totals.attended;
  return Math.max(0, Math.ceil(required - 1e-10));
}

export function classesThatCanBeMissed(
  totals: AttendanceTotals,
  targetPercent: number,
): number | null {
  if (targetPercent <= 0) return null;
  if (totals.percentage === null || totals.percentage < targetPercent) return 0;
  const target = targetPercent / 100;
  if (target >= 1) return totals.attended === totals.conducted ? 0 : 0;
  const answer = Math.max(0, Math.floor(totals.attended / target - totals.conducted + 1e-10));
  return answer;
}

export function getSubjectTotals(
  records: AttendanceRecord[],
  subjectId: string,
): AttendanceTotals {
  return getTotals(records.filter((record) => record.subjectId === subjectId));
}

/** Schedule and records must belong to the active attendance-applicable subjects. */
export function getDateProjection(
  today: string,
  selectedDates: string[],
  schedule: TimetableEntry[],
  records: AttendanceRecord[],
) {
  const dates = [...new Set(selectedDates.filter(date => date >= today))].sort();
  const lastDate = dates.at(-1);
  const weeklyCounts = new Map<number, Map<string, number>>();
  for (const entry of schedule) {
    const weekdayCounts = weeklyCounts.get(entry.weekday) ?? new Map<string, number>();
    weekdayCounts.set(entry.subjectId, (weekdayCounts.get(entry.subjectId) ?? 0) + 1);
    weeklyCounts.set(entry.weekday, weekdayCounts);
  }
  const recordedByDate = new Map<string, Map<string, number>>();
  for (const record of records) {
    if (!lastDate || record.date < today || record.date > lastDate) continue;
    const dateCounts = recordedByDate.get(record.date) ?? new Map<string, number>();
    dateCounts.set(record.subjectId, (dateCounts.get(record.subjectId) ?? 0) + record.periods);
    recordedByDate.set(record.date, dateCounts);
  }
  const days = dates.map(date => {
    const counts = new Map(weeklyCounts.get(localDate(date).getDay()));
    const recorded = recordedByDate.get(date);
    const scheduled = [...counts.values()].reduce((total, count) => total + count, 0);
    for (const [subjectId, count] of counts) {
      counts.set(subjectId, Math.max(0, count - (recorded?.get(subjectId) ?? 0)));
    }
    return { date, counts, scheduled, remaining: [...counts.values()].reduce((total, count) => total + count, 0) };
  });
  const selectedPeriods = new Map<string, number>();
  for (const day of days) {
    for (const [subjectId, periods] of day.counts) selectedPeriods.set(subjectId, (selectedPeriods.get(subjectId) ?? 0) + periods);
  }
  const otherPeriods = new Map<string, number>();
  if (lastDate) {
    // Count recurring weekdays by complete weeks and the remaining days.
    // This also keeps long-range plans fast without iterating over every date.
    const dayCount = Math.round((Date.parse(lastDate) - Date.parse(today)) / 86_400_000) + 1;
    const fullWeeks = Math.floor(dayCount / 7);
    const remainder = dayCount % 7;
    const firstWeekday = localDate(today).getDay();
    for (const [weekday, counts] of weeklyCounts) {
      const occurrences = fullWeeks + ((weekday - firstWeekday + 7) % 7 < remainder ? 1 : 0);
      for (const [subjectId, periods] of counts) {
        otherPeriods.set(subjectId, (otherPeriods.get(subjectId) ?? 0) + periods * occurrences);
      }
    }
    for (const [date, counts] of recordedByDate) {
      const scheduled = weeklyCounts.get(localDate(date).getDay());
      for (const [subjectId, count] of counts) {
        const alreadyCounted = Math.min(count, scheduled?.get(subjectId) ?? 0);
        otherPeriods.set(subjectId, (otherPeriods.get(subjectId) ?? 0) - alreadyCounted);
      }
    }
    for (const [subjectId, periods] of selectedPeriods) {
      otherPeriods.set(subjectId, Math.max(0, (otherPeriods.get(subjectId) ?? 0) - periods));
    }
  }
  return { days, selectedPeriods, otherPeriods };
}

export function projectSubjectDates(totals: AttendanceTotals, selected: number, other: number) {
  const conducted = totals.conducted + selected + other;
  return {
    attend: afterAttending(totals, selected),
    miss: afterMissing(totals, selected),
    attendOtherDays: conducted ? (totals.attended + other) / conducted * 100 : null,
  };
}
