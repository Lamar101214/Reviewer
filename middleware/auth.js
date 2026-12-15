const { loadDB } = require('../storage/db');

function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  const db = loadDB();
  const user = db.users.find(u => u.id === req.session.userId);
  if (!user) {
    req.session.userId = null;
    return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }
  if (user.status === 'suspended') {
    req.session.userId = null;
    return res.status(403).json({ error: 'Your account has been suspended by the Administrator.' });
  }
  if (user.status === 'pending') {
    req.session.userId = null;
    return res.status(403).json({ error: 'Your account is awaiting Administrator approval.' });
  }
  req.currentUser = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.currentUser || req.currentUser.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden: Sovereign Admin privileges required.' });
  }
  next();
}

module.exports = { requireAuth, requireAdmin };
