// Roles that use the participant (student-like) event flow: see/register/check
// in to workshops with the same visibility rules. STAFF = office / non-teaching
// staff who sign up with the Staff option (Dec 2026).
export const PARTICIPANT_ROLES = ["STUDENT", "STAFF"];

// Workshops of a staffOnly course are for Faculty/Staff only. Everyone except
// STAFF / admin / instructors gets this extra event filter.
const STAFF_ONLY_VIEWERS = ["STAFF", "ADMIN", "INSTRUCTOR", "ASSOCIATE_INSTRUCTOR"];
export const hidesStaffOnly = (user) => !STAFF_ONLY_VIEWERS.includes(user?.role);
export const NOT_STAFF_ONLY = { NOT: { course: { is: { staffOnly: true } } } };

// Institute LDAP emails accepted for Staff / Faculty signup. Some departments
// run their own mail domain (ESE staff have @ese.iitb.ac.in, user 18 Dec 2026).
export const STAFF_EMAIL_DOMAINS = ["@iitb.ac.in", "@ese.iitb.ac.in"];
export const isStaffInstituteEmail = (email) => {
  const e = String(email || "").trim().toLowerCase();
  return STAFF_EMAIL_DOMAINS.some((d) => e.endsWith(d));
};
