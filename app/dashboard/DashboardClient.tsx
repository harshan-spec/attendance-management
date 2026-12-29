"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useAttendlyAuth } from "@/lib/auth-context";
import { afterAttending, afterMissing, classesNeeded, classesToAttendWithinUpcoming, dateKey, formatDate, formatDay, formatPercentage, getHealth, getRecordStatus, getSubjectTotals, getTotals, localDate } from "@/lib/attendance";
import { createSampleWorkspace } from "@/lib/sample-data";
import type { AttendanceRecord, Semester, Subject, TimetableEntry, WorkspaceData, WorkspaceSettings } from "@/lib/types";
import { getStudyYearLabel, SVCE_FALLBACK_OPTIONS, type CollegeSelectOption, type StudentAcademicProfile, type SvceTimetableOptions } from "@/lib/svce-timetable";
import { findCollegeTemplate, createTemplateWorkspace } from "@/lib/college-timetable-templates";
import { createId } from "@/lib/id";
import { Icon, type IconName } from "@/app/dashboard/Icons";
import { PublicLegalLinks } from "@/app/legal/PublicLegalLinks";
import { FeedbackForm } from "@/app/dashboard/FeedbackForm";
import { calculateInternal, markKeysForType, markLimit, type InternalMarkKey, type SubjectType } from "@/lib/internal-marks";

type ViewKey = "overview" | "subjects" | "attendance" | "calendar" | "timetable" | "internals" | "planner" | "reports" | "semesters" | "settings";
type DialogState =
  | { kind: "attendance"; record?: AttendanceRecord; subjectId?: string; date?: string }
  | { kind: "whole-day-attendance"; date?: string }
  | { kind: "subject"; subject?: Subject }
  | { kind: "semester" }
  | { kind: "delete-record"; record: AttendanceRecord }
  | { kind: "archive-subject"; subject: Subject }
  | { kind: "archive-semester"; semester: Semester }
  | { kind: "delete-account" }
  | null;

type WholeDayUndo = {
  userId: string;
  date: string;
  subjectIds: string[];
  previousRecords: AttendanceRecord[];
  appliedRecords: AttendanceRecord[];
};

type ToastNotice = { id: number; message: string; undoable?: boolean };

const viewMeta: Record<ViewKey, { title: string; subtitle: string; icon: IconName }> = {
  overview: { title: "Overview", subtitle: "A clear picture of where you stand this semester.", icon: "home" },
  subjects: { title: "Your subjects", subtitle: "Keep every subject above its 75% attendance floor.", icon: "book" },
  attendance: { title: "Class history", subtitle: "Every class, with its date, day, periods, and status.", icon: "clock" },
  calendar: { title: "Calendar", subtitle: "Review recorded attendance by date.", icon: "calendar" },
  timetable: { title: "Timetable", subtitle: "Plan class hours each weekday, Monday through Friday.", icon: "book-open" },
  internals: { title: "Internal marks", subtitle: "Enter assessment marks and see the calculated internal score for each subject.", icon: "chart" },
  planner: { title: "Plan ahead", subtitle: "See what future classes could change before they happen.", icon: "target" },
  reports: { title: "Semester report", subtitle: "A subject-by-subject summary you can take with you.", icon: "chart" },
  semesters: { title: "Semesters", subtitle: "Keep current classes and past terms organized.", icon: "layers" },
  settings: { title: "Settings", subtitle: "Set the attendance floors you want to stay above.", icon: "settings" },
};

const navItems: { key: ViewKey; label: string; icon: IconName; mobileHide?: boolean }[] = [
  { key: "overview", label: "Overview", icon: "home" },
  { key: "subjects", label: "Subjects", icon: "book" },
  { key: "attendance", label: "Attendance", icon: "clock" },
  { key: "calendar", label: "Calendar", icon: "calendar" },
  { key: "timetable", label: "Timetable", icon: "book-open", mobileHide: true },
  { key: "internals", label: "Internals", icon: "chart", mobileHide: true },
  { key: "planner", label: "Planner", icon: "target", mobileHide: true },
  { key: "reports", label: "Reports", icon: "chart", mobileHide: true },
  { key: "semesters", label: "Semesters", icon: "layers", mobileHide: true },
  { key: "settings", label: "Settings", icon: "settings", mobileHide: true },
];

function blankWorkspace(academicProfile?: StudentAcademicProfile | null): WorkspaceData {
  const id = createId();
  const templateData = createTemplateWorkspace(id, academicProfile);
  if (academicProfile && templateData.timetable.length) academicProfile = { ...academicProfile, timetableReviewed: false };
  return {
    semesters: [{ id, name: academicProfile ? `Semester ${String(academicProfile.semester).padStart(2, "0")}` : "My first semester", startDate: dateKey(new Date()), endDate: "", archived: false, ...(academicProfile ? { academicProfile } : {}) }],
    activeSemesterId: id,
    ...templateData,
    records: [],
    settings: { overallTarget: 80, defaultSubjectTarget: 75, theme: "dark" },
  };
}

function loadPreviewWorkspace(userId: string): WorkspaceData {
  try {
    const saved = localStorage.getItem(`attendly-workspace:${userId}`);
    if (saved) {
      const parsed = JSON.parse(saved) as WorkspaceData;
      return {
        ...parsed,
        subjects: (Array.isArray(parsed.subjects) ? parsed.subjects : []).map(({ id, semesterId, name, code, requiredAttendance, archived, subjectType, internalMarks, attendanceApplicable }) => ({
          id, semesterId, name, code, requiredAttendance, archived, attendanceApplicable: attendanceApplicable !== false, subjectType: subjectType ?? "theory", internalMarks: internalMarks ?? {},
        })),
        timetable: Array.isArray(parsed.timetable) ? parsed.timetable : [],
      };
    }
  } catch {
    try { localStorage.removeItem(`attendly-workspace:${userId}`); } catch { /* The sample workspace is still usable without browser storage. */ }
  }
  return createSampleWorkspace();
}

function sameAttendanceRecords(left: AttendanceRecord[], right: AttendanceRecord[]) {
  if (left.length !== right.length) return false;
  const recordsById = new Map(right.map((record) => [record.id, record]));
  return left.every((record) => {
    const other = recordsById.get(record.id);
    return Boolean(other && other.subjectId === record.subjectId && other.date === record.date &&
      other.periods === record.periods && other.attended === record.attended && (other.note ?? "") === (record.note ?? ""));
  });
}

