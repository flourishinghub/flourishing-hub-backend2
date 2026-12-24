// Rebuilds the live FLC attendance Google Sheet now, without waiting for the cron:
//   node scripts/sync-flc-sheet.js
import { prisma } from "../database/prisma.js";
import { syncFlcSheet } from "../cron/flcSheetSync.cron.js";

try {
  const r = await syncFlcSheet();
  console.log(`FLC sheet updated in ${r.seconds}s: ${r.students} students, ${r.sessions} sessions`);
} catch (err) {
  console.error("FLC sheet sync failed:", err.message);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
