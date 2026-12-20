// Where the Workshop API lives. This is the only place the site names it (the Content-Security-Policy
// in index.html and admin.html lists the same origin: change it there too).
// The local mock (dev/mock-api.mjs) serves its own copy of this file pointing at itself.
export const API_BASE = 'https://mattestudio-api-production.up.railway.app';
