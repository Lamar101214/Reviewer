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
  if (user.status && user.status !== 'approved') {
    req.session.userId = null;
    return res.status(403).json({ error: 'Account access is restricted. Contact the Administrator.' });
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

function getSectionMembership(db, userId, sectionId) {
  if (!db || !userId || !sectionId || !Array.isArray(db.sectionMembers)) {
    return null;
  }
  return (
    db.sectionMembers.find((m) => m && m.sectionId === sectionId && m.userId === userId) || null
  );
}

function isSectionMember(db, user, sectionId) {
  if (!user || !sectionId) return false;
  if (user.role === 'admin') return true;
  const membership = getSectionMembership(db, user.id, sectionId);
  return Boolean(membership && membership.status === 'approved');
}

function isSectionOfficer(db, user, sectionId) {
  if (!user || !sectionId) return false;
  if (user.role === 'admin') return true;
  const membership = getSectionMembership(db, user.id, sectionId);
  return Boolean(membership && membership.status === 'approved' && membership.role === 'officer');
}

function canPostInSection(db, user, sectionId) {
  if (!db || !user || !sectionId) return false;
  if (user.role === 'admin') return true;
  const section = Array.isArray(db.sections)
    ? db.sections.find((s) => s && s.id === sectionId)
    : null;
  if (section && section.createdBy === user.id) return true;
  const membership = getSectionMembership(db, user.id, sectionId);
  return Boolean(
    membership &&
      membership.status === 'approved' &&
      (membership.role === 'officer' || membership.role === 'contributor')
  );
}

function getUserSectionIds(db, user) {
  if (!user || !db) return [];
  if (user.role === 'admin') {
    return (db.sections || []).map((s) => s.id);
  }
  return (db.sectionMembers || [])
    .filter((m) => m && m.userId === user.id && m.status === 'approved')
    .map((m) => m.sectionId);
}

function requireSectionAccess(req, res, next) {
  if (!req.currentUser) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  const sectionId = req.params.id || req.params.sectionId;
  const db = loadDB();
  const section = (db.sections || []).find((s) => s && s.id === sectionId);
  if (!section) {
    return res.status(404).json({ error: 'Section not found.' });
  }
  if (!isSectionMember(db, req.currentUser, sectionId)) {
    return res.status(403).json({ error: 'Forbidden: You are not an approved member of this section.' });
  }
  req.section = section;
  next();
}

function requireSectionOfficer(req, res, next) {
  if (!req.currentUser) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  const sectionId = req.params.id || req.params.sectionId;
  const db = loadDB();
  const section = (db.sections || []).find((s) => s && s.id === sectionId);
  if (!section) {
    return res.status(404).json({ error: 'Section not found.' });
  }
  if (!isSectionOfficer(db, req.currentUser, sectionId)) {
    return res
      .status(403)
      .json({ error: 'Forbidden: Section Officer or Platform Admin privileges required.' });
  }
  req.section = section;
  next();
}

module.exports = {
  requireAuth,
  requireAdmin,
  getSectionMembership,
  isSectionMember,
  isSectionOfficer,
  canPostInSection,
  getUserSectionIds,
  requireSectionAccess,
  requireSectionOfficer
};
