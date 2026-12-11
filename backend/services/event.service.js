import { PARTICIPANT_ROLES, hidesStaffOnly, NOT_STAFF_ONLY } from "../utils/roles.js";
import { StatusCodes } from "http-status-codes";

import { prisma } from "../database/prisma.js";
import { ApiError } from "../utils/ApiError.js";
import { toCsv } from "../utils/csv.js";
import { createWorkbookBuffer } from "../utils/excel.js";
import { buildPagination } from "../utils/pagination.js";
import { slugify } from "../utils/slugify.js";
import { cascadeBundleRegistrationForNewEvent } from "./course.service.js";
import { normalizeBatch } from "../utils/normalizeBatch.js";
import { sendStaffAssignmentEmail } from "./email.service.js";
import { cleanStaffName } from "../utils/staffName.js";
import { getWellnessVisibilityCondition } from "./wellnessVisibility.service.js";

const parseRegistrationNotes = (notes) => {
  if (!notes) {
    return {};
  }

  if (typeof notes === "string") {
    try {
      return JSON.parse(notes);
    } catch {
      return {};
    }
  }

  return notes;
};

const publicEventInclude = {
  modules: {
    orderBy: {
      startAt: "asc"
    }
  },
  course: { select: { id: true, name: true } },
  courseModule: { select: { id: true, title: true, quizLink: true, postQuizLink: true, feedbackLink: true, ratingApplicable: true } },
  // Name-only (no email) — this is the public events list/detail response,
  // so a registered student can see who's running their workshop without
  // exposing staff contact info.
  assignments: {
    select: { role: true, user: { select: { id: true, name: true } } }
  },
  _count: {
    select: {
      registrations: true,
      attendances: true,
      availabilityResponses: true
    }
  }
};

const mapModulePayload = (moduleItem, eventStartAt) => {
  const startAt = moduleItem.startAt
    ? new Date(moduleItem.startAt)
    : new Date(eventStartAt.getTime() + (moduleItem.startOffsetDays || 0) * 24 * 60 * 60 * 1000);
  const endAt = moduleItem.endAt
    ? new Date(moduleItem.endAt)
    : new Date(startAt.getTime() + (moduleItem.durationMinutes || 60) * 60 * 1000);

  return {
    title: moduleItem.title,
    description: moduleItem.description,
    venue: moduleItem.venue,
    meetLink: moduleItem.meetLink,
    startAt,
    endAt,
    maxMarks: moduleItem.maxMarks,
    quizLink: moduleItem.quizLink,
    feedbackLink: moduleItem.feedbackLink
  };
};

const resolveTemplateModules = async (payload) => {
  if (!payload.templateId) {
    return payload.modules || [];
  }

  const template = await prisma.eventTemplate.findUnique({
    where: { id: payload.templateId }
  });

  if (!template) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Event template not found");
  }

  if (payload.modules?.length) {
    return payload.modules;
  }

  return Array.isArray(template.defaultModules) ? template.defaultModules : [];
};

