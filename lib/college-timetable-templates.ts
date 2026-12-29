import { createId } from "./id";
import type { StudentAcademicProfile } from "./svce-timetable";
import type { Subject, TimetableEntry } from "./types";
import rawTemplates from "./college-timetable-data.json";

export type TemplateBreak = { afterHour: number; label: "Lunch" | "Break" };
type Template = {
  subjects: Record<string, string>;
  batches: string[][][];
  breaks: TemplateBreak[];
  dayBreaks?: Record<number, TemplateBreak[]>;
  warnings: string[];
};
const templates = rawTemplates as unknown as Record<string, Template>;

export function findCollegeTemplate(profile?: StudentAcademicProfile | null): Template | undefined {
  if (!profile || profile.academicYearCode !== "2026" || profile.sectionCode === "PG" || profile.departmentCode === "mar") return;
  const year = ["1st", "2nd", "3rd", "4th"][profile.studyYear - 1];
  if (!year) return;
  const key = `${profile.departmentCode}_2026_${year}_year_${profile.semester % 2 ? "odd" : "even"}`;
  return templates[profile.sectionCode === "none" ? key : `${key}_${profile.sectionCode}`];
}

export function createTemplateWorkspace(semesterId: string, profile?: StudentAcademicProfile | null): { subjects: Subject[]; timetable: TimetableEntry[] } {
  const template = findCollegeTemplate(profile);
  const batch = profile?.batchNumber;
  if (!template || !batch) return { subjects: [], timetable: [] };
  const schedule = template.batches[batch - 1];
  const used = new Set(schedule.flat().filter(Boolean));
  const includeLegend = template.warnings.some(warning => /select electives|select your elective|no weekly period schedule/i.test(warning));
  const subjects: Subject[] = Object.entries(template.subjects).filter(([code]) => used.has(code) || includeLegend).map(([code, name]) => ({
    id: createId(), semesterId, code, name: name.slice(0, 80),
    requiredAttendance: 75, archived: false,
    attendanceApplicable: !/^(?:LIB(?:RARY)?|SEM(?:INAR)?|SL|SS|TT|SPORTS?|SELF LEARNING|LUNCH|BREAK)$/i.test(code),
    subjectType: /theory.*practi|thoery.*practi/i.test(name) ? "theory-practices" : /lab(?:oratory)?\b/i.test(name) ? "laboratory" : "theory",
    internalMarks: {},
  }));
  const ids = new Map(subjects.map(subject => [subject.code, subject.id]));
  const timetable: TimetableEntry[] = schedule.flatMap((day, weekday) => day.flatMap((code, hour) => {
    const subjectId = ids.get(code);
    return subjectId ? [{ semesterId, weekday: weekday + 1, hour: hour + 1, subjectId }] : [];
  }));
  return { subjects, timetable };
}
