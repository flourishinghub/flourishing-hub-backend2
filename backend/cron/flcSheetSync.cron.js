import cron from "node-cron";
import { env } from "../config/index.js";
import { prisma } from "../database/prisma.js";
import { buildFlcTables } from "../services/flcAttendanceExport.service.js";
import { postTabsToSheet } from "../services/sheetWebApp.service.js";

// Keeps a separate Google Sheet with the live Flourishing Leadership Course (FLC)
// attendance: one line per student, one line per session.

// Arbitrary constant, distinct from the Wellness and courses sheets': one instance syncs at a time.
const SYNC_LOCK_KEY = 74_301_024;

const istStamp = (d) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 16).replace("T", " ") + " IST";

export const isFlcSheetConfigured = () => Boolean(env.FLC_SHEET_WEBAPP_URL && env.FLC_SHEET_SECRET);

export const syncFlcSheet = async () => {
  if (!isFlcSheetConfigured()) throw new Error("FLC_SHEET_WEBAPP_URL / FLC_SHEET_SECRET not set");
  const started = Date.now();
  const { students, sessions } = await buildFlcTables({ excludeRolls: env.WELLNESS_SHEET_EXCLUDE_ROLLS });
  await postTabsToSheet(env.FLC_SHEET_WEBAPP_URL, env.FLC_SHEET_SECRET, [
    { title: "FLC Attendance", values: students },
    { title: "Sessions", values: sessions },
    {
      title: "About",
      values: [
        ["Last updated", istStamp(new Date())],
        ["Students", String(students.length - 1)],
        ["Sessions", String(sessions.length - 1)],
        ["Source", "Flourishing Hub website, Flourishing Leadership Course"],
        ["Rule", "Present = signed the physical sheet AND checked in on the website. Pending = checked in, sheet not marked yet."],
        ["Several sessions of one module", "The student's best session is shown (Present first)."],
        ["Note", `Updated automatically by the website (schedule "${env.FLC_SHEET_CRON}", UTC). Edits in these tabs are overwritten; copy a tab to work on it.`]
      ]
    }
  ]);
  return { students: students.length - 1, sessions: sessions.length - 1, seconds: Math.round((Date.now() - started) / 1000) };
};

// Every Render instance runs this cron; a transaction-scoped advisory lock lets
// only one of them sync per tick.
const syncWithLock = async () => {
  try {
    await prisma.$transaction(
      async (tx) => {
        const [{ locked }] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(${SYNC_LOCK_KEY}) AS locked`;
        if (locked) await syncFlcSheet();
      },
      { maxWait: 10_000, timeout: 4 * 60_000 }
    );
  } catch (err) {
    console.error("[flc-sheet] sync failed:", err.message);
  }
};

export const startFlcSheetCron = () => {
  if (!isFlcSheetConfigured()) {
    console.log("[flc-sheet] not configured, cron not started");
    return;
  }
  cron.schedule(env.FLC_SHEET_CRON, syncWithLock);
  console.log(`[flc-sheet] cron started (${env.FLC_SHEET_CRON})`);
};