export const createEvent = async (payload, createdById) => {
  const baseSlug = slugify(payload.title);
  const slug = `${baseSlug}-${Date.now()}`;
  const startAt = new Date(payload.startAt);
  const rawEndAt = new Date(payload.endAt);
  const endAt = rawEndAt <= startAt
    ? new Date(startAt.getTime() + 2 * 60 * 60 * 1000)
    : rawEndAt;
  const templateModules = await resolveTemplateModules(payload);

  const event = await prisma.event.create({
    data: {
      title: payload.title,
      slug,
      description: payload.description,
      type: payload.type,
      status: payload.status,
      bannerImageUrl: payload.bannerImageUrl,
      venue: payload.venue,
      meetLink: payload.meetLink,
      quizLink: payload.quizLink || undefined,
      feedbackLink: payload.feedbackLink || undefined,
      startAt,
      endAt,
      registrationOpensAt: payload.registrationOpensAt ? new Date(payload.registrationOpensAt) : undefined,
      registrationClosesAt: payload.registrationClosesAt ? new Date(payload.registrationClosesAt) : undefined,
      capacity: payload.capacity,
      volunteersNeeded: payload.volunteersNeeded,
      isCampusWide: payload.isCampusWide ?? true,
      allowVolunteerSignup: payload.allowVolunteerSignup ?? true,
      requiresCheckIn: payload.requiresCheckIn ?? true,
      templateId: payload.templateId,
      courseId: payload.courseId || undefined,
      courseModuleId: payload.courseModuleId || undefined,
      batch: normalizeBatch(payload.batch),
      registrationMode: payload.registrationMode || undefined,
      // Typed name is kept only when no account covers the role — an import
      // row whose name didn't match any staff account lands here instead of
      // being lost.
      instructorName: payload.instructorId ? null : cleanStaffName(payload.instructorName) ?? null,
      associateInstructorName: payload.associateInstructorId ? null : cleanStaffName(payload.associateInstructorName) ?? null,
      createdById,
      modules: templateModules.length
        ? {
            create: templateModules.map((moduleItem) => mapModulePayload(moduleItem, startAt))
          }
        : undefined
    },
    include: {
      modules: true,
      createdBy: { select: { id: true, name: true, email: true } }
    }
  });

  // Create staff assignments for instructor and associate instructor
  const staffToAssign = [
    payload.instructorId && { userId: payload.instructorId, role: "INSTRUCTOR" },
    payload.associateInstructorId && { userId: payload.associateInstructorId, role: "ASSOCIATE_INSTRUCTOR" },
  ].filter(Boolean);

  if (staffToAssign.length) {
    await prisma.eventStaffAssignment.createMany({
      data: staffToAssign.map((s) => ({
        eventId: event.id,
        userId: s.userId,
        role: s.role,
        assignedById: createdById,
      })),
      skipDuplicates: true,
    });

    const staffUsers = await prisma.user.findMany({
      where: { id: { in: staffToAssign.map((s) => s.userId) } },
      select: { id: true, name: true, email: true }
    });
    const staffUserById = new Map(staffUsers.map((u) => [u.id, u]));
    staffToAssign.forEach((s) => {
      const staffUser = staffUserById.get(s.userId);
      if (staffUser) {
        sendStaffAssignmentEmail(staffUser.email, staffUser.name, s.role, event.title, event.startAt, event.venue).catch(() => {});
      }
    });
  }

  // COMPULSORY BUNDLE courses: any student already registered in another
  // workshop of this same course + batch belongs in this newly scheduled
  // one too (no-op for non-course or non-compulsory events).
  cascadeBundleRegistrationForNewEvent(event.id).catch(() => {});

  return event;
};

