// Roles that use the participant (student-like) event flow: see/register/check
// in to workshops with the same visibility rules. STAFF = office / non-teaching
// staff who sign up with the Staff option (Dec 2026).
export const PARTICIPANT_ROLES = ["STUDENT", "STAFF"];

// Workshops of a staffOnly course are for Faculty/Staff only. Everyone except
// STAFF / admin / instructors gets this extra event filter.
const STAFF_ONLY_VIEWERS = ["STAFF", "ADMIN", "INSTRUCTOR", "ASSOCIATE_INSTRUCTOR"];
export const hidesStaffOnly = (user) => !STAFF_ONLY_VIEWERS.includes(user?.role);
export const NOT_STAFF_ONLY = { NOT: { course: { is: { staffOnly: true } } } };
