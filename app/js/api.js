/** Fetch wrapper for /api: JSON in/out, session expiry → login, errors → thrown ApiError (with Dutch message). */
export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

let redirecting = false;

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Geen verbinding met de server.');
  }
  if (res.status === 401 && !redirecting) {
    redirecting = true;
    window.pbRedirecting = true; // no "leave page?" prompt; unsaved scores are stashed and resent after login
    location.href = '/login'; // session expired → Google login, then back to the app
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 403 && data.error === 'forbidden') location.href = '/denied.html'; // removed from the allow-list
  if (!res.ok) throw new ApiError(res.status, data.error || `Fout ${res.status}`);
  return data;
}

export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p, {}); // body so the server's JSON-only CSRF guard accepts it