export const listEvents = async (query, user) => {
  const pagination = buildPagination(query.page, query.limit);

  // Combined via AND below (not spread directly into `where`) because both
  // conditions use the "OR" key — spreading two OR-keyed objects into one
  // literal would let the second silently clobber the first.
  const andConditions = [];

  // Wellness: every session of a module the student isn't Present in yet,
  // whatever its batch (see wellnessVisibility.service.js).
  const wellnessOpen = await getWellnessVisibilityCondition(user);

  // Batch filter: if batch param provided, show events with no batch OR matching batch.
  // Case-insensitive to match autoRegisterBatch's cohort comparison (import.service.js) —
  // otherwise a student auto-registered via a differently-cased batch code (e.g. admin
  // typed "D1T1", cohort stored as "d1t1") never sees the event in their own events list.
  //
  // Also let an already-registered student through regardless of match: the frontend
  // sends this param from the single flattened StudentProfile.cohort field, but batch
  // assignment is per-module now (see BatchAssignment.courseModuleId) — a student can
  // be registered for a workshop whose own `batch` differs from their flat cohort.
  // Without this escape, that workshop (including a currently-live one) silently
  // vanished from the student's own dashboard/events list despite being registered.
  if (query.batch !== undefined) {
    andConditions.push({
      OR: [
        { batch: null },
        ...(query.batch ? [{ batch: { equals: query.batch, mode: "insensitive" } }] : []),
        ...(PARTICIPANT_ROLES.includes(user?.role) ? [{ registrations: { some: { userId: user.id, status: { not: "CANCELLED" } } } }] : []),
        ...(wellnessOpen ? [wellnessOpen] : [])
      ]
    });
  }

  // A batch-scoped COMPULSORY workshop under a course (event.batch set,
  // courseId set, registrationMode COMPULSORY) belongs to whichever batch
  // it was scheduled for — a student should only ever see/register/check
  // into their own batch's copy, not every other batch's copy of the same
  // workshop title. Rather than trying to resolve "the student's batch for
  // this course" (a student's real batch is only known per-course via
  // BatchAssignment, not the single flattened StudentProfile.cohort field),
  // this uses what's already authoritative: they're already registered for
  // it (via the correct course+batch-scoped auto-registration).
  //
  // Deliberately scoped to courseId+COMPULSORY only — `batch` is a bare
  // free-text field, also used on standalone/open workshops just as a
  // descriptive tag (e.g. "Btech") with no real BatchAssignment behind it.
  // Restricting on batch alone previously hid those from every student.
  // A registration whose batch was later reassigned (student moved from one
  // batch to another within the same module) gets soft-cancelled — status
  // set to CANCELLED rather than deleted, to keep the history — so it must
  // be excluded here too, or the stale/old batch's workshop keeps showing
  // as "theirs" alongside the new one.
  if (PARTICIPANT_ROLES.includes(user?.role)) {
    andConditions.push({
      OR: [
        { batch: null },
        { courseId: null },
        { registrationMode: { not: "COMPULSORY" } },
        { registrations: { some: { userId: user.id, status: { not: "CANCELLED" } } } },
        ...(wellnessOpen ? [wellnessOpen] : [])
      ]
    });
  }

  if (hidesStaffOnly(user)) andConditions.push(NOT_STAFF_ONLY);

  const where = {
    status: query.status || "PUBLISHED",
    ...(query.type ? { type: query.type } : {}),
    // By default exclude events that fully ended (endAt < now), unless caller passes activeOnly=false
    ...(query.activeOnly !== "false"
      ? { endAt: { gte: new Date() } }
      : {}),
    ...(query.upcomingOnly === "true"
      ? {
          startAt: {
            gte: new Date()
          }
        }
      : {}),
    ...(query.from || query.to
      ? {
          startAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lte: new Date(query.to) } : {})
          }
        }
      : {}),
    ...(andConditions.length ? { AND: andConditions } : {})
  };

  const [items, total] = await Promise.all([
    prisma.event.findMany({
      where,
      include: publicEventInclude,
      skip: pagination.skip,
      take: pagination.limit,
      orderBy: { startAt: "asc" }
    }),
    prisma.event.count({ where })
  ]);

  return {
    items,
    total,
    page: pagination.page,
    limit: pagination.limit
  };
};

export const getEventById = async (eventId) =>
  prisma.event.findUnique({
    where: { id: eventId },
    include: publicEventInclude
  });

export const updateEvent = async (eventId, payload) => {
  const existingEvent = await prisma.event.findUnique({
    where: { id: eventId }
  });

  if (!existingEvent) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Event not found");
  }

  const moduleData = payload.modules
    ? {
        deleteMany: {},
        create: payload.modules.map((moduleItem) =>
          mapModulePayload(
            moduleItem,
            payload.startAt ? new Date(payload.startAt) : existingEvent.startAt
          )
        )
      }
    : undefined;

  const updatedEvent = await prisma.event.update({
    where: { id: eventId },
    data: {
      ...(payload.title ? { title: payload.title, slug: `${slugify(payload.title)}-${Date.now()}` } : {}),
      ...(payload.description ? { description: payload.description } : {}),
      ...(payload.type ? { type: payload.type } : {}),
      ...(payload.status ? { status: payload.status } : {}),
      ...(payload.bannerImageUrl !== undefined ? { bannerImageUrl: payload.bannerImageUrl } : {}),
      ...(payload.venue !== undefined ? { venue: payload.venue } : {}),
      ...(payload.meetLink !== undefined ? { meetLink: payload.meetLink } : {}),
      ...(payload.quizLink !== undefined ? { quizLink: payload.quizLink } : {}),
      ...(payload.feedbackLink !== undefined ? { feedbackLink: payload.feedbackLink } : {}),
      ...(payload.startAt ? { startAt: new Date(payload.startAt) } : {}),
      ...(payload.endAt ? {
        endAt: (() => {
          const s = payload.startAt ? new Date(payload.startAt) : null;
          const e = new Date(payload.endAt);
          return s && e <= s ? new Date(s.getTime() + 2 * 60 * 60 * 1000) : e;
        })()
      } : {}),
      ...(payload.registrationOpensAt
        ? { registrationOpensAt: new Date(payload.registrationOpensAt) }
        : {}),
      ...(payload.registrationClosesAt
        ? { registrationClosesAt: new Date(payload.registrationClosesAt) }
        : {}),
      ...(payload.capacity !== undefined ? { capacity: payload.capacity } : {}),
      ...(payload.volunteersNeeded !== undefined ? { volunteersNeeded: payload.volunteersNeeded } : {}),
      ...(payload.isCampusWide !== undefined ? { isCampusWide: payload.isCampusWide } : {}),
      ...(payload.allowVolunteerSignup !== undefined
        ? { allowVolunteerSignup: payload.allowVolunteerSignup }
        : {}),
      ...(payload.requiresCheckIn !== undefined ? { requiresCheckIn: payload.requiresCheckIn } : {}),
      ...(payload.templateId !== undefined ? { templateId: payload.templateId } : {}),
      ...(payload.instructorId
        ? { instructorName: null }
        : payload.instructorName !== undefined ? { instructorName: cleanStaffName(payload.instructorName) } : {}),
      ...(payload.associateInstructorId
        ? { associateInstructorName: null }
        : payload.associateInstructorName !== undefined ? { associateInstructorName: cleanStaffName(payload.associateInstructorName) } : {}),
      ...(moduleData ? { modules: moduleData } : {})
    },
    include: { modules: true }
  });

  // Update staff assignments only when a non-null ID is explicitly provided
  const staffToUpsert = [
    payload.instructorId ? { userId: payload.instructorId, role: "INSTRUCTOR" } : null,
    payload.associateInstructorId ? { userId: payload.associateInstructorId, role: "ASSOCIATE_INSTRUCTOR" } : null,
  ].filter(Boolean);

  for (const s of staffToUpsert) {
    await prisma.eventStaffAssignment.deleteMany({
      where: { eventId, role: s.role },
    });
    await prisma.eventStaffAssignment.create({
      data: {
        eventId,
        userId: s.userId,
        role: s.role,
        assignedById: existingEvent.createdById,
      },
    });
  }

  return updatedEvent;
};

