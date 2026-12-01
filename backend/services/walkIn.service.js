import { StatusCodes } from "http-status-codes";

import { prisma } from "../database/prisma.js";
import { ApiError } from "../utils/ApiError.js";
import { GRACE_MINUTES, WALK_IN_GOOGLE_CLIENT_ID, WALK_IN_PROGRAMS } from "../config/walkIn.js";

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const istDate = (d) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const istTime = (d) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(11, 16);

const getProgram = (code) => {
  const program = WALK_IN_PROGRAMS[code];
  if (!program) throw new ApiError(StatusCodes.NOT_FOUND, "This check-in page does not exist");
  return program;
};

// Returns { open, window, next } for "now": `window` is today's window (if any),
// `next` the next upcoming window when closed.
const windowState = (program, now = new Date()) => {
  const grace = GRACE_MINUTES * 60 * 1000;
  const windows = program.windows.map((w) => ({ start: new Date(w.start), end: new Date(w.end) }));
  const closed = now > new Date(program.closesAt);
  const current = windows.find((w) => now >= new Date(w.start.getTime() - grace) && now <= new Date(w.end.getTime() + grace));
  const next = windows.find((w) => w.start > now);
  const today = windows.find((w) => istDate(w.start) === istDate(now));
  return { open: !closed && !!current, closed, current, next, today };
};

const describe = (w) => w && { date: istDate(w.start), from: istTime(w.start), to: istTime(w.end) };

export const getWalkInProgram = (code) => {
  const program = getProgram(code);
  const s = windowState(program);
  return {
    code,
    title: program.title,
    subtitle: program.subtitle,
    feedbackUrl: program.feedbackUrl || null,
    googleClientId: WALK_IN_GOOGLE_CLIENT_ID,
    open: s.open,
    ended: s.closed || (!s.current && !s.next),
    today: describe(s.today),
    next: describe(s.next)
  };
};

// Verifies a Google Identity Services ID token with Google's tokeninfo
// endpoint (no extra dependency): audience must be our client id, issuer
// Google, email verified, token not expired.
const verifyGoogleCredential = async (credential) => {
  if (typeof credential !== "string" || credential.length < 20 || credential.length > 5000) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Google sign-in failed — please try again");
  }
  let info;
  try {
    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`, {
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) throw new Error(`tokeninfo ${res.status}`);
    info = await res.json();
  } catch {
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Google sign-in could not be verified — please try again");
  }
  const issOk = info.iss === "accounts.google.com" || info.iss === "https://accounts.google.com";
  const expOk = Number(info.exp) * 1000 > Date.now();
  const verified = info.email_verified === true || info.email_verified === "true";
  if (info.aud !== WALK_IN_GOOGLE_CLIENT_ID || !issOk || !expOk || !verified || !info.email) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Google sign-in could not be verified — please try again");
  }
  return { email: String(info.email).toLowerCase(), name: info.name || null, sub: info.sub || null };
};

export const walkInCheckIn = async (code, credential, meta = {}) => {
  const program = getProgram(code);
  const now = new Date();
  const s = windowState(program, now);
  if (!s.open) {
    if (s.closed || (!s.current && !s.next)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, `${program.title} has ended. Thank you for visiting!`);
    }
    const n = describe(s.today && s.today.start > now ? s.today : s.next);
    throw new ApiError(StatusCodes.BAD_REQUEST, n ? `${program.title} check-in opens on ${n.date} at ${n.from} IST.` : "Check-in is closed right now.");
  }

  const g = await verifyGoogleCredential(credential);
  const visitDate = istDate(now);

  const existing = await prisma.walkInCheckIn.findUnique({
    where: { programCode_visitDate_email: { programCode: code, visitDate, email: g.email } }
  });
  if (existing) {
    return { email: g.email, name: existing.name || g.name, alreadyCheckedIn: true, checkedInAt: existing.checkedInAt };
  }

  const user = await prisma.user.findFirst({ where: { email: { equals: g.email, mode: "insensitive" } }, select: { id: true } });
  try {
    const row = await prisma.walkInCheckIn.create({
      data: {
        programCode: code, visitDate, email: g.email, name: g.name, googleSub: g.sub, userId: user?.id ?? null,
        ipAddress: meta.ip ? String(meta.ip).slice(0, 64) : null,
        userAgent: meta.userAgent ? String(meta.userAgent).slice(0, 300) : null
      }
    });
    return { email: g.email, name: g.name, alreadyCheckedIn: false, checkedInAt: row.checkedInAt };
  } catch (error) {
    // Two taps at the same moment: the unique index already has the row.
    if (error?.code === "P2002") return { email: g.email, name: g.name, alreadyCheckedIn: true, checkedInAt: now };
    throw error;
  }
};

// Admin: every check-in of a programme plus per-day counts.
export const listWalkInCheckIns = async (code) => {
  const program = getProgram(code);
  const rows = await prisma.walkInCheckIn.findMany({
    where: { programCode: code },
    orderBy: { checkedInAt: "asc" },
    select: { visitDate: true, email: true, name: true, userId: true, checkedInAt: true }
  });
  const perDay = {};
  for (const r of rows) perDay[r.visitDate] = (perDay[r.visitDate] || 0) + 1;
  return {
    code,
    title: program.title,
    total: rows.length,
    uniqueStudents: new Set(rows.map((r) => r.email)).size,
    perDay,
    items: rows.map((r) => ({ ...r, checkedInAtIst: `${istDate(r.checkedInAt)} ${istTime(r.checkedInAt)}`, hasAccount: !!r.userId }))
  };
};
