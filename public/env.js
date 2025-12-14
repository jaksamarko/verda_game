let cachedEnv = null;

export async function loadEnv() {
  if (cachedEnv) return cachedEnv;
  try {
    const res = await fetch('/env.json', { cache: 'no-store' });
    if (res.ok) {
      cachedEnv = await res.json();
      if (typeof window !== 'undefined') {
        window.__ENV = cachedEnv;
      }
      return cachedEnv;
    }
  } catch (_) {}
  cachedEnv = {};
  if (typeof window !== 'undefined') {
    window.__ENV = cachedEnv;
  }
  return cachedEnv;
}

export function getEnv(key, defaultValue = undefined) {
  if (!cachedEnv && typeof window !== 'undefined' && window.__ENV) {
    cachedEnv = window.__ENV;
  }
  if (cachedEnv && Object.prototype.hasOwnProperty.call(cachedEnv, key)) {
    return cachedEnv[key];
  }
  return defaultValue;
}