export const deleteEvent = async (eventId) => {
  await prisma.event.delete({
    where: { id: eventId }
  });
};

export const bulkCreateEvents = async (events, createdById) =>
  Promise.all(events.map((eventPayload) => createEvent(eventPayload, createdById)));

export const getEventRecord = async (eventId) => {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: {
      modules: {
        orderBy: {
          startAt: "asc"
        }
      },
      registrations: {
        include: {
          user: {
            include: {
              studentProfile: true
            }
          }
        }
      },
      attendances: true,
      checkIns: true,
      assignments: {
        include: {
          user: {
            include: {
              studentProfile: true,
              instructorProfile: true
            }
          }
        }
      },
      availabilityResponses: {
        include: {
          user: {
            include: {
              studentProfile: true,
              instructorProfile: true
            }
          }
        }
      },
      feedbackEntries: true
    }
  });

  if (!event) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Event not found");
  }

  const moduleIds = event.modules.map((moduleItem) => moduleItem.id);
  const progressEntries = moduleIds.length
    ? await prisma.moduleProgress.findMany({
        where: {
          moduleId: {
            in: moduleIds
          }
        },
        include: {
          studentProfile: true,
          module: true
        }
      })
    : [];

  const roster = event.registrations.map((registration) => {
    const registrationNotes = parseRegistrationNotes(registration.notes);
    const feedback = event.feedbackEntries.find((entry) => entry.userId === registration.userId);
    const attendance = event.attendances
      .filter((entry) => entry.userId === registration.userId)
      .sort((left, right) => right.markedAt.getTime() - left.markedAt.getTime())[0];
    const checkIns = event.checkIns.filter((entry) => entry.userId === registration.userId);
    const quizEntries = progressEntries.filter(
      (entry) => entry.studentProfile.userId === registration.userId
    );

    return {
      registrationId: registration.id,
      userId: registration.user.id,
      name: registration.user.name,
      email: registration.user.email,
      profileImageUrl: registration.user.profileImageUrl,
      rollNumber: registration.user.studentProfile?.rollNumber || null,
      department: registration.user.studentProfile?.department || null,
      programme: registration.user.studentProfile?.programme || null,
      yearOfStudy: registration.user.studentProfile?.yearOfStudy || null,
      registrationStatus: registration.status,
      registeredAt: registration.registeredAt,
      sessionLabel: registrationNotes.sessionLabel || null,
      checkedInAt: registration.checkedInAt,
      attendanceStatus: attendance?.status || null,
      checkInStatus: checkIns[0]?.status || null,
      eventRating: feedback?.eventRating || null,
      instructorRating: feedback?.instructorRating || null,
      eventComment: feedback?.eventComment || null,
      instructorComment: feedback?.instructorComment || null,
      quizScores: quizEntries.map((entry) => ({
        moduleId: entry.moduleId,
        moduleTitle: entry.module.title,
        marksObtained: entry.marksObtained,
        completedAt: entry.completedAt
      }))
    };
  });

  const feedbackWithInstructorRating = event.feedbackEntries.filter(
    (entry) => entry.instructorRating !== null
  );

  // Students who signed the physical attendance sheet but have no account yet
  // (see PendingAttendance model) — they have no EventRegistration to appear
  // in `roster` via, so the export used to silently drop them even though the
  // admin dashboard already counted them as Present. Appended here as
  // roster-shaped rows (registrationId/userId null) so exports match the
  // dashboard count. Promoted to a real registration+attendance once the
  // student signs up (see autoAssignCohortOnSignup in batchAssignment.service.js).
  const pendingSigners = await prisma.pendingAttendance.findMany({
    where: { eventId, isMatched: false, status: "PRESENT" }
  });
  const pendingRosterEntries = pendingSigners.map((p) => ({
    registrationId: null,
    userId: null,
    name: p.name,
    email: p.email,
    profileImageUrl: null,
    rollNumber: p.rollNumber,
    department: null,
    programme: null,
    yearOfStudy: null,
    registrationStatus: "PENDING_NO_ACCOUNT",
    registeredAt: p.createdAt,
    sessionLabel: null,
    checkedInAt: null,
    attendanceStatus: p.status,
    checkInStatus: null,
    eventRating: null,
    instructorRating: null,
    eventComment: null,
    instructorComment: null,
    quizScores: []
  }));

  return {
    event: {
      id: event.id,
      title: event.title,
      type: event.type,
      status: event.status,
      venue: event.venue,
      startAt: event.startAt,
      endAt: event.endAt
    },
    summary: {
      totalRegistrants: event.registrations.length,
      totalAttended:
        roster.filter((entry) => entry.attendanceStatus === "PRESENT").length + pendingRosterEntries.length,
      avgEventRating:
        event.feedbackEntries.length > 0
          ? event.feedbackEntries.reduce((sum, entry) => sum + entry.eventRating, 0) /
            event.feedbackEntries.length
          : null,
      avgInstructorRating:
        feedbackWithInstructorRating.length > 0
          ? feedbackWithInstructorRating.reduce((sum, entry) => sum + entry.instructorRating, 0) /
            feedbackWithInstructorRating.length
          : null
    },
    modules: event.modules,
    assignments: event.assignments,
    availabilityResponses: event.availabilityResponses,
    roster: [...roster, ...pendingRosterEntries]
  };
};

