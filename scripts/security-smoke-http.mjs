const baseUrl = process.env.SECURITY_TEST_BASE_URL ?? 'http://127.0.0.1:5101/api/v1';
const origin = 'http://localhost:3000';
const account = { identifier: 'test.customer@ihkam.com.sa', password: 'EhkamTest@2026' };

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const request = (path, options = {}) => fetch(`${baseUrl}${path}`, { ...options, headers: { Origin: origin, Accept: 'application/json', ...(options.headers ?? {}) } });

const login = await request('/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(account),
});
assert(login.status === 201, `Login failed with ${login.status}.`);
const loginBody = await login.json();
assert(!loginBody.data?.accessToken, 'The session token leaked in the JSON response.');
assert(loginBody.data?.user?.role === 'client', 'Unexpected login role.');

const setCookies = login.headers.getSetCookie();
const sessionSetCookie = setCookies.find((value) => value.startsWith('ehkam_session='));
const csrfSetCookie = setCookies.find((value) => value.startsWith('ehkam_csrf='));
assert(sessionSetCookie?.includes('HttpOnly'), 'Session cookie is missing HttpOnly.');
assert(sessionSetCookie?.includes('SameSite=Strict'), 'Session cookie is missing SameSite=Strict.');
assert(csrfSetCookie && !csrfSetCookie.includes('HttpOnly'), 'CSRF cookie must be browser-readable.');
const sessionCookie = sessionSetCookie.split(';')[0];
const csrfCookie = csrfSetCookie.split(';')[0];
const csrfToken = csrfCookie.slice('ehkam_csrf='.length);
const cookie = `${sessionCookie}; ${csrfCookie}`;

const profile = await request('/auth/profile', { headers: { Cookie: cookie } });
assert(profile.status === 200, `Authenticated profile failed with ${profile.status}.`);
assert(profile.headers.get('x-content-type-options') === 'nosniff', 'Security headers are missing.');
assert(!profile.headers.get('x-powered-by'), 'Technology disclosure header is present.');
assert(profile.headers.get('access-control-allow-origin') === origin, 'CORS origin is not restricted correctly.');
assert(profile.headers.get('access-control-allow-credentials') === 'true', 'Credentialed CORS is not enabled.');

const forbiddenAdmin = await request('/admin/overview', { headers: { Cookie: cookie } });
assert(forbiddenAdmin.status === 403, `Client reached admin endpoint: ${forbiddenAdmin.status}.`);

const csrfBlocked = await request('/auth/logout', { method: 'POST', headers: { Cookie: cookie } });
assert(csrfBlocked.status === 403, `Logout without CSRF was not blocked: ${csrfBlocked.status}.`);

const logout = await request('/auth/logout', { method: 'POST', headers: { Cookie: cookie, 'X-CSRF-Token': csrfToken } });
assert(logout.status === 201, `Logout failed with ${logout.status}.`);
const rejectedProfile = await request('/auth/profile', { headers: { Cookie: cookie } });
assert(rejectedProfile.status === 401, `Revoked session still works: ${rejectedProfile.status}.`);

console.log('HTTP security smoke passed: opaque HttpOnly session, CSRF enforcement, CORS allowlist, role authorization, security headers, and server-side revocation.');
