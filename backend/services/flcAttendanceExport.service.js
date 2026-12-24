import { prisma } from "../database/prisma.js";
import { isPhysicalSheetSource } from "./admin.service.js";

// Tables for the live Flourishing Leadership Course (FLC) Google Sheet. Statuses
// follow the admin analytics table (admin.service.js getWorkshopAnalyticsTable +
// moduleFinal), but only this course is read, so a sync takes seconds rather than
// the minute the all-courses table needs and can run every few minutes.

export const FLC_COURSE = "Flourishing Leadership Course";
const NOT_SET = "—";
const FINAL_RANK = { Present: 3, Pending: 2, Absent: 1 };
const CHECK_IN_LABEL = {
  PENDING: "Checked-in (Pending)",
  VERIFIED: "Checked-in (Verified)",
  REJECTED: "Checked-in (Rejected)"
};
const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
const TIME_FORMAT = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

const isCheckedIn = (status) => status === "PENDING" || status === "VERIFIED";
const facilitator = (event) =>
  event.assignments.map((a) => a.user.name.trim()).join(", ") || event.instructorName?.trim() || NOT_SET;

// The sheet signature and app check-in are already combined into the attendance
// record when a sheet is marked; a check-in without a record is still to be marked.
const finalOf = (attendance, checkIn) => {
  if (attendance) return attendance === "PRESENT" ? "Present" : "Absent";
  return isCheckedIn(checkIn) ? "Pending" : "Absent";
};

const sessionEntries = (event) => {
  const attendance = new Map(event.attendances.map((a) => [a.userId, a]));
  const checkIns = new Map();
  for (const c of event.checkIns) if (!checkIns.has(c.userId)) checkIns.set(c.userId, c.status);

  const entries = event.registrations.map(({ userId, user }) => {
    const record = attendance.get(userId);
    const checkIn = checkIns.get(userId);
    return {
      key: userId,
      name: user.name.trim(),
      email: user.email,
      roll: user.studentProfile?.rollNumber?.toUpperCase() || NOT_SET,
      department: user.studentProfile?.department || NOT_SET,
      programme: user.studentProfile?.programme || NOT_SET,
      checkIn,
      signed: Boolean(record && isPhysicalSheetSource(record.source) && record.status === "PRESENT"),
      final: finalOf(record?.status, checkIn)
    };
  });

  // Signers with no account yet: matched to a registrant by roll or email, else their own row.
  for (const p of event.pendingAttendances) {
    const roll = p.rollNumber?.toUpperCase();
    const email = p.email?.toLowerCase();
    const registrant = entries.find((x) => (roll && x.roll === roll) || (email && x.email.toLowerCase() === email));
    if (registrant) Object.assign(registrant, { signed: true, final: "Present" });
    else entries.push({
      key: `pending:${roll || email || p.id}`,
      name: p.name?.trim() || NOT_SET,
      email: p.email || (roll ? `${roll.toLowerCase()}@iitb.ac.in` : NOT_SET),
      roll: roll || NOT_SET,
      department: NOT_SET,
      programme: NOT_SET,
      checkIn: undefined,
      signed: true,
      final: "Present"
    });
  }
  return entries;
};

// Best session of a module: result, then evidence, then latest.
const rank = ({ entry, event }) => [
  FINAL_RANK[entry.final],
  (entry.signed ? 1 : 0) + (isCheckedIn(entry.checkIn) ? 1 : 0),
  event.startAt.getTime()
];
const pickBest = (sessions) =>
  sessions.reduce((best, cur) => {
    const a = rank(cur);
    const b = rank(best);
    const i = a.findIndex((v, k) => v !== b[k]);
    return i >= 0 && a[i] > b[i] ? cur : best;
  });

/**
 * @param {{ excludeRolls?: string[] }} options rolls (any case) left out, e.g. test accounts
 * @returns {Promise<{ students: string[][], sessions: string[][] }>} header row first in each
 */
