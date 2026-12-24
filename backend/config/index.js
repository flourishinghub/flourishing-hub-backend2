import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const splitCsv = (value) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  API_PREFIX: z.string().default("/api/v1"),
  APP_NAME: z.string().default("Flourish Hub Backend"),
  // .trim() matters here specifically: a stray trailing space on this var in
  // the Render dashboard (easy to introduce via copy-paste, invisible in the
  // UI's text input) got concatenated straight into password-reset links
  // (`${CLIENT_URL}/reset-password?...`) — the space became a literal %20
  // inside the hostname when a student clicked the link, breaking DNS
  // resolution entirely and locking them out of self-service password reset.
  CLIENT_URL: z.string().trim().default("http://localhost:3000"),
  CLIENT_URLS: z
    .string()
    .optional()
    .transform((value) => (value ? splitCsv(value) : [])),
  TRUST_PROXY: z.union([z.string(), z.coerce.number(), z.boolean()]).default(1),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(10),
  JWT_REFRESH_SECRET: z.string().min(10),
  JWT_ACCESS_TTL: z.string().default("15m"),
  JWT_REFRESH_TTL: z.string().default("7d"),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(15 * 60 * 1000),
  RATE_LIMIT_MAX: z.coerce.number().default(1000),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().default(30),
  CACHE_TTL_SECONDS: z.coerce.number().default(60),
  // Off by default — per-query logging is too verbose to leave on
  // permanently. Flip to "true" (Render dashboard env var, no redeploy of
  // code needed) during a known high-load window to get exact query text +
  // duration in the logs instead of only endpoint-level response time.
  PRISMA_QUERY_LOGGING: z.enum(["true", "false"]).default("false"),
  // Live Wellness grades Google Sheet (cron/wellnessSheetSync.cron.js). The sync
  // stays off until both the sheet's Apps Script web app URL and the secret
  // shared with that script (scripts/wellness-sheet-webapp.gs) are set.
  WELLNESS_SHEET_WEBAPP_URL: z.string().trim().optional(),
  WELLNESS_SHEET_SECRET: z.string().trim().optional(),
  WELLNESS_SHEET_CRON: z.string().default("15 * * * *"),
  // Test accounts left out of the sheet, the same rows removed by hand from
  // the CSVs sent to the course coordinator.
  WELLNESS_SHEET_EXCLUDE_ROLLS: z
    .string()
    .default("0028,28B2020,23CS101")
    .transform(splitCsv),
  // Live attendance sheet for every other course, one tab per course
  // (cron/coursesSheetSync.cron.js); same web app script, its own sheet + secret.
  // Test accounts left out are WELLNESS_SHEET_EXCLUDE_ROLLS.
  COURSES_SHEET_WEBAPP_URL: z.string().trim().optional(),
  COURSES_SHEET_SECRET: z.string().trim().optional(),
  // 20 past each hour (5 min after the Wellness sheet), so the two heavy syncs don't overlap.
  COURSES_SHEET_CRON: z.string().default("20 * * * *"),
  // Live FLC attendance sheet (cron/flcSheetSync.cron.js); same web app script, its own
  // sheet + secret. Reads one small course, so it can run every 5 minutes.
  FLC_SHEET_WEBAPP_URL: z.string().trim().optional(),
  FLC_SHEET_SECRET: z.string().trim().optional(),
  FLC_SHEET_CRON: z.string().default("*/5 * * * *")
});

const parsedEnv = envSchema.parse(process.env);

export const env = {
  ...parsedEnv,
  CLIENT_URLS: parsedEnv.CLIENT_URLS.length ? parsedEnv.CLIENT_URLS : [parsedEnv.CLIENT_URL]
};