const buildEventExportRows = (record, moduleId) => {
  const filteredRoster = moduleId
    ? record.roster.map((entry) => ({
        ...entry,
        quizScores: entry.quizScores.filter((quizScore) => quizScore.moduleId === moduleId)
      }))
    : record.roster;

  return filteredRoster.map((entry) => ({
    eventId: record.event.id,
    eventTitle: record.event.title,
    participantName: entry.name,
    participantEmail: entry.email,
    rollNumber: entry.rollNumber,
    sessionName: entry.sessionLabel,
    department: entry.department,
    programme: entry.programme,
    yearOfStudy: entry.yearOfStudy,
    registrationStatus: entry.registrationStatus,
    checkedInAt: entry.checkedInAt,
    attendanceStatus: entry.attendanceStatus,
    checkInStatus: entry.checkInStatus,
    eventRating: entry.eventRating,
    instructorRating: entry.instructorRating,
    eventFeedback: entry.eventComment,
    instructorFeedback: entry.instructorComment,
    quizSummary: entry.quizScores
      .map((score) => `${score.moduleTitle}:${score.marksObtained ?? ""}`)
      .join(" | ")
  }));
};

export const exportEventData = async (eventId, moduleId) => {
  const record = await getEventRecord(eventId);
  const rows = buildEventExportRows(record, moduleId);

  return {
    fileName: `event-${record.event.id}-report`,
    csv: toCsv(rows),
    xlsx: await createWorkbookBuffer([
      {
        name: "Participants",
        rows
      }
    ])
  };
};
