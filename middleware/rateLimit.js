const MAX_STORE_ENTRIES = 10000;

function defaultKeyGenerator(req) {
  return req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 60,
  message = 'Too many requests. Please try again later.',
  keyGenerator = defaultKeyGenerator
} = {}) {
  const safeWindowMs = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : 15 * 60 * 1000;
  const safeMax = Number.isFinite(max) && max > 0 ? Math.floor(max) : 60;
  const getKey = typeof keyGenerator === 'function' ? keyGenerator : defaultKeyGenerator;
  const store = new Map();

  function pruneExpired(now) {
    for (const [k, entry] of store.entries()) {
      if (entry.resetAt <= now) {
        store.delete(k);
      }
    }
  }

  const cleanupIntervalMs = Math.max(Math.min(safeWindowMs, 60 * 1000), 10 * 1000);
  const timer = setInterval(() => {
    pruneExpired(Date.now());
  }, cleanupIntervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    let key;
    try {
      key = String(getKey(req) || defaultKeyGenerator(req));
    } catch {
      key = defaultKeyGenerator(req);
    }

    let entry = store.get(key);
    if (!entry || entry.resetAt <= now) {
      if (store.size >= MAX_STORE_ENTRIES) {
        pruneExpired(now);
        if (store.size >= MAX_STORE_ENTRIES) {
          const oldestKey = store.keys().next().value;
          if (oldestKey !== undefined) {
            store.delete(oldestKey);
          }
        }
      }
      entry = { count: 0, resetAt: now + safeWindowMs };
      store.set(key, entry);
    }

    entry.count += 1;

    const remaining = Math.max(0, safeMax - entry.count);
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader('X-RateLimit-Limit', String(safeMax));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > safeMax) {
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: message });
    }

    return next();
  };
}

module.exports = { createRateLimiter };
