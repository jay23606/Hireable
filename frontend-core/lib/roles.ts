export const STANDARD_ROLES: readonly string[] = [
  'Frontend Developer',
  'Backend Developer',
  'Full Stack Engineer',
  'Software Engineer',
  'Mobile Developer (iOS / Android)',
  'DevOps & Cloud Engineer',
  'Site Reliability Engineer (SRE)',
  'Data Scientist',
  'Machine Learning / AI Engineer',
  'Data Engineer',
  'Data Analyst',
  'Product Manager (Technical)',
  'UI/UX Designer & Engineer',
  'Cybersecurity Engineer',
  'QA & Automation Engineer',
  'QA Engineer',
  'Systems & Embedded Engineer',
  'Accounts Intern',
  'Financial Analyst',
  'Audit Associate',
  'HR Specialist',
  'Talent Acquisition Associate',
  'Sales Executive',
  'Business Development Associate',
  'Marketing Associate',
  'Content Writer',
  'Operations Coordinator',
  'Supply Chain Analyst',
  'Business Analyst',
  'Project Manager',
  'Customer Success Associate',
  'Graphic Designer',
  'UX Researcher',
  'Legal Associate',
] as const;

export const OTHER_OPTION = 'Other (Type custom role)';

export function filterRoles(query: string, roles: readonly string[] = STANDARD_ROLES): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...roles];
  return roles.filter((role) => role.toLowerCase().includes(q));
}
