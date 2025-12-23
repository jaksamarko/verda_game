const fs = require('fs');

function safeReadJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function createEnv({ clientEnvPath } = {}) {
  const clientEnv = clientEnvPath ? safeReadJson(clientEnvPath) : {};

  function getRaw(name) {
    if (Object.prototype.hasOwnProperty.call(clientEnv, name)) {
      return clientEnv[name];
    }
    return undefined;
  }

  function number(name, fallback) {
    const raw = getRaw(name);
    const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
    return Number.isFinite(num) ? num : fallback;
  }

  function bool(name, fallback) {
    const raw = getRaw(name);
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'string') {
      const v = raw.toLowerCase();
      if (v === 'true') return true;
      if (v === 'false') return false;
    }
    return fallback;
  }

  function value(name, fallback) {
    const raw = getRaw(name);
    return raw === undefined ? fallback : raw;
  }

  return { clientEnv, getRaw, number, bool, value };
}

module.exports = { createEnv };
