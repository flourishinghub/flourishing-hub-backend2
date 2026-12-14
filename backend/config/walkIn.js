// Walk-in (no-login) check-in programmes. Times are IST. A programme accepts
// check-ins only inside one of its windows (plus GRACE_MINUTES either side)
// and never after `closesAt`.
//
// The Google OAuth client id is public (it is embedded in the browser page),
// so a default here is fine; GOOGLE_CLIENT_ID in the environment overrides it.
export const WALK_IN_GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "431003292677-nhs1ss22mkcnvbkj8kdsag3td3fja21m.apps.googleusercontent.com";

// feedbackUrl (1 Dec 2026): Google Form shown as a button after check-in.
export const GRACE_MINUTES = 30;

const days = (from, to, start, end) => {
  const out = [];
  for (let d = from; d <= to; d += 1) {
    const day = `2026-12-${String(d).padStart(2, "0")}`;
    out.push({ start: `${day}T${start}:00+05:30`, end: `${day}T${end}:00+05:30` });
  }
  return out;
};

export const WALK_IN_PROGRAMS = {
  "recharge-zone": {
    title: "Recharge Zone",
    feedbackUrl: "https://forms.gle/V4aMPPNyzx6VsRzq8",
    subtitle: "Student Wellness Centre, IIT Bombay",
    // 1-6 Dec 6-10 PM, 7-10 Dec 4-8 PM (mam's notice, 27 Nov 2026); 3 Dec changed to 4-10 PM (user, 3 Dec); from 4 Dec every day 4-10 PM till 10 Dec (user, 4 Dec); extended 12-15 Dec 4-10 PM (user, 12 + 14 Dec)
    windows: [...days(1, 2, "18:00", "22:00"), ...days(3, 10, "16:00", "22:00"), ...days(12, 15, "16:00", "22:00")],
    closesAt: "2026-12-15T22:30:00+05:30"
  },
  // Separate stall, same timings as the Recharge Zone (Revati mam, 30 Nov 2026).
  "art-therapy": {
    title: "Art Therapy Stall",
    feedbackUrl: "https://forms.gle/Kif8NqzaEjkMTFpg7",
    subtitle: "Student Wellness Centre, IIT Bombay",
    windows: [...days(1, 2, "18:00", "22:00"), ...days(3, 10, "16:00", "22:00"), ...days(12, 15, "16:00", "22:00")],
    closesAt: "2026-12-15T22:30:00+05:30"
  },
  "art-therapy-test": {
    title: "Art Therapy Stall (TEST)",
    feedbackUrl: "https://forms.gle/Kif8NqzaEjkMTFpg7",
    subtitle: "Test page — not counted",
    windows: [{ start: "2026-11-30T00:00:00+05:30", end: "2026-12-10T22:00:00+05:30" }],
    closesAt: "2026-12-10T22:30:00+05:30"
  },
  // Always-open copy for testing the flow before 1 Dec; its rows are kept
  // separate (programCode) and can be ignored in reports.
  "recharge-zone-test": {
    title: "Recharge Zone (TEST)",
    feedbackUrl: "https://forms.gle/V4aMPPNyzx6VsRzq8",
    subtitle: "Test page — not counted",
    windows: [{ start: "2026-11-30T00:00:00+05:30", end: "2026-12-10T22:00:00+05:30" }],
    closesAt: "2026-12-10T22:30:00+05:30"
  }
};
