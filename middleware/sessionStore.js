const session = require('express-session');
const { loadDB, updateDB } = require('../storage/db');

const DEFAULT_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const DEFAULT_TOUCH_THROTTLE_MS = 1000 * 60 * 60; // 1 hour
const DEFAULT_CLEANUP_INTERVAL_MS = 1000 * 60 * 15; // 15 minutes

function invokeCallback(callback, err, value) {
  if (typeof callback !== 'function') return;
  setImmediate(() => {
    if (arguments.length >= 3) {
      callback(err, value);
    } else {
      callback(err);
    }
  });
}

function parseExpiresAt(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function computeExpiresAt(sess, defaultTtlMs) {
  const now = Date.now();
  if (sess && sess.cookie) {
    if (sess.cookie.expires) {
      const parsed = new Date(sess.cookie.expires).getTime();
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    if (typeof sess.cookie.maxAge === 'number' && Number.isFinite(sess.cookie.maxAge)) {
      return now + sess.cookie.maxAge;
    }
    if (
      typeof sess.cookie.originalMaxAge === 'number' &&
      Number.isFinite(sess.cookie.originalMaxAge)
    ) {
      return now + sess.cookie.originalMaxAge;
    }
  }
  return now + defaultTtlMs;
}

function isEntryExpired(entry, now) {
  if (!entry || typeof entry !== 'object' || !entry.sess || typeof entry.sess !== 'object') {
    return true;
  }
  const entryExpiresAt = parseExpiresAt(entry.expiresAt);
  if (entryExpiresAt !== null && entryExpiresAt <= now) {
    return true;
  }
  if (entry.sess.cookie && entry.sess.cookie.expires) {
    const cookieExpires = new Date(entry.sess.cookie.expires).getTime();
    if (Number.isFinite(cookieExpires) && cookieExpires <= now) {
      return true;
    }
  }
  return false;
}

function pruneSessionsInPlace(sessions, now) {
  if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) {
    return 0;
  }
  let removed = 0;
  for (const [sid, entry] of Object.entries(sessions)) {
    if (isEntryExpired(entry, now)) {
      delete sessions[sid];
      removed += 1;
    }
  }
  return removed;
}

class AppSessionStore extends session.Store {
  constructor(options = {}) {
    super();
    this.defaultTtlMs =
      Number.isFinite(options.defaultTtlMs) && options.defaultTtlMs > 0
        ? options.defaultTtlMs
        : DEFAULT_TTL_MS;
    this.touchThrottleMs =
      Number.isFinite(options.touchThrottleMs) && options.touchThrottleMs >= 0
        ? options.touchThrottleMs
        : DEFAULT_TOUCH_THROTTLE_MS;
    this.cleanupIntervalMs =
      Number.isFinite(options.cleanupIntervalMs) && options.cleanupIntervalMs > 0
        ? options.cleanupIntervalMs
        : DEFAULT_CLEANUP_INTERVAL_MS;

    this.cleanupTimer = setInterval(() => {
      this.pruneExpired().catch((err) => {
        console.error('Session store periodic cleanup error:', err && err.message ? err.message : err);
      });
    }, this.cleanupIntervalMs);

    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  stopCleanup() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  async pruneExpired() {
    const now = Date.now();
    const db = loadDB();
    const sessions = db && db.sessions && typeof db.sessions === 'object' ? db.sessions : {};

    let hasExpired = false;
    for (const entry of Object.values(sessions)) {
      if (isEntryExpired(entry, now)) {
        hasExpired = true;
        break;
      }
    }
    if (!hasExpired) return 0;

    return updateDB((draft, controls) => {
      const removed = pruneSessionsInPlace(draft.sessions, Date.now());
      if (removed === 0) {
        controls.skipSave();
      }
      return removed;
    });
  }

  get(sid, callback) {
    try {
      const db = loadDB();
      const sessions = db && db.sessions && typeof db.sessions === 'object' ? db.sessions : {};
      const entry = Object.prototype.hasOwnProperty.call(sessions, sid) ? sessions[sid] : null;
      const now = Date.now();

      if (!entry || isEntryExpired(entry, now)) {
        return invokeCallback(callback, null, null);
      }

      const clonedSess = JSON.parse(JSON.stringify(entry.sess));
      return invokeCallback(callback, null, clonedSess);
    } catch (err) {
      return invokeCallback(callback, err);
    }
  }

  set(sid, sess, callback) {
    let serializedSess;
    let expiresAt;
    try {
      serializedSess = JSON.parse(JSON.stringify(sess));
      expiresAt = computeExpiresAt(sess, this.defaultTtlMs);
    } catch (err) {
      return invokeCallback(callback, err);
    }

    updateDB((draft, controls) => {
      const now = Date.now();
      const pruned = pruneSessionsInPlace(draft.sessions, now);

      if (expiresAt <= now) {
        const hadSession = Object.prototype.hasOwnProperty.call(draft.sessions, sid);
        if (hadSession) {
          delete draft.sessions[sid];
        } else if (pruned === 0) {
          controls.skipSave();
        }
        return;
      }

      draft.sessions[sid] = {
        sess: serializedSess,
        expiresAt
      };
    })
      .then(() => {
        if (typeof callback === 'function') callback(null);
      })
      .catch((err) => {
        if (typeof callback === 'function') callback(err);
      });
  }

  destroy(sid, callback) {
    updateDB((draft, controls) => {
      const now = Date.now();
      const hadSession = Object.prototype.hasOwnProperty.call(draft.sessions, sid);
      if (hadSession) {
        delete draft.sessions[sid];
      }
      const pruned = pruneSessionsInPlace(draft.sessions, now);
      if (!hadSession && pruned === 0) {
        controls.skipSave();
      }
    })
      .then(() => {
        if (typeof callback === 'function') callback(null);
      })
      .catch((err) => {
        if (typeof callback === 'function') callback(err);
      });
  }

  touch(sid, sess, callback) {
    const now = Date.now();
    const newExpiresAt = computeExpiresAt(sess, this.defaultTtlMs);

    try {
      const db = loadDB();
      const sessions = db && db.sessions && typeof db.sessions === 'object' ? db.sessions : {};
      const existing = Object.prototype.hasOwnProperty.call(sessions, sid) ? sessions[sid] : null;
      if (!existing || isEntryExpired(existing, now)) {
        return invokeCallback(callback, null);
      }

      const existingExpiresAt = parseExpiresAt(existing.expiresAt);
      if (
        existingExpiresAt !== null &&
        existingExpiresAt > now &&
        Math.abs(newExpiresAt - existingExpiresAt) < this.touchThrottleMs
      ) {
        return invokeCallback(callback, null);
      }
    } catch (err) {
      return invokeCallback(callback, err);
    }

    let clonedCookie = null;
    try {
      clonedCookie = sess && sess.cookie ? JSON.parse(JSON.stringify(sess.cookie)) : null;
    } catch (err) {
      return invokeCallback(callback, err);
    }

    updateDB((draft, controls) => {
      const writeNow = Date.now();
      const pruned = pruneSessionsInPlace(draft.sessions, writeNow);
      const current = Object.prototype.hasOwnProperty.call(draft.sessions, sid)
        ? draft.sessions[sid]
        : null;

      if (!current || isEntryExpired(current, writeNow)) {
        if (pruned === 0) controls.skipSave();
        return;
      }

      const currentExpiresAt = parseExpiresAt(current.expiresAt);
      if (
        currentExpiresAt !== null &&
        currentExpiresAt > writeNow &&
        Math.abs(newExpiresAt - currentExpiresAt) < this.touchThrottleMs
      ) {
        if (pruned === 0) controls.skipSave();
        return;
      }

      if (clonedCookie) {
        current.sess.cookie = clonedCookie;
      }
      current.expiresAt = newExpiresAt;
    })
      .then(() => {
        if (typeof callback === 'function') callback(null);
      })
      .catch((err) => {
        if (typeof callback === 'function') callback(err);
      });
  }

  all(callback) {
    try {
      const db = loadDB();
      const sessions = db && db.sessions && typeof db.sessions === 'object' ? db.sessions : {};
      const now = Date.now();
      const active = Object.create(null);

      for (const [sid, entry] of Object.entries(sessions)) {
        if (!isEntryExpired(entry, now)) {
          active[sid] = JSON.parse(JSON.stringify(entry.sess));
        }
      }

      return invokeCallback(callback, null, active);
    } catch (err) {
      return invokeCallback(callback, err);
    }
  }

  length(callback) {
    this.all((err, sessions) => {
      if (err) {
        if (typeof callback === 'function') callback(err);
        return;
      }
      if (typeof callback === 'function') callback(null, Object.keys(sessions).length);
    });
  }

  clear(callback) {
    updateDB((draft, controls) => {
      if (!draft.sessions || Object.keys(draft.sessions).length === 0) {
        controls.skipSave();
        return;
      }
      draft.sessions = {};
    })
      .then(() => {
        if (typeof callback === 'function') callback(null);
      })
      .catch((err) => {
        if (typeof callback === 'function') callback(err);
      });
  }
}

AppSessionStore.AppSessionStore = AppSessionStore;

module.exports = AppSessionStore;