export const buildFlcTables = async ({ excludeRolls = [] } = {}) => {
  const excluded = new Set(excludeRolls.map((r) => r.trim().toUpperCase()).filter(Boolean));
  const [modules, events] = await Promise.all([
    prisma.courseModule.findMany({ where: { course: { name: FLC_COURSE } }, select: { id: true, title: true } }),
    prisma.event.findMany({
      where: {
        course: { name: FLC_COURSE },
        OR: [{ status: "COMPLETED" }, { status: "PUBLISHED", endAt: { lt: new Date() } }]
      },
      select: {
        id: true, title: true, startAt: true, endAt: true, venue: true, instructorName: true, courseModuleId: true,
        assignments: { where: { role: "INSTRUCTOR" }, select: { user: { select: { name: true } } } },
        registrations: {
          where: { status: { not: "CANCELLED" }, user: { isActive: true } },
          select: {
            userId: true,
            user: { select: { name: true, email: true, studentProfile: { select: { rollNumber: true, department: true, programme: true } } } }
          }
        },
        attendances: { select: { userId: true, status: true, source: true } },
        checkIns: { select: { userId: true, status: true }, orderBy: { checkedInAt: "desc" } },
        pendingAttendances: { where: { isMatched: false, status: "PRESENT" }, select: { id: true, name: true, email: true, rollNumber: true } }
      },
      orderBy: { startAt: "asc" }
    })
  ]);
  // An empty read must fail the sync, not blank the sheet.
  if (!modules.length) throw new Error(`Course not found or has no modules: ${FLC_COURSE}`);
  modules.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));

  const students = new Map();
  const sessions = [["Date", "Time (IST)", "Module", "Facilitator", "Venue", "Registered", "Checked-in", "Signed sheet (Present)", "Present", "Absent", "Pending"]];
  for (const event of events) {
    const entries = sessionEntries(event).filter((x) => !excluded.has(x.roll));
    const count = (test) => String(entries.filter(test).length);
    sessions.push([
      DATE_FORMAT.format(event.startAt),
      `${TIME_FORMAT.format(event.startAt)} - ${TIME_FORMAT.format(event.endAt)}`,
      modules.find((m) => m.id === event.courseModuleId)?.title || event.title,
      facilitator(event),
      event.venue || NOT_SET,
      String(entries.length),
      count((x) => isCheckedIn(x.checkIn)),
      count((x) => x.signed),
      count((x) => x.final === "Present"),
      count((x) => x.final === "Absent"),
      count((x) => x.final === "Pending")
    ]);
    for (const entry of entries) {
      if (!students.has(entry.key)) students.set(entry.key, { entry, byModule: new Map() });
      const { byModule } = students.get(entry.key);
      if (!byModule.has(event.courseModuleId)) byModule.set(event.courseModuleId, []);
      byModule.get(event.courseModuleId).push({ entry, event });
    }
  }

  const header = ["Name", "Email", "Roll No", "Department", "Programme", "Modules Present"];
  for (const m of modules) {
    for (const col of ["Session", "Digital Check-in", "Physical Attendance", "Final Attendance"]) header.push(`${m.title} — ${col}`);
  }
  const rows = [...students.values()]
    .sort((a, b) => a.entry.name.localeCompare(b.entry.name))
    .map(({ entry, byModule }) => {
      const cells = [];
      let present = 0;
      for (const m of modules) {
        if (!byModule.has(m.id)) {
          cells.push(NOT_SET, NOT_SET, NOT_SET, NOT_SET);
          continue;
        }
        const best = pickBest(byModule.get(m.id));
        if (best.entry.final === "Present") present++;
        cells.push(
          `${DATE_FORMAT.format(best.event.startAt)}, ${TIME_FORMAT.format(best.event.startAt)} (${facilitator(best.event)})`,
          CHECK_IN_LABEL[best.entry.checkIn] || "Not Checked-in",
          best.entry.signed ? "Present" : "Absent",
          best.entry.final
        );
      }
      return [entry.name, entry.email, entry.roll, entry.department, entry.programme, `${present} of ${modules.length}`, ...cells];
    });

  return { students: [header, ...rows], sessions };
};