export function DashboardClient() {
  const router = useRouter();
  const { user, ready, signOut, enterPreview, deleteAccount: removeAccount } = useAttendlyAuth();
  const userId = user?.id ?? "";
  const userIsPreview = user?.isPreview ?? false;
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [loadedUserId, setLoadedUserId] = useState("");
  const [workspaceError, setWorkspaceError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saveStatus, setSaveStatus] = useState<"local" | "saving" | "saved" | "error">("saved");
  const [view, setView] = useState<ViewKey>("overview");
  const [reportSubjectId, setReportSubjectId] = useState("");
  const [dialog, setDialog] = useState<DialogState>(null);
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveRevisionRef = useRef(0);
  const lastSavedWorkspaceRef = useRef({ userId: "", serialized: "" });
  const toastIdRef = useRef(0);
  const wholeDayUndoRef = useRef<WholeDayUndo | null>(null);

  useEffect(() => {
    saveRevisionRef.current += 1;
  }, [userId]);

  useEffect(() => {
    if (!ready) return;
    if (!user) {
      if (process.env.NODE_ENV === "development" && new URLSearchParams(window.location.search).get("preview") === "1") {
        enterPreview();
        return;
      }
      router.replace("/login");
      return;
    }
    setData(null);
    setLoadedUserId("");
    setWorkspaceError("");
    lastSavedWorkspaceRef.current = { userId: "", serialized: "" };
    if (userIsPreview) {
      setData(loadPreviewWorkspace(user.id));
      setLoadedUserId(user.id);
      setSaveStatus("local");
      return;
    }

    let alive = true;
    fetch("/api/workspace", { cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json() as { workspace?: WorkspaceData | null; error?: string };
        if (!response.ok) throw new Error(payload.error || "Your workspace could not be loaded.");
        if (!alive) return;
        const workspace = payload.workspace?.semesters.length ? payload.workspace : blankWorkspace(user.academicProfile);
        lastSavedWorkspaceRef.current = {
          userId,
          serialized: payload.workspace?.semesters.length ? JSON.stringify(workspace) : "",
        };
        setData(workspace);
        setLoadedUserId(userId);
      })
      .catch((caught: unknown) => {
        if (alive) setWorkspaceError(caught instanceof Error ? caught.message : "Your workspace could not be loaded.");
      });
    return () => { alive = false; };
  }, [ready, userId, userIsPreview, router, loadAttempt, enterPreview]);

  useEffect(() => {
    if (!userId || !data || loadedUserId !== userId || signingOut) return;
    if (userIsPreview) {
      try {
        localStorage.setItem(`attendly-workspace:${userId}`, JSON.stringify(data));
        setSaveStatus("local");
      } catch {
        setSaveStatus("error");
      }
      return;
    }

    const serialized = JSON.stringify(data);
    if (lastSavedWorkspaceRef.current.userId === userId && lastSavedWorkspaceRef.current.serialized === serialized) {
      setSaveStatus("saved");
      return;
    }

    const revision = ++saveRevisionRef.current;
    const timer = window.setTimeout(async () => {
      const persist = async () => {
        if (revision !== saveRevisionRef.current) return;
        setSaveStatus("saving");
        const response = await fetch("/api/workspace", {
          method: "PUT",
          signal: AbortSignal.timeout(15_000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspace: data }),
        });
        if (!response.ok) throw new Error("Could not sync your changes.");
        lastSavedWorkspaceRef.current = { userId, serialized };
        if (revision === saveRevisionRef.current) setSaveStatus("saved");
      };
      saveQueueRef.current = saveQueueRef.current
        .then(persist, persist)
        .catch(() => {
          if (revision === saveRevisionRef.current) setSaveStatus("error");
        });
    }, 450);
    return () => {
      window.clearTimeout(timer);
    };
  }, [userId, userIsPreview, data, loadedUserId, signingOut]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      if (toast.undoable) wholeDayUndoRef.current = null;
      setToast((current) => current?.id === toast.id ? null : current);
    }, toast.undoable ? 15_000 : 3_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setMobileMoreOpen(false);
  }, [view]);

  const activeSemester = data?.semesters.find((semester) => semester.id === data.activeSemesterId && !semester.archived)
    ?? data?.semesters.find((semester) => !semester.archived)
    ?? data?.semesters[0]
    ?? null;
  const semesterSubjects = useMemo(
    () => data?.subjects.filter((subject) => subject.semesterId === activeSemester?.id) ?? [],
    [data?.subjects, activeSemester?.id],
  );
  const attendanceSubjects = semesterSubjects.filter((subject) => subject.attendanceApplicable !== false);
  const currentSubjects = attendanceSubjects.filter((subject) => !subject.archived);
  const selectedReportSubjectId = currentSubjects.some((subject) => subject.id === reportSubjectId) ? reportSubjectId : "";
  const currentSubjectIds = new Set(currentSubjects.map((subject) => subject.id));
  const semesterSubjectIds = new Set(attendanceSubjects.map((subject) => subject.id));
  const activeRecords = (data?.records ?? []).filter((record) => currentSubjectIds.has(record.subjectId));
  const semesterRecords = (data?.records ?? []).filter((record) => semesterSubjectIds.has(record.subjectId));
  const totals = getTotals(activeRecords);
  const missingSubjects = currentSubjects.filter((subject) => {
    const summary = getSubjectTotals(activeRecords, subject.id);
    return summary.percentage !== null && summary.percentage < subject.requiredAttendance;
  });

  function notify(message: string) {
    wholeDayUndoRef.current = null;
    setToast({ id: ++toastIdRef.current, message });
  }
  function notifyUndoable(message: string, action: WholeDayUndo) {
    wholeDayUndoRef.current = action;
    setToast({ id: ++toastIdRef.current, message, undoable: true });
  }
  function updateData(change: (current: WorkspaceData) => WorkspaceData) {
    setData((current) => current ? change(current) : current);
  }
  function retryWorkspaceSave() {
    setData((current) => current ? { ...current } : current);
  }
  function openAttendance(subjectId?: string, date?: string) {
    if (!currentSubjects.length) {
      setDialog({ kind: "subject" });
      notify("Add a subject before logging a class.");
      return;
    }
    setDialog({ kind: "attendance", subjectId, date });
  }
  function openWholeDayAttendance(date?: string) {
    if (activeSemester?.academicProfile?.timetableReviewed === false) {
      setView("timetable");
      notify("Review the imported timetable and save it before marking a whole day.");
      return;
    }
    if (!currentSubjects.length) {
      setDialog({ kind: "subject" });
      notify("Add a subject and fill in your weekly timetable before marking a whole day.");
      return;
    }
    setDialog({ kind: "whole-day-attendance", date });
  }
  function quickLog(subjectId: string, status: "present" | "absent") {
    const subject = currentSubjects.find((entry) => entry.id === subjectId);
    if (!subject) return;
    const today = dateKey(new Date());
    updateData((current) => {
      const matching = current.records.filter((entry) => entry.subjectId === subjectId && entry.date === today);
      const recordedPeriods = matching.reduce((sum, entry) => sum + entry.periods, 0);
      if (recordedPeriods >= 12) {
        return { ...current, records: [...current.records, { id: createId(), subjectId, date: today, periods: 1, attended: status === "present" ? 1 : 0 }] };
      }
      const recordedAttended = matching.reduce((sum, entry) => sum + entry.attended, 0);
      const notes = [...new Set(matching.map((entry) => entry.note?.trim()).filter((note): note is string => Boolean(note)))];
      const note = notes.join(" · ").slice(0, 140);
      const record: AttendanceRecord = {
        id: matching[0]?.id ?? createId(),
        subjectId,
        date: today,
        periods: recordedPeriods + 1,
        attended: recordedAttended + (status === "present" ? 1 : 0),
        ...(note ? { note } : {}),
      };
      const matchingIds = new Set(matching.map((entry) => entry.id));
      return { ...current, records: [...current.records.filter((entry) => !matchingIds.has(entry.id)), record] };
    });
    notify(`${status === "present" ? "Present" : "Absent"} added for ${subject.name} on ${formatDay(today)}. Existing attendance for this date was kept.`);
  }
  function saveAttendance(record: AttendanceRecord) {
    if (!attendanceSubjects.some((subject) => subject.id === record.subjectId)) return;
    updateData((current) => ({
      ...current,
      records: dialog?.kind === "attendance" && dialog.record
        ? current.records.map((entry) => entry.id === record.id ? record : entry)
        : [...current.records, record],
    }));
    setDialog(null);
    notify(dialog?.kind === "attendance" && dialog.record ? "Attendance record updated." : "Attendance recorded for the selected day.");
  }
  function saveWholeDayAttendance(date: string, status: "present" | "absent") {
    if (!data || !activeSemester) return;
    const weekday = localDate(date).getDay();
    const activeSubjectIds = new Set(currentSubjects.map((subject) => subject.id));
    const scheduledHours = new Map<string, Set<number>>();
    for (const entry of data.timetable) {
      if (entry.semesterId !== activeSemester.id || entry.weekday !== weekday || !activeSubjectIds.has(entry.subjectId)) continue;
      const hours = scheduledHours.get(entry.subjectId) ?? new Set<number>();
      hours.add(entry.hour);
      scheduledHours.set(entry.subjectId, hours);
    }
    if (!scheduledHours.size) {
      notify(`No attendance-required periods for ${formatDay(date)}. Check your weekly timetable.`);
      return;
    }
    const scheduledPeriods = new Map([...scheduledHours].map(([subjectId, hours]) => [subjectId, hours.size]));

    const subjectIds = [...scheduledPeriods.keys()];
    const affectedSubjectIds = new Set(subjectIds);
    const previousRecords = data.records.filter((record) => record.date === date && affectedSubjectIds.has(record.subjectId));
    const replacements: AttendanceRecord[] = Array.from(scheduledPeriods, ([subjectId, periods]) => {
      const matches = previousRecords.filter((record) => record.subjectId === subjectId);
      const retainedNotes = [...new Set(matches.map((record) => record.note?.trim()).filter((note): note is string => Boolean(note)))];
      const note = retainedNotes.length ? retainedNotes.join(" · ").slice(0, 140) : matches.length ? undefined : "Whole-day timetable mark";
      return {
        id: matches[0]?.id ?? createId(),
        subjectId,
        date,
        periods,
        attended: status === "present" ? periods : 0,
        ...(note ? { note } : {}),
      };
    });

    updateData((current) => {
      return {
        ...current,
        records: [...current.records.filter((record) => record.date !== date || !affectedSubjectIds.has(record.subjectId)), ...replacements],
      };
    });

    const totalPeriods = [...scheduledPeriods.values()].reduce((sum, periods) => sum + periods, 0);
    notifyUndoable(
      `Marked ${totalPeriods} scheduled ${totalPeriods === 1 ? "period" : "periods"} across ${scheduledPeriods.size} ${scheduledPeriods.size === 1 ? "subject" : "subjects"} ${status} for ${formatDay(date)}, ${formatDate(date)}.`,
      { userId, date, subjectIds, previousRecords, appliedRecords: replacements },
    );
    setDialog(null);
  }
  function undoLastWholeDayAttendance() {
    const action = wholeDayUndoRef.current;
    if (!action || !data || action.userId !== userId) {
      notify("This whole-day mark can no longer be undone.");
      return;
    }

    const subjectIds = new Set(action.subjectIds);
    const currentAffectedRecords = data.records.filter((record) => record.date === action.date && subjectIds.has(record.subjectId));
    if (!sameAttendanceRecords(currentAffectedRecords, action.appliedRecords)) {
      notify("These attendance records have changed, so this mark can no longer be undone.");
      return;
    }

    updateData((current) => ({
      ...current,
      records: [
        ...current.records.filter((record) => record.date !== action.date || !subjectIds.has(record.subjectId)),
        ...action.previousRecords,
      ],
    }));
    notify("Whole-day attendance undone. Syncing your workspace.");
  }
  function saveSubject(subject: Subject) {
    updateData((current) => ({
      ...current,
      subjects: dialog?.kind === "subject" && dialog.subject
        ? current.subjects.map((entry) => entry.id === subject.id ? subject : entry)
        : [...current.subjects, subject],
    }));
    setDialog(null);
    notify(dialog?.kind === "subject" && dialog.subject ? "Subject details saved." : "Subject added to this semester.");
  }
  function updateInternalMark(subjectId: string, key: InternalMarkKey, value: number | null | undefined) {
    updateData((current) => ({ ...current, subjects: current.subjects.map((subject) => {
      if (subject.id !== subjectId) return subject;
      const internalMarks = { ...(subject.internalMarks ?? {}) };
      if (value === undefined) delete internalMarks[key];
      else internalMarks[key] = value;
      return { ...subject, internalMarks };
    }) }));
  }
  function importCollegeTemplate(batchNumber: 1 | 2) {
    if (!activeSemester || !data) return;
    const profile = activeSemester.academicProfile ?? user?.academicProfile;
    if (!profile || data.timetable.some(entry => entry.semesterId === activeSemester.id)) return;
    const academicProfile = { ...profile, batchNumber, timetableReviewed: false };
    const imported = createTemplateWorkspace(activeSemester.id, academicProfile);
    if (!imported.timetable.length && !imported.subjects.length) return;
    const existing = data.subjects.filter(subject => subject.semesterId === activeSemester.id && !subject.archived);
    const replacements = new Map(imported.subjects.map(subject => [subject.id, existing.find(item => item.code && item.code.trim().toUpperCase() === subject.code.trim().toUpperCase())?.id ?? subject.id]));
    updateData(current => ({
      ...current,
      semesters: current.semesters.map(semester => semester.id === activeSemester.id ? { ...semester, academicProfile } : semester),
      subjects: [...current.subjects, ...imported.subjects.filter(subject => replacements.get(subject.id) === subject.id)],
      timetable: [...current.timetable, ...imported.timetable.map(entry => ({ ...entry, subjectId: replacements.get(entry.subjectId) ?? entry.subjectId }))],
    }));
    notify("Timetable imported. Review the subjects and periods before marking attendance.");
  }

  function saveSemester(semester: Semester) {
    const templateData = createTemplateWorkspace(semester.id, semester.academicProfile);
    if (semester.academicProfile && templateData.timetable.length) semester = { ...semester, academicProfile: { ...semester.academicProfile, timetableReviewed: false } };
    updateData((current) => ({ ...current, semesters: [...current.semesters, semester], activeSemesterId: semester.id, subjects: [...current.subjects, ...templateData.subjects], timetable: [...current.timetable, ...templateData.timetable] }));
    setDialog(null);
    setView("timetable");
    notify("Semester created. Review your subjects and timetable.");
  }
  function setActiveSemester(id: string) {
    if (!data?.semesters.some((semester) => semester.id === id && !semester.archived)) return;
    updateData((current) => ({ ...current, activeSemesterId: id }));
  }
  function toggleArchive(subject: Subject) {
    updateData((current) => ({ ...current, subjects: current.subjects.map((entry) => entry.id === subject.id ? { ...entry, archived: !entry.archived } : entry) }));
    setDialog(null);
    notify(subject.archived ? "Subject restored to this semester." : "Subject archived. Its attendance history is preserved.");
  }
  function toggleArchiveSemester(semester: Semester) {
    if (!semester.archived && (data?.semesters.filter((entry) => !entry.archived).length ?? 0) <= 1) {
      setDialog(null);
      notify("Create or restore another semester before archiving the only active semester.");
      return;
    }
    updateData((current) => {
      const archiving = !semester.archived;
      const semesters = current.semesters.map((entry) => entry.id === semester.id ? { ...entry, archived: archiving } : entry);
      const activeSemesterId = archiving && current.activeSemesterId === semester.id
        ? semesters.find((entry) => entry.id !== semester.id && !entry.archived)?.id ?? current.activeSemesterId
        : current.activeSemesterId;
      return { ...current, semesters, activeSemesterId };
    });
    setDialog(null);
    notify(semester.archived ? "Semester restored. Its subjects and attendance history are available again." : "Semester archived. Its subjects and attendance history are preserved.");
  }
  function deleteRecord(record: AttendanceRecord) {
    updateData((current) => ({ ...current, records: current.records.filter((entry) => entry.id !== record.id) }));
    setDialog(null);
    notify("Attendance record removed.");
  }
  function saveSettings(settings: WorkspaceSettings) {
    updateData((current) => ({ ...current, settings }));
    notify("Your attendance targets and display preference were updated.");
  }
  function saveTimetable(entries: TimetableEntry[], timetableBreaks?: StudentAcademicProfile["timetableBreaks"]) {
    if (!activeSemester) return;
    updateData((current) => ({
      ...current,
      timetable: [...current.timetable.filter((entry) => entry.semesterId !== activeSemester.id), ...entries],
      semesters: current.semesters.map(semester => semester.id === activeSemester.id && semester.academicProfile ? { ...semester, academicProfile: { ...semester.academicProfile, timetableReviewed: true, ...(timetableBreaks ? { timetableBreaks } : {}) } } : semester),
    }));
    notify("Your weekly timetable was updated.");
  }
  function exportCsv(subjectId = "") {
    if (!data || !activeSemester) return;
    const rows = [["date", "day", "subject", "subject_code", "periods", "attended", "status"]];
    for (const record of activeRecords.filter((record) => !subjectId || record.subjectId === subjectId).sort((a, b) => a.date.localeCompare(b.date))) {
      const subject = semesterSubjects.find((entry) => entry.id === record.subjectId);
      rows.push([record.date, formatDay(record.date), subject?.name ?? "", subject?.code ?? "", String(record.periods), String(record.attended), getRecordStatus(record)]);
    }
    const csv = rows.map((row) => row.map((cell) => {
      const spreadsheetSafeCell = /^[\u0000-\u0020]*[=+\-@]/.test(cell) ? `'${cell}` : cell;
      return `"${spreadsheetSafeCell.replaceAll('"', '""')}"`;
    }).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    const reportName = subjectId ? `${activeSemester.name}-${currentSubjects.find((subject) => subject.id === subjectId)?.name ?? "subject"}` : activeSemester.name;
    link.download = `${reportName.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}-attendance.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    notify("Your semester report downloaded as CSV.");
  }
  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    saveRevisionRef.current += 1;
    try {
      await saveQueueRef.current;
      if (data && loadedUserId === userId && !userIsPreview) {
        const serialized = JSON.stringify(data);
        if (lastSavedWorkspaceRef.current.userId !== userId || lastSavedWorkspaceRef.current.serialized !== serialized) {
          const response = await fetch("/api/workspace", {
            method: "PUT",
            signal: AbortSignal.timeout(15_000),
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ workspace: data }),
          });
          if (!response.ok) throw new Error("Your latest changes could not be saved. Please retry before signing out.");
          lastSavedWorkspaceRef.current = { userId, serialized };
          setSaveStatus("saved");
        }
      }
      await signOut();
      router.push("/login");
    } catch (caught) {
      notify(caught instanceof Error ? caught.message : "Could not sign out. Please try again.");
    } finally {
      setSigningOut(false);
    }
  }
  async function handleAccountDeletion(password: string) {
    await removeAccount(password);
    try { window.sessionStorage.setItem("attendly-account-deleted", "1"); } catch { /* Account deletion still completes without browser storage. */ }
    setDialog(null);
    router.replace("/login");
  }

  if (signingOut) {
    return <main className="auth-loading"><div className="loading-mark"><Icon name="check" /></div><p>Saving your changes before signing out…</p></main>;
  }
  if (!ready || !user) {
    return <main className="auth-loading"><div className="loading-mark"><Icon name="check" /></div><p>Opening your attendance space…</p></main>;
  }
  if (workspaceError) {
    return <main className="workspace-load-error"><div className="loading-mark"><Icon name="alert" /></div><h1>Couldn’t open your workspace</h1><p>{workspaceError}</p><button className="button button-primary" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Try again</button></main>;
  }
  if (loadedUserId !== user.id) {
    return <main className="auth-loading"><div className="loading-mark"><Icon name="check" /></div><p>Opening your attendance space…</p></main>;
  }
  if (!data) return null;

  const meta = viewMeta[view];
  const todayLabel = new Intl.DateTimeFormat("en", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());
  const greet = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="app-shell" data-theme={data.settings.theme}>
      <aside className="sidebar">
        <a href="/dashboard" className="brand" aria-label="Attendly overview"><span className="brand-mark"><Icon name="check" /></span><span>attendly<span className="brand-period">.</span></span></a>
        <div className="sidebar-label">YOUR WORKSPACE</div>
        <nav className="side-nav" aria-label="Main navigation">
          {navItems.map((item) => (
            <button key={item.key} className={`side-link ${view === item.key ? "active" : ""}`} data-mobile-hide={item.mobileHide || undefined} onClick={() => { setView(item.key); setAccountMenuOpen(false); }} aria-current={view === item.key ? "page" : undefined}>
              <span className="nav-icon"><Icon name={item.icon} /></span><span>{item.label}</span>
            </button>
          ))}
          <button
            className={`side-link mobile-more-trigger ${navItems.some((item) => item.mobileHide && item.key === view) ? "active" : ""}`}
            type="button"
            aria-expanded={mobileMoreOpen}
            aria-controls="mobile-more-menu"
            onClick={() => { setMobileMoreOpen((open) => !open); setAccountMenuOpen(false); }}
          >
            <span className="nav-icon"><Icon name="more" /></span><span>More</span>
          </button>
        </nav>
        <div className="mobile-more-menu" id="mobile-more-menu" hidden={!mobileMoreOpen} role="group" aria-label="More workspace sections">
          {navItems.filter((item) => item.mobileHide).map((item) => (
            <button key={item.key} className={`side-link ${view === item.key ? "active" : ""}`} onClick={() => { setView(item.key); setAccountMenuOpen(false); }} aria-current={view === item.key ? "page" : undefined}>
              <span className="nav-icon"><Icon name={item.icon} /></span><span>{item.label}</span>
            </button>
          ))}
        </div>
        <div className="side-spacer" />
        <div className="sidebar-semester">
          <label htmlFor="active-semester">ACTIVE SEMESTER</label>
          <select id="active-semester" value={activeSemester?.id ?? ""} onChange={(event) => setActiveSemester(event.target.value)}>
            {data.semesters.filter((semester) => !semester.archived).map((semester) => <option key={semester.id} value={semester.id}>{semester.name}</option>)}
          </select>
        </div>
        {user.isPreview && <div className={`preview-status ${saveStatus === "error" ? "error" : ""}`}><span className="status-dot" /><span>{saveStatus === "error" ? "Browser storage is unavailable. Preview changes may not persist after reload." : "Preview data stays in this browser. It isn’t synced to Supabase."}</span></div>}
        {!user.isPreview && <div className={`preview-status workspace-sync ${saveStatus}`} aria-live="polite"><span className="status-dot" /><span>{saveStatus === "saving" ? "Saving changes to your account…" : saveStatus === "error" ? "Couldn’t sync your latest changes." : "Your attendance data syncs to your account."}</span>{saveStatus === "error" && <button type="button" onClick={retryWorkspaceSave}>Retry</button>}</div>}
        <div className="sidebar-profile">
          <span className="avatar">{initials(user.name)}</span>
          <div className="profile-copy"><strong>{user.name}</strong><span>{user.isPreview ? "Preview account" : user.email}</span></div>
          <button className="icon-button profile-menu" onClick={() => setView("settings")} aria-label="Open settings"><Icon name="settings" /></button>
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <div className="topbar-left"><span className="topbar-title">Attendly</span><span className="topbar-period"><Icon name="calendar" />{activeSemester?.name ?? "No semester"}</span>{!user.isPreview && <button type="button" className={`sync-indicator ${saveStatus}`} onClick={saveStatus === "error" ? retryWorkspaceSave : undefined} aria-live="polite" title={saveStatus === "error" ? "Retry syncing changes" : undefined}><span className="status-dot"/><span className="sync-indicator-label">{saveStatus === "saving" ? "Saving" : saveStatus === "error" ? "Retry sync" : "Saved"}</span></button>}</div>
          <div className="topbar-actions">
            {view !== "overview" && <button className="button button-quiet topbar-log-button" aria-label="Mark attendance" title="Mark attendance" onClick={() => openAttendance()}><Icon name="plus" /><span className="topbar-log-label">Mark attendance</span></button>}
            <div className="account-menu-anchor">
              <button className="button button-quiet account-trigger" onClick={() => setAccountMenuOpen((open) => !open)} aria-expanded={accountMenuOpen} aria-label="Open account menu"><span className="avatar topbar-avatar">{initials(user.name)}</span><span className="account-trigger-name">{user.name.split(" ")[0]}</span><Icon name="more" /></button>
              {accountMenuOpen && <div className="account-menu">
                <div className="account-menu-heading"><strong>{user.name}</strong><span>{user.isPreview ? "Preview account" : user.email}</span></div>
                {(["internals", "reports", "semesters", "settings"] as ViewKey[]).map((key) => <button key={key} onClick={() => { setView(key); setAccountMenuOpen(false); }}><Icon name={viewMeta[key].icon} />{viewMeta[key].title}</button>)}
                <button className="account-signout" onClick={handleSignOut}><Icon name="logout" />Sign out</button>
              </div>}
            </div>
          </div>
        </header>

        <main className="app-content">
          <div className={`page-heading ${view === "overview" ? "page-heading-overview" : ""}`}>
            <div className="page-heading-copy">
              {view === "overview" && <div className="date-kicker">{todayLabel}</div>}
              <h1>{view === "overview" ? `${greet}, ${user.name.split(" ")[0]}` : meta.title}</h1>
              <p>{view === "overview" ? meta.subtitle : view === "subjects" ? `Your overall floor is ${data.settings.overallTarget}%. Subject floors start at ${data.settings.defaultSubjectTarget}%.` : meta.subtitle}</p>
            </div>
            <div className={`heading-actions ${view === "overview" ? "overview-heading-actions" : ""}`}>
              {view === "subjects" && <button className="button button-primary" onClick={() => setDialog({ kind: "subject" })}><Icon name="plus" />Add subject</button>}
              {view === "overview" && <>
                <button className="button button-quiet" onClick={() => openWholeDayAttendance()} aria-label="Mark whole day" title="Mark whole day"><Icon name="calendar"/><span>Mark whole day</span></button>
                <button className="button button-primary" onClick={() => openAttendance()} aria-label="Mark single subject" title="Mark single subject"><Icon name="plus"/><span>Mark single subject</span></button>
              </>}
              {(view === "attendance" || view === "calendar") && <button className="button button-primary" onClick={() => openAttendance()}><Icon name="plus" /><span>Mark attendance</span></button>}
              {view === "reports" && <button className="button button-quiet" onClick={() => exportCsv(selectedReportSubjectId)}><Icon name="download" />Export CSV</button>}
              {view === "semesters" && <button className="button button-primary" onClick={() => setDialog({ kind: "semester" })}><Icon name="plus" />New semester</button>}
            </div>
          </div>

          {view === "overview" && <OverviewView todayLabel={todayLabel} subjects={currentSubjects} records={activeRecords} totals={totals} overallTarget={data.settings.overallTarget} missingCount={missingSubjects.length} onView={setView} />}
          {view === "subjects" && <SubjectsView subjects={semesterSubjects} records={semesterRecords} onAdd={() => setDialog({ kind: "subject" })} onEdit={(subject) => setDialog({ kind: "subject", subject })} onLog={openAttendance} onQuickLog={quickLog} onArchive={(subject) => setDialog({ kind: "archive-subject", subject })} showArchived={showArchived} onToggleArchived={() => setShowArchived((value) => !value)} />}
          {view === "attendance" && <AttendanceView subjects={attendanceSubjects} records={semesterRecords} onEdit={(record) => setDialog({ kind: "attendance", record })} onDelete={(record) => setDialog({ kind: "delete-record", record })} onAdd={() => openAttendance()} onWholeDay={() => openWholeDayAttendance()} />}
          {view === "calendar" && <CalendarView subjects={attendanceSubjects} records={semesterRecords} onAdd={(date) => openAttendance(undefined, date)} onWholeDay={openWholeDayAttendance} />}
          {view === "timetable" && activeSemester && <TimetableView semesterId={activeSemester.id} semesterName={activeSemester.name} academicProfile={user.academicProfile} semesterAcademicProfile={activeSemester.academicProfile} subjects={semesterSubjects} timetable={data.timetable} onSave={saveTimetable} onImport={importCollegeTemplate} onAddSubject={() => setDialog({ kind: "subject" })} />}
          {view === "internals" && <InternalMarksView subjects={currentSubjects} onChange={updateInternalMark} onAddSubject={() => setDialog({ kind: "subject" })} />}
          {view === "planner" && <><LeavePlanner key={activeSemester?.id ?? ""} semesterId={activeSemester?.id ?? ""} subjects={currentSubjects} records={activeRecords} timetable={data.timetable} overallTarget={data.settings.overallTarget} needsReview={activeSemester?.academicProfile?.timetableReviewed === false} onTimetable={() => setView("timetable")} /><PlannerView subjects={currentSubjects} records={activeRecords} overallTarget={data.settings.overallTarget} /></>}
          {view === "reports" && <ReportsView subjects={currentSubjects} records={activeRecords} totals={totals} target={data.settings.overallTarget} subjectId={selectedReportSubjectId} onSubjectChange={setReportSubjectId} onExport={() => exportCsv(selectedReportSubjectId)} />}
          {view === "semesters" && <SemestersView semesters={data.semesters} activeSemesterId={activeSemester?.id ?? ""} onActivate={setActiveSemester} onArchive={(semester) => setDialog({ kind: "archive-semester", semester })} onCreate={() => setDialog({ kind: "semester" })} />}
          {view === "settings" && <SettingsView settings={data.settings} preview={user.isPreview} onSave={saveSettings} onDeleteAccount={() => setDialog({ kind: "delete-account" })} />}
        </main>
      </div>

      {dialog?.kind === "attendance" && <AttendanceModal subjects={attendanceSubjects.filter((subject) => !subject.archived || subject.id === dialog.record?.subjectId)} initialRecord={dialog.record} initialSubjectId={dialog.subjectId} initialDate={dialog.date} onClose={() => setDialog(null)} onSave={saveAttendance} />}
      {dialog?.kind === "whole-day-attendance" && activeSemester && <WholeDayAttendanceModal subjects={currentSubjects} records={semesterRecords} timetable={data.timetable} semesterId={activeSemester.id} initialDate={dialog.date} onClose={() => setDialog(null)} onSave={saveWholeDayAttendance} />}
      {dialog?.kind === "subject" && activeSemester && <SubjectModal subject={dialog.subject} semesterId={activeSemester.id} defaultTarget={data.settings.defaultSubjectTarget} onClose={() => setDialog(null)} onSave={saveSubject} />}
      {dialog?.kind === "semester" && <SemesterModal defaultAcademicProfile={activeSemester?.academicProfile ?? user?.academicProfile} onClose={() => setDialog(null)} onSave={saveSemester} />}
      {dialog?.kind === "delete-record" && <ConfirmModal title="Remove this class record?" copy={`${formatDate(dialog.record.date, { weekday: "long", day: "numeric", month: "long" })} — this record will be removed from the semester totals.`} action="Remove record" onClose={() => setDialog(null)} onConfirm={() => deleteRecord(dialog.record)} />}
      {dialog?.kind === "archive-subject" && <ConfirmModal title={dialog.subject.archived ? "Restore this subject?" : "Archive this subject?"} copy={dialog.subject.archived ? "The subject will appear in your active subject list again." : "The subject’s history will stay saved, but it will leave your active dashboard totals."} action={dialog.subject.archived ? "Restore subject" : "Archive subject"} onClose={() => setDialog(null)} onConfirm={() => toggleArchive(dialog.subject)} />}
      {dialog?.kind === "archive-semester" && <ConfirmModal title={dialog.semester.archived ? "Restore this semester?" : "Archive this semester?"} copy={dialog.semester.archived ? "This semester and its saved subjects, timetable, and attendance history will be available again." : "This semester will leave your active workspace. Its subjects, timetable, and attendance history will stay saved."} action={dialog.semester.archived ? "Restore semester" : "Archive semester"} onClose={() => setDialog(null)} onConfirm={() => toggleArchiveSemester(dialog.semester)} />}
      {dialog?.kind === "delete-account" && !user.isPreview && <DeleteAccountModal onClose={() => setDialog(null)} onConfirm={handleAccountDeletion} />}
      {toast && <div className={`toast${toast.undoable ? " toast-with-action" : ""}`} role="status"><span className="toast-message">{toast.message}</span>{toast.undoable && <button type="button" className="toast-action" onClick={undoLastWholeDayAttendance}>Undo</button>}</div>}
    </div>
  );
}

function useModalFocus(onClose: () => void) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeHandler = useRef(onClose);
  closeHandler.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const activeDialog = dialog;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const getFocusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    )).filter((element) => element.getClientRects().length > 0);
    const focusable = getFocusable();
    (focusable[0] ?? dialog).focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeHandler.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = getFocusable();
      if (!items.length) { event.preventDefault(); activeDialog.focus(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !activeDialog.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !activeDialog.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    }

    activeDialog.addEventListener("keydown", onKeyDown);
    return () => {
      activeDialog.removeEventListener("keydown", onKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  return dialogRef;
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function StatusPill({ health, text }: { health: ReturnType<typeof getHealth>; text?: string }) {
  const label = text ?? ({ safe: "On track", watch: "Near target", critical: "Below target", empty: "No data" }[health]);
  return <span className={`status-pill ${health}`}><span className="status-dot" />{label}</span>;
}

function AttendanceWarning({ label }: { label: string }) {
  return <span className="attendance-warning-icon" role="img" aria-label={label} title={label}><Icon name="alert" /></span>;
}

function OverviewView({ todayLabel, subjects, records, totals, overallTarget, missingCount, onView }: {
  todayLabel: string; subjects: Subject[]; records: AttendanceRecord[];
  totals: ReturnType<typeof getTotals>; overallTarget: number; missingCount: number;
  onView: (view: ViewKey) => void;
}) {
  const health = getHealth(totals.percentage, overallTarget);
  const overallBelowMinimum = totals.percentage !== null && totals.percentage < overallTarget;
  const labelDate = todayLabel.split(",").slice(1).join(",").trim();
  return (
    <>
      <section className="metric-grid" aria-label="Semester attendance summary">
        <div className="overall-card">
          <div className="overall-card-copy">
            <div className="overline">OVERALL ATTENDANCE</div>
            <div className="overall-number"><span className="attendance-percentage">{formatPercentage(totals.percentage)}{totals.percentage !== null && totals.percentage < overallTarget && <AttendanceWarning label={`Overall attendance is below the ${overallTarget}% minimum`} />}</span><small>{totals.percentage === null ? "No data yet" : "this semester"}</small></div>
            <div className="overall-card-meta"><span>{totals.attended} of {totals.conducted} periods attended</span></div>
          </div>
          <div className="target-caption"><b>{overallTarget}%</b>minimum overall target</div>
        </div>
        <MetricCard icon="calendar" label="Classes conducted" value={String(totals.conducted)} foot={`${totals.attended} attended`} />
        <MetricCard icon="book" label="Subjects" value={String(subjects.length)} foot={subjects.length ? "In this semester" : "Add your first subject"} />
        <MetricCard icon="target" label="Need attention" value={String(missingCount)} foot={missingCount ? "Below subject target" : "No subjects below target"} urgent={missingCount > 0} />
      </section>

      {(overallBelowMinimum || missingCount > 0) && <div className="attendance-low-notice" role="status">
        <Icon name="alert" />
        <div><strong>Attendance is low</strong><p>{[
          overallBelowMinimum ? `Overall attendance is ${formatPercentage(totals.percentage)}, below the ${overallTarget}% minimum.` : "",
          missingCount > 0 ? `${missingCount} ${missingCount === 1 ? "subject is" : "subjects are"} below the minimum attendance.` : "",
          "Attend upcoming classes to improve your standing.",
        ].filter(Boolean).join(" ")}</p></div>
      </div>}

      <section className="card overview-subjects" aria-label="Subject attendance summary">
        <div className="card-heading"><div><h2>Subject attendance</h2><p>Attendance percentage and class totals for each subject</p></div><button className="text-link" onClick={() => onView("subjects")}>All subjects <Icon name="arrow" /></button></div>
        {subjects.length ? <div className="overview-subject-grid">{subjects.map((subject) => {
          const subjectTotals = getSubjectTotals(records, subject.id);
          const belowMinimum = subjectTotals.percentage !== null && subjectTotals.percentage < subject.requiredAttendance;
          return <article className="overview-subject-card" key={subject.id}>
            <div className="overview-subject-name"><h3>{subject.name}</h3>{subject.code && <p>{subject.code}</p>}</div>
            <div className="overview-subject-percentage attendance-percentage">{formatPercentage(subjectTotals.percentage)}{belowMinimum && <AttendanceWarning label={`${subject.name} attendance is below the ${subject.requiredAttendance}% minimum`} />}</div>
            <p className="overview-subject-target">{subjectTotals.percentage === null ? "No classes recorded" : `${subject.requiredAttendance}% minimum attendance`}</p>
            <dl className="overview-subject-counts"><div><dt>Classes attended</dt><dd>{subjectTotals.attended}</dd></div><div><dt>Classes conducted</dt><dd>{subjectTotals.conducted}</dd></div></dl>
          </article>;
        })}</div> : <EmptyState title="No subjects yet" copy="Add a subject to start seeing your attendance here." action={<button className="text-link" onClick={() => onView("subjects")}>Add a subject <Icon name="arrow" /></button>} />}
      </section>
      <p className="overview-footnote"><Icon name="spark" />{health === "critical" ? `Your overall attendance is under ${overallTarget}%. Each attended class helps bring it back up.` : health === "watch" ? `You’re close to the ${overallTarget}% overall floor. Keep an eye on upcoming absences.` : health === "safe" ? `You’re above the ${overallTarget}% overall floor. Keep your rhythm steady.` : `Start by adding your subjects and recording today’s classes.`}<span className="overview-footnote-date">{labelDate}</span></p>
    </>
  );
}

function MetricCard({ icon, label, value, foot, urgent = false }: { icon: IconName; label: string; value: string; foot: string; urgent?: boolean }) {
  return <div className="card metric-card"><div className="metric-label"><span className="metric-icon"><Icon name={icon}/></span>{label}</div><div className="metric-value">{value}</div><div className="metric-foot"><strong className={urgent ? "red-text" : ""}>{foot}</strong></div></div>;
}

function EmptyState({ title, copy, action }: { title: string; copy: string; action?: ReactNode }) {
  return <div className="empty-state"><div><strong>{title}</strong><p>{copy}</p>{action && <div style={{ marginTop: 12 }}>{action}</div>}</div></div>;
}

function SubjectsView({
  subjects, records, onAdd, onEdit, onLog, onQuickLog, onArchive, showArchived, onToggleArchived,
}: {
  subjects: Subject[]; records: AttendanceRecord[]; onAdd: () => void; onEdit: (subject: Subject) => void;
  onLog: (subjectId?: string) => void; onQuickLog: (subjectId: string, status: "present" | "absent") => void;
  onArchive: (subject: Subject) => void; showArchived: boolean; onToggleArchived: () => void;
}) {
  const visible = subjects.filter((subject) => showArchived ? subject.archived : !subject.archived);
  return <>
    <div className="section-title-row subject-section-heading">
      <div><h2>{showArchived ? "Archived subjects" : "Current subjects"}</h2><p>{subjects.filter((subject) => !subject.archived).length} active · history stays attached to each subject</p></div>
    </div>
    {visible.length ? <div className="subject-grid">{visible.map((subject) => {
      const summary = getSubjectTotals(records, subject.id);
      const health = getHealth(summary.percentage, subject.requiredAttendance);
      return <article className="card subject-card" key={subject.id}>
        <div className="subject-card-head">
          <div className="subject-identity"><div className="subject-name"><h3>{subject.name}</h3><p>{subject.code || "No subject code"}</p></div></div>
          <div className="subject-card-actions">
            <button className="icon-button" aria-label={`Edit ${subject.name}`} onClick={() => onEdit(subject)}><Icon name="edit" /></button>
            <button className="icon-button" aria-label={subject.archived ? `Restore ${subject.name}` : `Archive ${subject.name}`} onClick={() => onArchive(subject)}><Icon name={subject.archived ? "refresh" : "archive"} /></button>
          </div>
        </div>
        {subject.attendanceApplicable === false ? <p className="modal-helper" style={{ marginTop: 16 }}>Timetable only - No attendance required</p> : <>
        <div className="subject-progress-row"><span className="subject-percentage">{formatPercentage(summary.percentage)}</span><span className="subject-attended">{summary.attended} of {summary.conducted} periods attended</span></div>
        <div className="progress-track" aria-label={`${formatPercentage(summary.percentage)} attendance`}><div className={`progress-fill ${health}`} style={{ width: `${Math.min(100, summary.percentage ?? 0)}%` }}/></div>
        <div className="subject-footer"><span className="subject-footer-copy">Required <strong>{subject.requiredAttendance}%</strong></span><StatusPill health={health}/></div>
        {!subject.archived && <div className="subject-actions-row"><button className="button button-quiet quick-present" onClick={() => onQuickLog(subject.id, "present")}><Icon name="check"/>Present</button><button className="button button-quiet quick-absent" onClick={() => onQuickLog(subject.id, "absent")}><Icon name="close"/>Absent</button><button className="button button-quiet" onClick={() => onLog(subject.id)}><Icon name="plus"/>More</button></div>}
        </>}
      </article>;
    })}</div> : <div className="card"><EmptyState title={showArchived ? "No archived subjects" : "Add your first subject"} copy={showArchived ? "Subjects you archive will stay here with their attendance history." : "Add the classes you’re taking. Each subject starts with a 75% required attendance target."} action={!showArchived ? <button className="button button-primary" onClick={onAdd}><Icon name="plus"/>Add subject</button> : undefined}/></div>}
  </>;
}

function InternalMarksView({ subjects, onChange, onAddSubject }: { subjects: Subject[]; onChange: (subjectId: string, key: InternalMarkKey, value: number | null | undefined) => void; onAddSubject: () => void }) {
  const assessmentColumns: InternalMarkKey[] = ["cat1", "assignment1", "cat2", "assignment2", "cat3", "assignment3", "model"];
  const assessmentLabels: Record<InternalMarkKey, string> = { cat1: "CAT-1", assignment1: "Assignment-1", cat2: "CAT-2", assignment2: "Assignment-2", cat3: "CAT-3", assignment3: "Assignment-3", model: "Model exam" };
  if (!subjects.length) return <div className="card"><EmptyState title="Add subjects to enter internal marks" copy="Choose each subject type when adding it. The correct internal calculation will then be used here." action={<button className="button button-primary" onClick={onAddSubject}><Icon name="plus"/>Add subject</button>}/></div>;
  return <>
    <p className="internal-table-hint">Enter and compare marks for every subject in one table. N/A assessments count as zero; swipe horizontally on smaller screens.</p>
    <div className="card internal-marks-table-card">
      <div className="internal-marks-table-scroll" tabIndex={0} aria-label="Internal marks table. Scroll horizontally to view all columns.">
        <table className="internal-marks-table">
          <caption className="sr-only">Assessment marks and calculated internal results for all subjects</caption>
          <thead>
            <tr>
              <th scope="col" rowSpan={2}>Subject</th>
              <th scope="col" rowSpan={2}>Type</th>
              <th scope="colgroup" colSpan={2}>CAT 1</th>
              <th scope="colgroup" colSpan={2}>CAT 2</th>
              <th scope="colgroup" colSpan={2}>CAT 3</th>
              <th scope="col" rowSpan={2}>Model exam</th>
              <th scope="col" rowSpan={2}>Internal marks</th>
              <th scope="col" rowSpan={2}>Percentage</th>
              <th scope="col" rowSpan={2}>Result</th>
            </tr>
            <tr>
              <th scope="col">CAT</th><th scope="col">Assignment</th>
              <th scope="col">CAT</th><th scope="col">Assignment</th>
              <th scope="col">CAT</th><th scope="col">Assignment</th>
            </tr>
          </thead>
          <tbody>{subjects.map((subject) => {
            const type = subject.subjectType ?? "theory";
            const marks = subject.internalMarks ?? {};
            const applicableKeys = markKeysForType(type);
            const result = calculateInternal(type, marks);
            const typeLabel = type === "theory-practices" ? "Theory & Practices" : type === "laboratory" ? "Laboratory" : "Theory";
            const resultLabel = result.complete ? result.passed ? "Pass" : "Fail" : null;
            const resultStatus = result.passed ? "passed" : "failed";
            return <tr key={subject.id}>
              <th scope="row" className="internal-table-subject"><strong>{subject.name}</strong>{subject.code && <small>{subject.code}</small>}</th>
              <td><span className="internal-table-type">{typeLabel}</span></td>
              {assessmentColumns.map((key) => {
                if (!applicableKeys.includes(key)) return <td className="internal-table-na" key={key}>—</td>;
                const fieldId = `internal-${subject.id}-${key}`;
                const notApplicable = marks[key] === null;
                return <td key={key}>
                  <div className="internal-table-mark">
                    <input id={fieldId} aria-label={`${subject.name} ${assessmentLabels[key]} mark out of ${markLimit(key)}`} type="number" min="0" max={markLimit(key)} step="0.01" inputMode="decimal" placeholder={notApplicable ? "N/A" : "—"} value={typeof marks[key] === "number" ? marks[key] : ""} disabled={notApplicable} onChange={(event) => { const raw = event.target.value; const next = raw === "" ? undefined : Number(raw); if (next === undefined || (Number.isFinite(next) && next >= 0 && next <= markLimit(key))) onChange(subject.id, key, next); }}/>
                    <button className={`internal-na-button ${notApplicable ? "active" : ""}`} type="button" aria-label={`${subject.name} ${assessmentLabels[key]} ${notApplicable ? "remove N/A" : "mark N/A"}`} aria-pressed={notApplicable} onClick={() => onChange(subject.id, key, notApplicable ? undefined : null)}>{notApplicable ? "Undo" : "N/A"}</button>
                  </div>
                </td>;
              })}
              <td className="internal-table-score-cell"><strong>{result.score === null ? "—" : `${result.score.toFixed(2)} / ${result.maximum}`}</strong><small>Pass mark: {result.passMark} / {result.maximum}</small></td>
              <td className="internal-table-percentage">{result.percentage === null ? "—" : `${result.percentage.toFixed(2)}%`}</td>
              <td>{resultLabel && <span className={`internal-table-status ${resultStatus}`}>{resultLabel}</span>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </div>
  </>;
}

function AttendanceView({
  subjects, records, onEdit, onDelete, onAdd, onWholeDay,
}: {
  subjects: Subject[]; records: AttendanceRecord[]; onEdit: (record: AttendanceRecord) => void;
  onDelete: (record: AttendanceRecord) => void; onAdd: () => void; onWholeDay: () => void;
}) {
  const [subjectFilter, setSubjectFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));
  const filtered = [...records].filter((record) => {
    const status = getRecordStatus(record);
    return (subjectFilter === "all" || record.subjectId === subjectFilter) &&
      (statusFilter === "all" || status === statusFilter);
  }).sort((a, b) => b.date.localeCompare(a.date));
  const grouped = new Map<string, AttendanceRecord[]>();
  filtered.forEach((record) => grouped.set(record.date, [...(grouped.get(record.date) ?? []), record]));
  return <>
    <div className="history-summary-row"><span><strong>{filtered.length}</strong> {filtered.length === 1 ? "class record" : "class records"}</span><div className="history-summary-actions"><button className="button button-primary" onClick={onWholeDay}><Icon name="calendar"/>Mark whole day</button></div></div>
    <div className="filter-bar">
      <select className="filter-select" aria-label="Filter by subject" value={subjectFilter} onChange={(event) => setSubjectFilter(event.target.value)}><option value="all">All subjects</option>{subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}</select>
      <select className="filter-select" aria-label="Filter by attendance status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="present">Present</option><option value="absent">Absent</option><option value="partial">Partial</option></select>
    </div>
    {grouped.size ? [...grouped.entries()].map(([date, dayRecords]) => <section className="card history-day" key={date}>
      <div className="history-day-heading"><strong>{formatDay(date)}, {formatDate(date, { day: "numeric", month: "long", year: "numeric" })}</strong><span>{dayRecords.length} {dayRecords.length === 1 ? "class" : "classes"} · {dayRecords.reduce((sum, record) => sum + record.periods, 0)} periods</span></div>
      {dayRecords.map((record) => {
        const subject = subjectById.get(record.subjectId);
        const status = getRecordStatus(record);
        const health = status === "present" ? "safe" : status === "absent" ? "critical" : "watch";
        return <div className="history-row" key={record.id}>
          <div className="history-subject"><strong>{subject?.name ?? "Archived subject"}</strong></div>
          <span className="history-detail">{record.attended} of {record.periods} periods attended{record.note ? ` · ${record.note}` : ""}</span>
          <StatusPill health={health} text={status === "partial" ? "Partial" : status === "present" ? "Present" : "Absent"}/>
          <div className="history-actions"><button className="icon-button" aria-label={`Edit ${subject?.name ?? "class"} record`} onClick={() => onEdit(record)}><Icon name="edit"/></button><button className="icon-button" aria-label="Remove class record" onClick={() => onDelete(record)}><Icon name="trash"/></button></div>
        </div>;
      })}
    </section>) : <div className="card"><EmptyState title={records.length ? "No matching classes" : "No attendance recorded yet"} copy={records.length ? "Change the filters or choose a wider date range." : "Log a class to start building your date-wise history."} action={!records.length ? <button className="button button-primary" onClick={onAdd}><Icon name="plus"/>Log a class</button> : undefined}/></div>}
  </>;
}

function CalendarView({ subjects, records, onAdd, onWholeDay }: { subjects: Subject[]; records: AttendanceRecord[]; onAdd: (date?: string) => void; onWholeDay: (date?: string) => void }) {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1, 12));
  const [selectedDate, setSelectedDate] = useState(() => dateKey(new Date()));
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));
  const firstWeekday = new Date(month.getFullYear(), month.getMonth(), 1, 12).getDay();
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0, 12).getDate();
  const cellsCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const cells = Array.from({ length: cellsCount }, (_, index) => {
    const dayNumber = index - firstWeekday + 1;
    const date = new Date(month.getFullYear(), month.getMonth(), dayNumber, 12);
    return { date, dateString: dateKey(date), inMonth: date.getMonth() === month.getMonth() };
  });
  const monthLabel = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" }).format(month);
  const selectedRecords = records.filter((record) => record.date === selectedDate);
  const recordsByDate = new Map<string, AttendanceRecord[]>();
  records.forEach((record) => recordsByDate.set(record.date, [...(recordsByDate.get(record.date) ?? []), record]));

  return <div className="calendar-layout">
    <section className="card calendar-card">
      <p className="calendar-reference-note">This calendar is for reference.</p>
      <div className="calendar-controls"><strong>{monthLabel}</strong><div className="calendar-arrow-row"><button className="icon-button" aria-label="Previous month" onClick={() => setMonth((current) => new Date(current.getFullYear(), current.getMonth() - 1, 1, 12))}><Icon name="chevron-left"/></button><button className="icon-button" aria-label="Next month" onClick={() => setMonth((current) => new Date(current.getFullYear(), current.getMonth() + 1, 1, 12))}><Icon name="chevron-right"/></button></div></div>
      <div className="calendar-weekdays" aria-hidden="true">{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => <span key={day}>{day}</span>)}</div>
      <div className="calendar-grid">{cells.map(({ date, dateString, inMonth }) => {
        const dayRecords = recordsByDate.get(dateString) ?? [];
        const today = dateString === dateKey(new Date());
        return <button className={`calendar-day ${inMonth ? "" : "muted"} ${today ? "today" : ""} ${selectedDate === dateString ? "selected" : ""}`} key={dateString} onClick={() => setSelectedDate(dateString)} aria-label={`${formatDay(dateString)}, ${formatDate(dateString)}${dayRecords.length ? `, ${dayRecords.length} classes` : ""}`} aria-pressed={selectedDate === dateString}>
          <span className="calendar-day-number">{date.getDate()}</span>
          <span className="calendar-dots">{dayRecords.slice(0, 4).map((record) => <span className={`calendar-dot ${getRecordStatus(record)}`} key={record.id}/>)}</span>
        </button>;
      })}</div>
    </section>
    <aside className="card calendar-side-card">
      <h2>{formatDay(selectedDate)}, {formatDate(selectedDate, { day: "numeric", month: "long" })}</h2>
      <p>{selectedRecords.length ? `${selectedRecords.length} ${selectedRecords.length === 1 ? "class" : "classes"} recorded` : "No classes recorded on this day"}</p>
      {selectedRecords.map((record) => {
        const subject = subjectById.get(record.subjectId);
        const status = getRecordStatus(record);
        return <div className="calendar-record" key={record.id}><div><strong>{subject?.name ?? "Archived subject"}</strong><span>{record.attended} of {record.periods} periods attended</span></div><StatusPill health={status === "present" ? "safe" : status === "absent" ? "critical" : "watch"} text={status === "partial" ? "Partial" : status === "present" ? "Present" : "Absent"}/></div>;
      })}
      <button className="button button-quiet calendar-add" onClick={() => onAdd(selectedDate)}><Icon name="plus"/>Log class on this day</button>
      <button className="button button-primary calendar-add-day" onClick={() => onWholeDay(selectedDate)}><Icon name="calendar"/>Mark whole day</button>
    </aside>
  </div>;
}

const timetableDays = [
  { weekday: 1, label: "Monday" },
  { weekday: 2, label: "Tuesday" },
  { weekday: 3, label: "Wednesday" },
  { weekday: 4, label: "Thursday" },
  { weekday: 5, label: "Friday" },
];

type TimetableBreak = { afterHour: number; label: "Lunch" | "Break" };
type TimetableColumn = { kind: "hour"; hour: number } | ({ kind: "break" } & TimetableBreak);

function semesterBreaks(semesterName: string): TimetableBreak[] {
  const semesterMatch = semesterName.match(/(?:semester|sem)[^\d]*(\d+)/i) ?? semesterName.match(/(\d+)/);
  const semesterNumber = Number(semesterMatch?.[1]);
  if ([1, 2, 5, 6].includes(semesterNumber)) return [{ afterHour: 3, label: "Lunch" }, { afterHour: 5, label: "Break" }];
  if ([3, 4, 7, 8].includes(semesterNumber)) return [{ afterHour: 2, label: "Break" }, { afterHour: 4, label: "Lunch" }];
  return [];
}

function semesterNumberFromName(semesterName: string, fallback: number) {
  const match = semesterName.match(/(?:semester|sem)[^\d]*(\d+)/i) ?? semesterName.match(/(\d+)/);
  const semesterNumber = Number(match?.[1]);
  return Number.isInteger(semesterNumber) && semesterNumber >= 1 && semesterNumber <= 8 ? semesterNumber : fallback;
}

function timetableKey(weekday: number, hour: number) { return `${weekday}-${hour}`; }

function timetableDraft(entries: TimetableEntry[], semesterId: string) {
  return Object.fromEntries(entries.filter((entry) => entry.semesterId === semesterId).map((entry) => [timetableKey(entry.weekday, entry.hour), entry.subjectId]));
}

function TimetableView({
  semesterId, semesterName, academicProfile, semesterAcademicProfile, subjects, timetable, onSave, onImport, onAddSubject,
}: {
  semesterId: string; semesterName: string; academicProfile?: StudentAcademicProfile | null; semesterAcademicProfile?: StudentAcademicProfile; subjects: Subject[]; timetable: TimetableEntry[];
  onSave: (entries: TimetableEntry[], breaks?: StudentAcademicProfile["timetableBreaks"]) => void; onImport: (batch: 1 | 2) => void; onAddSubject: () => void;
}) {
  const activeEntries = timetable.filter((entry) => entry.semesterId === semesterId);
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>(() => ({ [semesterId]: timetableDraft(timetable, semesterId) }));
  const [editingSemesters, setEditingSemesters] = useState<Record<string, boolean>>({});
  const draft = drafts[semesterId] ?? timetableDraft(timetable, semesterId);
  const [importBatch, setImportBatch] = useState<"1" | "2" | "">("");
  const [splitGroup, setSplitGroup] = useState<string | null>(null);
  const scheduledIds = new Set(Object.values(draft));
  const referenceSubjects = subjects.filter((subject) => !subject.archived || scheduledIds.has(subject.id));
  const editing = editingSemesters[semesterId] ?? activeEntries.length === 0;
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));
  const activeSubjects = subjects.filter((subject) => !subject.archived);
  const timetableProfile = semesterAcademicProfile ?? (academicProfile && semesterNumberFromName(semesterName, academicProfile.semester) === academicProfile.semester ? academicProfile : null);
  const template = findCollegeTemplate(timetableProfile);
  const [breakDrafts, setBreakDrafts] = useState<Record<string, NonNullable<StudentAcademicProfile["timetableBreaks"]>>>({});
  const customBreaks = breakDrafts[semesterId] ?? semesterAcademicProfile?.timetableBreaks ?? {};
  const breaks = template?.breaks ?? semesterBreaks(semesterName);
  const hourCount = Math.max(template?.batches[0][0]?.length ?? 7, ...activeEntries.map(entry => entry.hour));
  function columnsFor(day?: number) {
    const pauses = day ? customBreaks[day] ?? template?.dayBreaks?.[day] ?? breaks : breaks;
    const columns: TimetableColumn[] = [];
    for (let hour = 1; hour <= hourCount; hour += 1) {
      columns.push({ kind: "hour", hour });
      pauses.filter((pause) => pause.afterHour === hour).forEach(pause => columns.push({ kind: "break", ...pause }));
    }
    return columns;
  }
  const columns = columnsFor();
  const varyingBreaks = Boolean(Object.keys(customBreaks).length || (template?.dayBreaks && Object.keys(template.dayBreaks).length));
  const totalColumns = Math.max(columns.length, ...timetableDays.map(day => columnsFor(day.weekday).length));

  function setSlot(weekday: number, hour: number, subjectId: string, span = 1) {
    setSplitGroup(null);
    setDrafts((current) => ({
      ...current,
      [semesterId]: {
        ...(current[semesterId] ?? draft),
        ...Object.fromEntries(Array.from({ length: span }, (_, index) => [timetableKey(weekday, hour + index), subjectId])),
      },
    }));
  }
  function beginEditing() {
    setSplitGroup(null);
    setDrafts((current) => ({ ...current, [semesterId]: timetableDraft(timetable, semesterId) }));
    setEditingSemesters((current) => ({ ...current, [semesterId]: true }));
  }
  function cancelEditing() {
    setBreakDrafts(current => { const next = { ...current }; delete next[semesterId]; return next; });
    setDrafts((current) => ({ ...current, [semesterId]: timetableDraft(timetable, semesterId) }));
    setEditingSemesters((current) => ({ ...current, [semesterId]: false }));
  }
  function save() {
    const entries: TimetableEntry[] = [];
    for (const day of timetableDays) {
      for (let hour = 1; hour <= hourCount; hour += 1) {
        const subjectId = draft[timetableKey(day.weekday, hour)];
        if (subjectId && subjectById.has(subjectId)) entries.push({ semesterId, weekday: day.weekday, hour, subjectId });
      }
    }
    onSave(entries, customBreaks);
    setEditingSemesters((current) => ({ ...current, [semesterId]: false }));
  }

  function renderDaySlots(day: typeof timetableDays[number]): ReactNode[] {
    const cells: ReactNode[] = [];
    const columns = columnsFor(day.weekday);
    for (let index = 0; index < columns.length; index += 1) {
      const column = columns[index];
      if (column.kind === "break") {
        cells.push(<td className={`timetable-break-cell ${column.label.toLowerCase()}`} key={`${column.kind}-${index}`}><strong>{column.label}</strong></td>);
        continue;
      }

      const hour = column.hour;
      const subjectId = draft[timetableKey(day.weekday, hour)] ?? "";
      let span = 1;
      if (subjectId) {
        while (index + span < columns.length) {
          const nextColumn = columns[index + span];
          if (nextColumn.kind !== "hour" || nextColumn.hour !== hour + span) break;
          if ((draft[timetableKey(day.weekday, nextColumn.hour)] ?? "") !== subjectId) break;
          span += 1;
        }
      }
      const subject = subjectById.get(subjectId);
      const hourDescription = span === 1 ? `hour ${hour}` : `hours ${hour} to ${hour + span - 1}`;
      const group = `${semesterId}-${day.weekday}-${hour}`;
      if (editing && span > 1 && splitGroup === group) {
        for (let offset = 0; offset < span; offset++) {
          const singleHour = hour + offset;
          cells.push(<td key={`hour-${singleHour}`}>{slotEditor(singleHour, 1, `hour ${singleHour}`)}</td>);
        }
        index += span - 1;
        continue;
      }
      function slotEditor(start: number, count: number, description: string) {
        return <label className="timetable-slot-editor">
          <select aria-label={`${day.label}, ${description}`} value={subjectId} onChange={(event) => setSlot(day.weekday, start, event.target.value, count)}>
            <option value="">Free period</option>
            {subjects.map((option) => <option value={option.id} key={option.id} disabled={option.archived}>{option.code.trim() || option.name}{option.archived ? " · archived" : option.attendanceApplicable === false ? " · timetable only" : ""}</option>)}
          </select>
        </label>;
      }
      cells.push(<td colSpan={span} key={`${column.kind}-${hour}`}>
        {editing ? <div className="timetable-edit-group">
          {slotEditor(hour, span, hourDescription)}
          {span > 1 && <button type="button" className="text-link" aria-label={`Split ${day.label}, ${hourDescription}`} onClick={() => setSplitGroup(group)}>Split</button>}
        </div> : subject ? <div className={`timetable-subject-chip ${subject.archived ? "archived" : ""}`}><strong>{subject.code.trim() || subject.name}</strong>{subject.subjectType === "laboratory" && subject.code.trim() && <small className="timetable-lab-name">{subject.name}</small>}{varyingBreaks && <small>Hour {hour}{span > 1 ? `–${hour + span - 1}` : ""}</small>}{span > 1 && <small>{span} periods</small>}{subject.attendanceApplicable === false && <small>No attendance</small>}</div> : <div className="timetable-free-slot">Free period</div>}
      </td>);
      index += span - 1;
    }
    if (columns.length < totalColumns) cells.push(<td key="padding" colSpan={totalColumns - columns.length}/>);
    return cells;
  }

  return <div className="timetable-view-stack">
    <section className="card timetable-card">
    <div className="timetable-heading">
      <div><h2>Weekly class timetable</h2><p>{varyingBreaks ? `${semesterName}: break times vary by day.` : breaks.length ? breaks.map(pause => `${pause.label} after Hour ${pause.afterHour}`).join(" · ") : semesterName} Monday to Friday.</p></div>
      <div className="timetable-actions">
        {editing ? <>
          <button className="button button-quiet" onClick={cancelEditing}>Cancel</button>
          <button className="button button-primary" onClick={save}><Icon name="check"/>Save timetable</button>
        </> : <button className="button button-quiet" onClick={beginEditing}><Icon name="edit"/>Edit timetable</button>}
      </div>
    </div>
    {semesterAcademicProfile?.timetableReviewed === false && <div className="timetable-empty-subjects"><span>Review the imported timetable before whole-day marking.</span><button className="button button-primary" onClick={beginEditing}>Review timetable</button></div>}
    <div className="timetable-manual-callout" role="note"><Icon name="calendar"/><div><strong>{activeEntries.length ? "Keep your Attendly timetable up to date" : "Fill this timetable manually"}</strong><p>{template ? "Subjects and timetable are prefilled from the college schedule for new semesters. Please verify subjects, lab batches and breaks against your official timetable and correct any errors before marking attendance. Whole-day attendance skips free and timetable-only periods." : "No matching built-in timetable is available. Add subjects and fill your timetable manually."}</p></div></div>
    {template && !activeEntries.length && <div className="timetable-empty-subjects"><label className="field-label">Batch<select value={importBatch} onChange={event => setImportBatch(event.target.value as "1" | "2" | "")}><option value="">Choose batch</option><option value="1">1st batch</option><option value="2">2nd batch</option></select></label><button className="button button-primary" disabled={!importBatch} onClick={() => { if (importBatch) { onImport(Number(importBatch) as 1 | 2); setDrafts(current => { const next = { ...current }; delete next[semesterId]; return next; }); setEditingSemesters(current => ({ ...current, [semesterId]: false })); } }}>Use college timetable</button></div>}
    {template && template.warnings.length > 0 && <details className="timetable-manual-callout"><summary>Items to verify against the official timetable</summary><ul>{template.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
    {!activeSubjects.length && <div className="timetable-empty-subjects"><span>Add subjects before filling out your weekly schedule.</span><button className="text-link" onClick={onAddSubject}><Icon name="plus"/>Add a subject</button></div>}
    {editing && semesterAcademicProfile && <details className="timetable-manual-callout"><summary>Edit lunch and break positions</summary><div className="signup-profile-grid">{timetableDays.map(day => <div key={day.weekday}><strong>{day.label}</strong>{(["Lunch", "Break"] as const).map(label => <label className="field-label" key={label}>{label}<select value={(customBreaks[day.weekday] ?? template?.dayBreaks?.[day.weekday] ?? breaks).find(pause => pause.label === label)?.afterHour ?? 0} onChange={event => {
      const afterHour = Number(event.target.value);
      const pauses = (customBreaks[day.weekday] ?? template?.dayBreaks?.[day.weekday] ?? breaks).filter(pause => pause.label !== label);
      if (afterHour) pauses.push({ label, afterHour });
      setBreakDrafts(current => ({ ...current, [semesterId]: { ...customBreaks, [day.weekday]: pauses.sort((a, b) => a.afterHour - b.afterHour) } }));
    }}><option value={0}>None</option>{Array.from({ length: hourCount - 1 }, (_, index) => <option key={index + 1} value={index + 1}>After hour {index + 1}</option>)}</select></label>)}</div>)}</div></details>}
    <div className="timetable-scroll" tabIndex={0} aria-label="Weekly timetable. Scroll horizontally to view all hours and breaks.">
      <table className="timetable-table">
        <colgroup><col className="timetable-day-column"/>{Array.from({length: totalColumns}, (_, index) => <col className={!varyingBreaks && columns[index]?.kind === "break" ? "timetable-break-column" : "timetable-hour-slot-column"} key={index}/>)}</colgroup>
        <thead><tr><th className="timetable-day-heading" scope="col">Day</th>{varyingBreaks ? <th colSpan={totalColumns}>Daily periods and breaks</th> : columns.map((column, index) => <th className={column.kind === "break" ? `timetable-break-heading ${column.label.toLowerCase()}` : "timetable-hour-heading"} scope="col" key={`${column.kind}-${index}`}>{column.kind === "hour" ? <>Hour <span>{column.hour}</span></> : column.label}</th>)}</tr></thead>
        <tbody>{timetableDays.map((day) => <tr key={day.weekday}>
          <th className="timetable-day-label" scope="row">{day.label}</th>
          {renderDaySlots(day)}
        </tr>)}</tbody>
      </table>
    </div>
    {referenceSubjects.length > 0 && <table className="timetable-reference" aria-label="Subject reference">
      <thead><tr><th scope="col">Subject code</th><th scope="col">Subject name</th></tr></thead>
      <tbody>{referenceSubjects.map((subject) => <tr key={subject.id}>
        <th scope="row">{subject.code.trim() || "—"}</th>
        <td>{subject.name}{subject.archived ? " (archived)" : ""}</td>
      </tr>)}</tbody>
    </table>}
    </section>
  </div>;
}

type PlannerScope = "overall" | "subject";
type PlannerForecast = { upcoming: string; attending: string };
const emptyPlannerForecast: PlannerForecast = { upcoming: "", attending: "" };

function parsePlannerCount(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : null;
}

function normalizePlannerCount(value: string, maximum = Number.POSITIVE_INFINITY): string {
  if (value.trim() === "") return "";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? String(Math.max(0, Math.min(maximum, Math.trunc(parsed)))) : "";
}

function PlannerView({ subjects, records, overallTarget }: {
  subjects: Subject[]; records: AttendanceRecord[]; overallTarget: number;
}) {
  const [scope, setScope] = useState<PlannerScope>("overall");
  const [selectedSubjectId, setSelectedSubjectId] = useState(subjects[0]?.id ?? "");
  const [overallForecast, setOverallForecast] = useState<PlannerForecast>(emptyPlannerForecast);
  const [subjectForecasts, setSubjectForecasts] = useState<Record<string, PlannerForecast>>({});
  const selectedSubject = subjects.find((subject) => subject.id === selectedSubjectId) ?? subjects[0];
  const activeForecast = scope === "overall"
    ? overallForecast
    : selectedSubject ? subjectForecasts[selectedSubject.id] ?? emptyPlannerForecast : emptyPlannerForecast;
  const futureClasses = parsePlannerCount(activeForecast.upcoming);
  const plannedAttendances = parsePlannerCount(activeForecast.attending);
  const overallCurrent = getTotals(records);
  const effectiveOverallTarget = Math.max(80, overallTarget);
  const current = scope === "overall"
    ? overallCurrent
    : selectedSubject ? getSubjectTotals(records, selectedSubject.id) : getTotals([]);
  const target = scope === "overall" ? Math.max(80, overallTarget) : Math.max(75, selectedSubject?.requiredAttendance ?? 75);
  const targetName = scope === "overall" ? `${target}% overall` : `${target}% for ${selectedSubject?.name ?? "this subject"}`;
  const attendAllScenario = futureClasses === null ? null : afterAttending(current, futureClasses);
  const missAllScenario = futureClasses === null ? null : afterMissing(current, futureClasses);
  const neededInWindow = futureClasses === null ? null : classesToAttendWithinUpcoming(current, target, futureClasses);
  const consecutiveNeeded = classesNeeded(current, target);
  const plannedProjection = futureClasses !== null && plannedAttendances !== null && current.conducted + futureClasses > 0
    ? ((current.attended + Math.min(plannedAttendances, futureClasses)) / (current.conducted + futureClasses)) * 100
    : null;
  const overallPlanned = futureClasses !== null && plannedAttendances !== null && overallCurrent.conducted + futureClasses > 0
    ? ((overallCurrent.attended + Math.min(plannedAttendances, futureClasses)) / (overallCurrent.conducted + futureClasses)) * 100
    : null;

  function updateForecast(update: Partial<PlannerForecast>) {
    if (scope === "overall") {
      setOverallForecast((forecast) => ({ ...forecast, ...update }));
      return;
    }
    if (!selectedSubject) return;
    setSubjectForecasts((forecasts) => ({
      ...forecasts,
      [selectedSubject.id]: { ...(forecasts[selectedSubject.id] ?? emptyPlannerForecast), ...update },
    }));
  }

  function updateUpcoming(value: string) {
    const upcoming = normalizePlannerCount(value);
    const upcomingCount = parsePlannerCount(upcoming);
    const existingPlanned = parsePlannerCount(activeForecast.attending);
    updateForecast({
      upcoming,
      attending: existingPlanned === null || upcomingCount === null
        ? ""
        : String(Math.min(existingPlanned, upcomingCount)),
    });
  }

  function updatePlannedAttendance(value: string) {
    const maximum = futureClasses ?? Number.POSITIVE_INFINITY;
    updateForecast({ attending: normalizePlannerCount(value, maximum) });
  }

  const neededValue = futureClasses === null
    ? "Enter periods"
    : futureClasses === 0
      ? "No periods"
      : neededInWindow === null
        ? "Not reachable"
        : neededInWindow > futureClasses
          ? `Not within ${futureClasses}`
          : `${neededInWindow} of ${futureClasses}`;
  const neededDescription = futureClasses === null
    ? "Enter the upcoming period count to calculate how many you should attend."
    : futureClasses === 0
      ? "Enter at least one upcoming period to calculate this target."
      : neededInWindow === null
        ? "A 100% target cannot be reached after a previous absence."
        : neededInWindow > futureClasses
          ? consecutiveNeeded === null
            ? `Even attending all ${futureClasses} cannot restore ${target}%.`
            : `Attend all ${futureClasses}, then ${Math.max(0, consecutiveNeeded - futureClasses)} more consecutively to reach ${target}%.`
          : neededInWindow === 0
            ? `You can miss all ${futureClasses} and remain at or above ${target}%.`
            : `Attend at least ${neededInWindow} of these ${futureClasses}; the remaining ${futureClasses - neededInWindow} can be missed.`;

  return <div className="planner-grid">
    <section className="card planner-controls">
      <div className="card-heading"><div><h2>Plan your attendance</h2><p>Choose an overall or subject-wise forecast, then enter the periods you want to plan for.</p></div><span className="metric-icon"><Icon name="target"/></span></div>
      <div className="planner-scope-row">
        <div className="planner-mode-field"><span>Plan scope</span><div className="planner-scope-switch" role="group" aria-label="Attendance plan scope">
          <button type="button" className={scope === "overall" ? "button button-primary" : "button button-quiet"} aria-pressed={scope === "overall"} onClick={() => setScope("overall")}>Overall</button>
          <button type="button" className={scope === "subject" ? "button button-primary" : "button button-quiet"} aria-pressed={scope === "subject"} onClick={() => setScope("subject")} disabled={subjects.length === 0}>Subject-wise</button>
        </div></div>
        {scope === "subject" && <label className="field-label planner-subject-field">Subject
          <select value={selectedSubject?.id ?? ""} onChange={(event) => setSelectedSubjectId(event.target.value)}>
            {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
          </select>
        </label>}
      </div>
      {scope === "subject" && !selectedSubject ? <div className="planner-empty">Add a subject before creating a subject-wise plan.</div> : <>
        <div className="planner-control-row">
          <div className="planner-current"><span>Current {scope === "overall" ? "overall attendance" : "subject attendance"}</span><strong>{formatPercentage(current.percentage)}</strong><span>{current.attended} attended / {current.conducted} conducted periods</span></div>
          <label className="field-label planner-upcoming-field">Upcoming periods
            <input type="number" min="0" placeholder="Enter a count" value={activeForecast.upcoming} onChange={(event) => updateUpcoming(event.target.value)}/>
            <small>Leave blank until you know how many periods to plan for.</small>
          </label>
          <label className="field-label planner-upcoming-field">Plan to attend
            <input type="number" min="0" max={futureClasses ?? undefined} placeholder="Optional" value={activeForecast.attending} disabled={futureClasses === null} onChange={(event) => updatePlannedAttendance(event.target.value)}/>
            <small>Optional. Remaining periods count as missed in your plan.</small>
          </label>
        </div>
      </>}
    </section>

    {!(scope === "subject" && !selectedSubject) && <div className="planner-results">
      <div className="card planner-result"><div className="overline">{futureClasses === null ? "ATTEND ALL UPCOMING" : `ATTEND ALL ${futureClasses}`}</div><strong>{futureClasses === null ? "—" : futureClasses === 0 ? "No periods" : formatPercentage(attendAllScenario)}</strong><p>{futureClasses === null ? "Enter a period count for this forecast." : scope === "overall" ? "Projected overall attendance if you attend every upcoming period." : `Projected ${selectedSubject?.name} attendance if you attend every upcoming period.`}</p></div>
      <div className="card planner-result"><div className="overline">{futureClasses === null ? "MISS ALL UPCOMING" : `MISS ALL ${futureClasses}`}</div><strong>{futureClasses === null ? "—" : futureClasses === 0 ? "No periods" : formatPercentage(missAllScenario)}</strong><p>{futureClasses === null ? "Enter a period count for this forecast." : scope === "overall" ? "Projected overall attendance if you miss every upcoming period." : `Projected ${selectedSubject?.name} attendance if you miss every upcoming period.`}</p></div>
      <div className="card planner-result"><div className="overline">ATTEND TO MEET {targetName.toUpperCase()}</div><strong>{neededValue}</strong><p>{neededDescription}</p></div>
      <div className="card planner-result"><div className="overline">YOUR PLANNED OUTCOME</div><strong>{futureClasses === null ? "Enter periods" : plannedAttendances === null ? "Set your plan" : `${Math.min(plannedAttendances, futureClasses)} of ${futureClasses}`}</strong><p>{plannedProjection === null ? "Set both counts to see the projected attendance for your plan." : `${formatPercentage(plannedProjection)} after attending ${Math.min(plannedAttendances ?? 0, futureClasses ?? 0)} and missing ${(futureClasses ?? 0) - Math.min(plannedAttendances ?? 0, futureClasses ?? 0)} periods.`}</p></div>
      {scope === "subject" && <div className="card planner-result" aria-label="Overall impact of the subject plan">
        <div className="overline">OVERALL IMPACT · {effectiveOverallTarget}% TARGET</div>
        <strong>{formatPercentage(overallPlanned)}</strong>
        {overallPlanned === null && <p>Enter upcoming periods and your planned attendance to see the overall percentage.</p>}
      </div>}
    </div>}
  </div>;
}

function LeavePlanner({ semesterId, subjects, records, timetable, overallTarget, needsReview, onTimetable }: {
  semesterId: string;
  subjects: Subject[];
  records: AttendanceRecord[];
  timetable: TimetableEntry[];
  overallTarget: number;
  needsReview: boolean;
  onTimetable: () => void;
}) {
  const today = dateKey(new Date());
  const [selectedDate, setSelectedDate] = useState("");
  const [leaveDates, setLeaveDates] = useState<string[]>([]);
  const [error, setError] = useState("");
  const eligibleIds = new Set(subjects.filter(subject => !subject.archived && subject.attendanceApplicable !== false).map(subject => subject.id));
  const schedule = timetable.filter(entry => entry.semesterId === semesterId && eligibleIds.has(entry.subjectId));
  const days = leaveDates.map(date => {
    const weekday = localDate(date).getDay();
    const counts = new Map<string, number>();
    const recorded = new Map<string, number>();
    for (const record of records) {
      if (record.date === date) recorded.set(record.subjectId, (recorded.get(record.subjectId) ?? 0) + record.periods);
    }
    for (const entry of schedule.filter(entry => entry.weekday === weekday)) {
      counts.set(entry.subjectId, (counts.get(entry.subjectId) ?? 0) + 1);
    }
    const scheduled = [...counts.values()].reduce((total, count) => total + count, 0);
    for (const [subjectId, count] of counts) {
      counts.set(subjectId, Math.max(0, count - (recorded.get(subjectId) ?? 0)));
    }
    return { date, counts, scheduled, missed: [...counts.values()].reduce((total, count) => total + count, 0) };
  });
  const missedBySubject = new Map<string, number>();
  for (const day of days) {
    for (const [subjectId, periods] of day.counts) missedBySubject.set(subjectId, (missedBySubject.get(subjectId) ?? 0) + periods);
  }
  const missed = days.reduce((total, day) => total + day.missed, 0);
  const current = getTotals(records);
  const projected = afterMissing(current, missed);
  const lastLeaveDate = leaveDates.at(-1);
  const attendedBySubject = new Map<string, number>();
  if (lastLeaveDate && lastLeaveDate >= today) {
    // Count recurring weekdays by complete weeks and the remaining days.
    // This also keeps long-range plans fast without iterating over every date.
    const dayCount = Math.round((Date.parse(lastLeaveDate) - Date.parse(today)) / 86_400_000) + 1;
    const fullWeeks = Math.floor(dayCount / 7);
    const remainder = dayCount % 7;
    const firstWeekday = localDate(today).getDay();
    const weeklyCounts = new Map<number, Map<string, number>>();
    for (const entry of schedule) {
      const weekdayCounts = weeklyCounts.get(entry.weekday) ?? new Map<string, number>();
      weekdayCounts.set(entry.subjectId, (weekdayCounts.get(entry.subjectId) ?? 0) + 1);
      weeklyCounts.set(entry.weekday, weekdayCounts);
    }
    for (const [weekday, counts] of weeklyCounts) {
      const occurrences = fullWeeks + ((weekday - firstWeekday + 7) % 7 < remainder ? 1 : 0);
      for (const [subjectId, periods] of counts) {
        attendedBySubject.set(subjectId, (attendedBySubject.get(subjectId) ?? 0) + periods * occurrences);
      }
    }
    const recordedByDate = new Map<string, Map<string, number>>();
    for (const record of records) {
      if (record.date < today || record.date > lastLeaveDate) continue;
      const dateCounts = recordedByDate.get(record.date) ?? new Map<string, number>();
      dateCounts.set(record.subjectId, (dateCounts.get(record.subjectId) ?? 0) + record.periods);
      recordedByDate.set(record.date, dateCounts);
    }
    for (const [date, counts] of recordedByDate) {
      const scheduled = weeklyCounts.get(localDate(date).getDay());
      for (const [subjectId, count] of counts) {
        const alreadyCounted = Math.min(count, scheduled?.get(subjectId) ?? 0);
        attendedBySubject.set(subjectId, (attendedBySubject.get(subjectId) ?? 0) - alreadyCounted);
      }
    }
    for (const [subjectId, periods] of missedBySubject) {
      attendedBySubject.set(subjectId, Math.max(0, (attendedBySubject.get(subjectId) ?? 0) - periods));
    }
  }
  const additionalAttended = [...attendedBySubject.values()].reduce((total, periods) => total + periods, 0);
  const projectedThroughDate = current.conducted + missed + additionalAttended === 0
    ? null
    : (current.attended + additionalAttended) / (current.conducted + missed + additionalAttended) * 100;

  function addDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedDate || selectedDate < today || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate) || dateKey(localDate(selectedDate)) !== selectedDate) {
      setError("Select a valid date from today onward.");
      return;
    }
    if (leaveDates.includes(selectedDate)) {
      setError("This date is already in your plan.");
      return;
    }
    setLeaveDates(current => [...current, selectedDate].sort());
    setSelectedDate("");
    setError("");
  }

  return <section className="card leave-planner">
    <div className="card-heading"><div><h2>Leave planner</h2><p>Choose the exact dates you plan to miss classes.</p></div></div>
    {!schedule.length || needsReview ? <div className="planner-empty">
      {needsReview ? "Review and save your imported timetable before planning leave." : "Set up your weekly timetable to calculate leave impact."}
      <button className="text-link" onClick={onTimetable}>Open timetable <Icon name="arrow"/></button>
    </div> : <>
      <form className="leave-date-form" onSubmit={addDate}>
        <label className="field-label">Leave date<input type="date" min={today} required value={selectedDate} onChange={event => { setSelectedDate(event.target.value); setError(""); }}/></label>
        <button className="button button-primary" type="submit"><Icon name="plus"/>Add date</button>
      </form>
      {error && <p role="alert" className="form-message form-error">{error}</p>}
      {days.length > 0 && <>
        <div className="leave-date-list">
          {days.map(day => <div className="leave-date-item" key={day.date}><div><strong>{formatDay(day.date)}, {formatDate(day.date)}</strong><small>{day.missed} upcoming {day.missed === 1 ? "period" : "periods"} missed{day.scheduled > day.missed ? " · previously recorded periods excluded" : day.scheduled === 0 ? " · no scheduled classes" : ""}</small></div><button type="button" className="icon-button" aria-label={`Remove ${day.date}`} onClick={() => setLeaveDates(current => current.filter(date => date !== day.date))}><Icon name="close"/></button></div>)}
        </div>
        <button type="button" className="text-link" onClick={() => { setLeaveDates([]); setError(""); }}>Clear dates</button>
        <div className="planner-results leave-results">
          <div className="card planner-result"><div className="overline">LEAVE DAYS</div><strong>{days.length}</strong><p>{missed} additional missed periods</p></div>
          <div className="card planner-result"><div className="overline">CURRENT OVERALL</div><strong>{formatPercentage(current.percentage)}</strong></div>
          <div className="card planner-result"><div className="overline">OVERALL AFTER LEAVE</div><strong>{formatPercentage(projected)}</strong><p>{current.attended} of {current.conducted + missed} periods attended · {overallTarget}% target</p><StatusPill health={getHealth(projected, overallTarget)}/></div>
          <div className="card planner-result"><div className="overline">OVERALL IF ATTENDING OTHER DAYS</div><strong>{formatPercentage(projectedThroughDate)}</strong><p>{additionalAttended} additional attended periods through {lastLeaveDate ? formatDate(lastLeaveDate) : ""}. {current.attended + additionalAttended} of {current.conducted + missed + additionalAttended} periods attended.</p><StatusPill health={getHealth(projectedThroughDate, overallTarget)}/></div>
        </div>
        <div className="report-table-wrap" tabIndex={0} aria-label="Subject attendance after leave"><table className="report-table">
          <thead><tr><th>Subject</th><th>Periods missed</th><th>Periods to attend</th><th>Current</th><th>Leave only</th><th>After attending other days</th><th>Target</th><th>Standing</th></tr></thead>
          <tbody>{subjects.map(subject => {
            const totals = getSubjectTotals(records, subject.id);
            const absent = missedBySubject.get(subject.id) ?? 0;
            const percentage = afterMissing(totals, absent);
            const present = attendedBySubject.get(subject.id) ?? 0;
            const conducted = totals.conducted + absent + present;
            const throughDate = conducted === 0 ? null : (totals.attended + present) / conducted * 100;
            return <tr key={subject.id}><td><strong>{subject.name}</strong></td><td>{absent}</td><td>{present}</td><td>{formatPercentage(totals.percentage)}</td><td>{formatPercentage(percentage)}</td><td>{formatPercentage(throughDate)}</td><td>{subject.requiredAttendance}%</td><td><StatusPill health={getHealth(throughDate, subject.requiredAttendance)}/></td></tr>;
          })}</tbody>
        </table></div>
      </>}
      <p className="planner-rule-note">The leave-only estimate counts missed classes on selected dates. The working-day estimate assumes you attend every remaining scheduled period from today through the last selected leave date. Already recorded periods, weekends, free periods and subjects without attendance are excluded from new projections. Holidays or timetable changes may affect the actual result.</p>
    </>}
  </section>;
}

function ReportsView({ subjects, records, totals, target, subjectId, onSubjectChange, onExport }: { subjects: Subject[]; records: AttendanceRecord[]; totals: ReturnType<typeof getTotals>; target: number; subjectId: string; onSubjectChange: (id: string) => void; onExport: () => void }) {
  const selectedSubject = subjects.find((subject) => subject.id === subjectId);
  const reportSubjects = selectedSubject ? [selectedSubject] : subjects;
  const reportTotals = selectedSubject ? getSubjectTotals(records, selectedSubject.id) : totals;
  const reportTarget = selectedSubject ? Math.max(75, selectedSubject.requiredAttendance) : Math.max(80, target);
  const belowTarget = subjects.filter((subject) => {
    const summary = getSubjectTotals(records, subject.id);
    return summary.percentage !== null && summary.percentage < subject.requiredAttendance;
  }).length;
  return <>
    <section className="card report-controls">
      <label className="field-label">Report for<select value={subjectId} onChange={(event) => onSubjectChange(event.target.value)}><option value="">Overall attendance · all subjects</option>{subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}{subject.code ? ` · ${subject.code}` : ""}</option>)}</select></label>
    </section>
    <div className="report-summary">
      <div className="card report-summary-card"><span>{selectedSubject ? `${selectedSubject.name} attendance` : "Overall attendance"}</span><strong>{formatPercentage(reportTotals.percentage)}</strong></div>
      <div className="card report-summary-card"><span>Periods attended</span><strong>{reportTotals.attended} <small>/ {reportTotals.conducted}</small></strong></div>
      <div className="card report-summary-card"><span>{selectedSubject ? "Required attendance" : "Subjects under target"}</span><strong>{selectedSubject ? `${reportTarget}%` : belowTarget}{!selectedSubject && <small> / {subjects.length}</small>}</strong></div>
    </div>
    <section className="card report-card">
      <div className="report-heading"><div><h2>{selectedSubject ? `${selectedSubject.name} report` : "Subject summary"}</h2><p>Calculated from all date-wise class records</p></div><button className="button button-quiet" onClick={onExport}><Icon name="download"/>Download CSV</button></div>
      {subjects.length ? <div className="report-table-wrap" tabIndex={0} aria-label="Subject attendance report. Scroll horizontally to view all columns."><table className="report-table"><thead><tr><th>Subject</th><th>Attended</th><th>Conducted</th><th>Attendance</th><th>Required</th><th>Standing</th></tr></thead><tbody>
        {reportSubjects.map((subject) => {
          const summary = getSubjectTotals(records, subject.id);
          const health = getHealth(summary.percentage, subject.requiredAttendance);
          return <tr key={subject.id}><td><span className="report-subject">{subject.name}</span></td><td>{summary.attended}</td><td>{summary.conducted}</td><td><strong>{formatPercentage(summary.percentage)}</strong></td><td>{subject.requiredAttendance}%</td><td><StatusPill health={health}/></td></tr>;
        })}
      </tbody>{!selectedSubject && <tfoot><tr><td><strong>Overall · weighted</strong></td><td><strong>{totals.attended}</strong></td><td><strong>{totals.conducted}</strong></td><td><strong>{formatPercentage(totals.percentage)}</strong></td><td>{target}%</td><td><StatusPill health={getHealth(totals.percentage, target)}/></td></tr></tfoot>}</table></div> : <EmptyState title="Nothing to report yet" copy="Add subjects and class records to build your semester report."/>}
    </section>
    {selectedSubject && <section className="card report-card report-history">
      <div className="report-heading"><div><h2>Date-wise attendance</h2><p>Class records for {selectedSubject.name}</p></div></div>
      {records.some((record) => record.subjectId === selectedSubject.id) ? <div className="report-table-wrap" tabIndex={0} aria-label="Date-wise attendance report. Scroll horizontally to view all columns."><table className="report-table"><thead><tr><th>Date</th><th>Day</th><th>Attended</th><th>Conducted</th><th>Status</th></tr></thead><tbody>{records.filter((record) => record.subjectId === selectedSubject.id).sort((a, b) => b.date.localeCompare(a.date)).map((record) => <tr key={record.id}><td>{formatDate(record.date)}</td><td>{formatDay(record.date)}</td><td>{record.attended}</td><td>{record.periods}</td><td>{getRecordStatus(record)}</td></tr>)}</tbody></table></div> : <EmptyState title="No class records yet" copy="Mark attendance for this subject to see its date-wise report."/>}
    </section>}
    <section className="report-note"><Icon name="target"/><p>Overall attendance is calculated as total periods attended divided by total periods conducted. Subject percentages are shown individually and are not averaged to make the overall figure.</p></section>
  </>;
}

function SemestersView({ semesters, activeSemesterId, onActivate, onArchive, onCreate }: { semesters: Semester[]; activeSemesterId: string; onActivate: (id: string) => void; onArchive: (semester: Semester) => void; onCreate: () => void }) {
  const activeCount = semesters.filter((semester) => !semester.archived).length;
  return <>
    <section className="semester-list">{semesters.map((semester) => <article className={`card semester-row ${semester.archived ? "archived" : ""}`} key={semester.id}>
      <div className="semester-info"><span className="semester-symbol"><Icon name="layers"/></span><div><strong>{semester.name}{semester.id === activeSemesterId && <span className="active-term-tag">Active</span>}{semester.archived && <span className="archived-term-tag">Archived</span>}</strong><span>{semester.startDate ? formatDate(semester.startDate, { month: "short", year: "numeric" }) : "Start date not set"}{semester.endDate ? ` — ${formatDate(semester.endDate, { month: "short", year: "numeric" })}` : " — End date not set"}</span></div></div>
      <div className="semester-actions">{!semester.archived && semester.id === activeSemesterId && <span className="semester-current"><Icon name="check-circle"/> Current</span>}{!semester.archived && semester.id !== activeSemesterId && <button className="button button-quiet" onClick={() => onActivate(semester.id)}>Set active</button>}<button className={`button ${semester.archived ? "button-quiet" : "button-danger"}`} disabled={!semester.archived && activeCount <= 1} title={!semester.archived && activeCount <= 1 ? "Create or restore another active semester first" : undefined} onClick={() => onArchive(semester)}>{semester.archived ? "Restore" : "Archive"}</button></div>
    </article>)}</section>
    <div className="semester-help"><div><strong>Keep each term separate</strong><p>Archived terms stay saved with their subjects, timetable, and attendance history. Restore a term whenever you need it.</p></div><button className="button button-primary" onClick={onCreate}><Icon name="plus"/>Create semester</button></div>
  </>;
}

function SettingsView({ settings, preview, onSave, onDeleteAccount }: {
  settings: WorkspaceSettings; preview: boolean; onSave: (settings: WorkspaceSettings) => void; onDeleteAccount: () => void;
}) {
  const [draft, setDraft] = useState(settings);
  useEffect(() => setDraft(settings), [settings]);
  return <div className="settings-layout">
    <section className="card settings-card"><h2>Attendance targets</h2><p>Keep these floors at or above your institution’s minimums.</p>
      <label className="settings-field"><span><strong>Overall minimum</strong><span>Weighted across all active subjects. Minimum floor: 80%.</span></span><input type="number" min="80" max="100" value={draft.overallTarget} onChange={(event) => setDraft({ ...draft, overallTarget: Math.max(80, Math.min(100, Number(event.target.value) || 80)) })}/></label>
      <label className="settings-field"><span><strong>Default subject minimum</strong><span>Used when adding a new subject. Minimum floor: 75%.</span></span><input type="number" min="75" max="100" value={draft.defaultSubjectTarget} onChange={(event) => setDraft({ ...draft, defaultSubjectTarget: Math.max(75, Math.min(100, Number(event.target.value) || 75)) })}/></label>
      <div className="settings-note">You can raise a specific subject’s target from its subject card. The overall calculation stays weighted by periods attended and conducted.</div>
    </section>
    <section className="card settings-card"><h2>Appearance and data</h2><p>Choose how Attendly looks on this device.</p>
      <label className="settings-field"><span><strong>Color theme</strong><span>Applies to your dashboard in this browser.</span></span><select className="setting-select" value={draft.theme} onChange={(event) => setDraft({ ...draft, theme: event.target.value as WorkspaceSettings["theme"] })}><option value="light">Light</option><option value="dark">Dark</option></select></label>
      <div className="settings-note">{process.env.NEXT_PUBLIC_SUPABASE_URL ? "Your attendance, subjects, semesters, timetable, and targets sync to your Supabase account. Row-level security keeps each student’s data private." : "This front-end preview saves attendance in this browser only. Connect Supabase Auth and PostgreSQL before using it for real records."}</div>
      <PublicLegalLinks className="settings-legal-links" />
      <button className="button button-primary settings-save" onClick={() => onSave(draft)}><Icon name="check"/>Save settings</button>
    </section>
    <FeedbackForm preview={preview} />
    <section className="card settings-card delete-account-card"><h2>Delete account</h2><p>Remove your account and workspace. Feedback messages may remain without a link to your account.</p>
      <div className="settings-note">This deletes your attendance, subjects, semesters, timetable, and account profile. You’ll confirm your password before deletion.</div>
      <button className="button button-danger settings-save" disabled={preview} onClick={onDeleteAccount}><Icon name="archive"/>{preview ? "Unavailable in preview" : "Delete account and data"}</button>
    </section>
  </div>;
}

function DeleteAccountModal({ onClose, onConfirm }: { onClose: () => void; onConfirm: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const modalRef = useModalFocus(() => { if (!busy) onClose(); });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (confirmation !== "DELETE") {
      setError('Type DELETE exactly to confirm permanent account deletion.');
      return;
    }
    setBusy(true);
    try {
      await onConfirm(password);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Your account could not be deleted. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="modal confirm-modal" ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="delete-account-title">
      <div className="modal-header"><div><h2 id="delete-account-title">Delete your account?</h2><p>This permanently erases your account and all saved attendance data.</p></div><button className="icon-button modal-close" type="button" onClick={onClose} disabled={busy} aria-label="Close dialog"><Icon name="close"/></button></div>
      <form className="modal-form" onSubmit={submit}>
        <label className="field-label">Current password<input type="password" autoComplete="current-password" required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)}/></label>
        <label className="field-label">Type DELETE to confirm<input autoComplete="off" required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder="DELETE"/></label>
        {error && <p className="form-message form-error" role="alert">{error}</p>}
        <div className="modal-actions"><button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>Keep my account</button><button className="button button-danger" type="submit" disabled={busy || confirmation !== "DELETE"}>{busy ? "Deleting…" : "Delete permanently"}</button></div>
      </form>
    </section>
  </div>;
}

function AttendanceModal({
  subjects, initialRecord, initialSubjectId, initialDate, onClose, onSave,
}: {
  subjects: Subject[]; initialRecord?: AttendanceRecord; initialSubjectId?: string; initialDate?: string;
  onClose: () => void; onSave: (record: AttendanceRecord) => void;
}) {
  const initialStatus = initialRecord ? getRecordStatus(initialRecord) : "present";
  const initialSubjectIdValue = initialRecord?.subjectId ?? initialSubjectId ?? subjects[0]?.id ?? "";
  const [subjectId, setSubjectId] = useState(initialSubjectIdValue);
  const [date, setDate] = useState(initialRecord?.date ?? initialDate ?? dateKey(new Date()));
  const [periods, setPeriods] = useState(initialRecord?.periods ?? 1);
  const [status, setStatus] = useState<"present" | "absent" | "partial">(initialStatus);
  const [attended, setAttended] = useState(initialRecord?.attended ?? 1);
  const [error, setError] = useState("");
  const modalRef = useModalFocus(onClose);

  function changePeriods(value: number) {
    const next = Math.max(1, Math.min(12, value || 1));
    setPeriods(next);
    if (status === "present") setAttended(next);
    else if (status === "absent") setAttended(0);
    else setAttended((current) => Math.min(current, next));
  }
  function changeStatus(value: "present" | "absent" | "partial") {
    setStatus(value);
    if (value === "present") setAttended(periods);
    if (value === "absent") setAttended(0);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!subjectId) { setError("Choose a subject first."); return; }
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { setError("Choose a valid class date."); return; }
    if (periods < 1 || periods > 12) { setError("Periods must be between 1 and 12."); return; }
    const countAttended = status === "present" ? periods : status === "absent" ? 0 : attended;
    if (countAttended < 0 || countAttended > periods) { setError("Attended periods must be between 0 and the total periods."); return; }
    onSave({
      id: initialRecord?.id ?? createId(),
      subjectId,
      date,
      periods,
      attended: countAttended,
      ...(initialRecord?.note ? { note: initialRecord.note } : {}),
    });
  }

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal" ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="attendance-modal-title">
      <div className="modal-header"><div><h2 id="attendance-modal-title">{initialRecord ? "Edit class record" : "Mark single subject"}</h2><p>Save the class against its date and subject.</p></div><button className="icon-button modal-close" onClick={onClose} aria-label="Close dialog"><Icon name="close"/></button></div>
      <form className="modal-form" onSubmit={submit}>
        <label className="field-label">Subject
          <select required value={subjectId} onChange={(event) => setSubjectId(event.target.value)}>
            {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}{subject.archived ? " · archived" : ""}</option>)}
          </select>
        </label>
        <label className="field-label">Class date<input type="date" required value={date} onChange={(event) => setDate(event.target.value)}/></label>
        <div className="form-two-col">
          <label className="field-label">Periods conducted<input type="number" min="1" max="12" required value={periods} onChange={(event) => changePeriods(Number(event.target.value))}/></label>
          <label className="field-label">Attendance status<select value={status} onChange={(event) => changeStatus(event.target.value as "present" | "absent" | "partial")}><option value="present">Present</option><option value="absent">Absent</option><option value="partial">Partially attended</option></select></label>
        </div>
        {status === "partial" && <label className="field-label">Periods attended<input type="number" min="0" max={periods} value={attended} onChange={(event) => setAttended(Math.max(0, Math.min(periods, Number(event.target.value) || 0)))}/></label>}
        {date && <p className="modal-helper">This record will appear under <strong>{formatDay(date)}, {formatDate(date)}</strong>.</p>}
        {error && <p className="form-message form-error" role="alert">{error}</p>}
        <div className="modal-actions"><button type="button" className="button button-quiet" onClick={onClose}>Cancel</button><button className="button button-primary" type="submit"><Icon name="check"/>{initialRecord ? "Save changes" : "Save attendance"}</button></div>
      </form>
    </section>
  </div>;
}

function WholeDayAttendanceModal({ subjects, records, timetable, semesterId, initialDate, onClose, onSave }: {
  subjects: Subject[]; records: AttendanceRecord[]; timetable: TimetableEntry[]; semesterId: string; initialDate?: string;
  onClose: () => void; onSave: (date: string, status: "present" | "absent") => void;
}) {
  const [date, setDate] = useState(initialDate ?? dateKey(new Date()));
  const modalRef = useModalFocus(onClose);
  const weekday = date ? localDate(date).getDay() : -1;
  const activeSubjectIds = new Set(subjects.map((subject) => subject.id));
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));
  const periodsBySubject = new Map<string, Set<number>>();
  for (const entry of timetable) {
    if (entry.semesterId !== semesterId || entry.weekday !== weekday || !activeSubjectIds.has(entry.subjectId)) continue;
    const hours = periodsBySubject.get(entry.subjectId) ?? new Set<number>();
    hours.add(entry.hour);
    periodsBySubject.set(entry.subjectId, hours);
  }
  const scheduledSubjects = [...periodsBySubject.entries()]
    .map(([subjectId, hours]) => ({ subject: subjectById.get(subjectId), hours: [...hours].sort((a, b) => a - b) }))
    .filter((entry): entry is { subject: Subject; hours: number[] } => Boolean(entry.subject))
    .sort((a, b) => a.hours[0] - b.hours[0]);
  const scheduledIds = new Set(scheduledSubjects.map(({ subject }) => subject.id));
  const existingScheduledRecords = records.filter((record) => record.date === date && scheduledIds.has(record.subjectId));
  const totalPeriods = scheduledSubjects.reduce((sum, entry) => sum + entry.hours.length, 0);

  return <div className="modal-backdrop day-attendance-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal day-attendance-modal" ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="whole-day-modal-title">
      <div className="modal-header"><div><h2 id="whole-day-modal-title">Mark attendance for a whole day</h2><p>Apply one status to attendance-required periods. Free and timetable-only periods are skipped.</p></div><button className="icon-button modal-close" onClick={onClose} aria-label="Close dialog"><Icon name="close"/></button></div>
      <div className="modal-form">
        <label className="field-label">Class date<input type="date" required value={date} onChange={(event) => setDate(event.target.value)}/></label>
        <section className="day-attendance-preview" aria-label="Saved timetable for selected day">
          <div className="day-attendance-preview-heading"><strong>{date ? `${formatDay(date)}, ${formatDate(date, { day: "numeric", month: "long", year: "numeric" })}` : "Selected day"}</strong><span>{totalPeriods} {totalPeriods === 1 ? "period" : "periods"}</span></div>
          {scheduledSubjects.length ? <ul>{scheduledSubjects.map(({ subject, hours }) => <li key={subject.id}><strong>{subject.name}</strong><span>{hours.length} {hours.length === 1 ? "period" : "periods"} · Hour{hours.length === 1 ? "" : "s"} {hours.join(", ")}</span></li>)}</ul> : <p>No attendance-required periods for this day. Check your saved timetable.</p>}
        </section>
        {existingScheduledRecords.length > 0 && <p className="day-attendance-warning" role="status">Existing records for these scheduled subjects on this date will be updated to match the whole-day choice. Other subject records will stay unchanged.</p>}
        {scheduledSubjects.length > 0 && <p className="modal-helper">This creates one date-wise attendance record for each scheduled subject, using the number of periods in the timetable.</p>}
        <div className="modal-actions day-attendance-actions"><button type="button" className="button button-quiet" onClick={onClose}>Cancel</button><div><button type="button" className="button button-quiet" disabled={!scheduledSubjects.length} onClick={() => onSave(date, "absent")}><Icon name="close"/>Mark all absent</button><button type="button" className="button button-primary" disabled={!scheduledSubjects.length} onClick={() => onSave(date, "present")}><Icon name="check"/>Mark all present</button></div></div>
      </div>
    </section>
  </div>;
}

function SubjectModal({
  subject, semesterId, defaultTarget, onClose, onSave,
}: {
  subject?: Subject; semesterId: string; defaultTarget: number; onClose: () => void; onSave: (subject: Subject) => void;
}) {
  const [name, setName] = useState(subject?.name ?? "");
  const [code, setCode] = useState(subject?.code ?? "");
  const [subjectType, setSubjectType] = useState<SubjectType>(subject?.subjectType ?? "theory");
  const [attendanceApplicable, setAttendanceApplicable] = useState(subject?.attendanceApplicable !== false);
  const required = subject?.requiredAttendance ?? Math.max(75, defaultTarget);
  const [error, setError] = useState("");
  const modalRef = useModalFocus(onClose);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) { setError("Enter a subject name."); return; }
    onSave({
      id: subject?.id ?? createId(),
      semesterId,
      name: name.trim(),
      code: code.trim(),
      requiredAttendance: required,
      attendanceApplicable,
      archived: subject?.archived ?? false,
      subjectType,
      internalMarks: subject?.subjectType === subjectType ? subject.internalMarks ?? {} : {},
    });
  }

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal" ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="subject-modal-title">
      <div className="modal-header"><div><h2 id="subject-modal-title">{subject ? "Edit subject" : "Add a subject"}</h2><p>Keep subject details here and manage your week in Timetable.</p></div><button className="icon-button modal-close" onClick={onClose} aria-label="Close dialog"><Icon name="close"/></button></div>
      <form className="modal-form" onSubmit={submit}>
        <label className="field-label">Subject name<input autoFocus required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Database Systems"/></label>
        <label className="field-label">Subject code <span className="optional-label">Optional</span><input maxLength={20} value={code} onChange={(event) => setCode(event.target.value)} placeholder="e.g. CS 301"/></label>
        <label className="attendance-applicable-check"><input type="checkbox" checked={attendanceApplicable} onChange={(event) => setAttendanceApplicable(event.target.checked)}/>Attendance applicable</label>
        {!attendanceApplicable && <p className="modal-helper">Timetable only. This subject is excluded from attendance, planning and internal marks. Existing records are kept if you enable attendance again.</p>}
        {attendanceApplicable && <label className="field-label">Subject type<select value={subjectType} onChange={(event) => setSubjectType(event.target.value as SubjectType)}><option value="theory">Theory</option><option value="theory-practices">Theory &amp; Practices</option><option value="laboratory">Laboratory</option></select></label>}
        {attendanceApplicable && subject && subjectType !== (subject.subjectType ?? "theory") && <p className="modal-helper">Changing the subject type clears its existing internal marks because the assessment structure changes.</p>}
        {attendanceApplicable && <p className="modal-helper">Attendance minimums stay at 80% overall and 75% for each subject.</p>}
        {error && <p className="form-message form-error" role="alert">{error}</p>}
        <div className="modal-actions"><button className="button button-quiet" type="button" onClick={onClose}>Cancel</button><button className="button button-primary" type="submit"><Icon name="check"/>{subject ? "Save subject" : "Add subject"}</button></div>
      </form>
    </section>
  </div>;
}

function withCurrentOption(options: CollegeSelectOption[], value: string, label: string): CollegeSelectOption[] {
  return value && !options.some((option) => option.value === value) ? [{ value, label }, ...options] : options;
}

function SemesterModal({ defaultAcademicProfile, onClose, onSave }: {
  defaultAcademicProfile?: StudentAcademicProfile | null;
  onClose: () => void;
  onSave: (semester: Semester) => void;
}) {
  const [name, setName] = useState("");
  const [academicOptions, setAcademicOptions] = useState<SvceTimetableOptions>(SVCE_FALLBACK_OPTIONS);
  const [department, setDepartment] = useState(defaultAcademicProfile?.departmentCode ?? "");
  const [academicYear, setAcademicYear] = useState("");
  const [studyYear, setStudyYear] = useState("");
  const [semesterNumber, setSemesterNumber] = useState("");
  const [section, setSection] = useState(defaultAcademicProfile?.sectionCode ?? "none");
  const [batchNumber, setBatchNumber] = useState(defaultAcademicProfile?.batchNumber?.toString() ?? "");
  const [error, setError] = useState("");
  const modalRef = useModalFocus(onClose);

  const departmentOptions = withCurrentOption(academicOptions.departments, department, defaultAcademicProfile?.department ?? "Previously selected department");
  const academicYearOptions = withCurrentOption(academicOptions.academicYears, academicYear, defaultAcademicProfile?.academicYear ?? "Previously selected academic year");
  const sectionOptions = withCurrentOption(academicOptions.sections, section, defaultAcademicProfile?.section ?? "Previously selected section");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) { setError("Give this semester a name."); return; }
    const selectedDepartment = departmentOptions.find((option) => option.value === department);
    const selectedAcademicYear = academicYearOptions.find((option) => option.value === academicYear);
    const selectedSection = sectionOptions.find((option) => option.value === section);
    const yearNumber = Number(studyYear);
    const semesterValue = Number(semesterNumber);
    if (!["1", "2"].includes(batchNumber) || !selectedDepartment || !selectedAcademicYear || !selectedSection || !Number.isInteger(yearNumber) || !Number.isInteger(semesterValue) || Math.ceil(semesterValue / 2) !== yearNumber) {
      setError("Complete the department, section, year, semester, and academic year details.");
      return;
    }
    onSave({
      id: createId(),
      name: name.trim(),
      startDate: dateKey(new Date()),
      endDate: "",
      archived: false,
      academicProfile: {
        department: selectedDepartment.label,
        departmentCode: selectedDepartment.value,
        section: selectedSection.label,
        sectionCode: selectedSection.value,
        studyYear: yearNumber,
        semester: semesterValue,
        academicYear: selectedAcademicYear.label,
        academicYearCode: selectedAcademicYear.value,
        collegeTimetableUrl: null,
        batchNumber: Number(batchNumber) as 1 | 2,
      },
    });
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal" ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="semester-modal-title">
      <div className="modal-header"><div><h2 id="semester-modal-title">Create a semester</h2><p>Set the academic details used to fetch this semester’s college timetable.</p></div><button className="icon-button modal-close" onClick={onClose} aria-label="Close dialog"><Icon name="close"/></button></div>
      <form className="modal-form" onSubmit={submit}>
        <label className="field-label">Semester name<input autoFocus required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Semester 06"/></label>
        <div className="signup-profile-grid">
          <label className="field-label">Batch<select required value={batchNumber} onChange={event => setBatchNumber(event.target.value)}><option value="">Choose batch</option><option value="1">1st batch</option><option value="2">2nd batch</option></select></label>
          <label className="field-label signup-department-field">Department
            <select required value={department} onChange={(event) => setDepartment(event.target.value)}>
              <option value="">Choose department</option>{departmentOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="field-label">Academic year
            <select required value={academicYear} onChange={(event) => setAcademicYear(event.target.value)}>
              <option value="">Choose academic year</option>{academicYearOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="field-label">Year of study
            <select required value={studyYear} onChange={(event) => {
              setStudyYear(event.target.value);
              setSemesterNumber("");
              setName((current) => /^semester\s+\d+$/i.test(current) ? "" : current);
            }}>
              <option value="">Choose year</option>{academicOptions.years.map((option, index) => <option value={String(index + 1)} key={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="field-label">Semester
            <select required value={semesterNumber} disabled={!studyYear} onChange={(event) => {
              const nextSemester = event.target.value;
              setSemesterNumber(nextSemester);
              if (nextSemester) setName((current) => !current.trim() || /^semester\s+\d+$/i.test(current) ? `Semester ${String(nextSemester).padStart(2, "0")}` : current);
            }}>
              <option value="">Choose semester</option>{(studyYear ? [Number(studyYear) * 2 - 1, Number(studyYear) * 2] : []).map((value) => <option value={String(value)} key={value}>{value}</option>)}
            </select>
          </label>
          <label className="field-label">Section
            <select required value={section} onChange={(event) => setSection(event.target.value)}>
              {sectionOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>
        {error && <p className="form-message form-error" role="alert">{error}</p>}
        <div className="modal-actions"><button className="button button-quiet" type="button" onClick={onClose}>Cancel</button><button className="button button-primary" type="submit"><Icon name="check"/>Create semester</button></div>
      </form>
    </section>
  </div>;
}

function ConfirmModal({ title, copy, action, onClose, onConfirm }: { title: string; copy: string; action: string; onClose: () => void; onConfirm: () => void }) {
  const modalRef = useModalFocus(onClose);
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal confirm-modal" ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">
      <div className="modal-header"><div><h2 id="confirm-modal-title">{title}</h2></div><button className="icon-button modal-close" onClick={onClose} aria-label="Close dialog"><Icon name="close"/></button></div>
      <p className="confirm-copy">{copy}</p>
      <div className="modal-actions"><button className="button button-quiet" onClick={onClose}>Cancel</button><button className="button button-danger" onClick={onConfirm}><Icon name="archive"/>{action}</button></div>
    </section>
  </div>;
}
