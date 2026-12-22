const {getFirestore} = require('firebase-admin/firestore');

function normalizeRole(role) {
  return String(role || '').trim().toLowerCase();
}

function isSuperAdminData(userData) {
  if (!userData) return false;
  return normalizeRole(userData.platformRole) === 'super_admin'
    || normalizeRole(userData.role) === 'super_admin';
}

function restaurantIdsFromUser(userData) {
  if (!userData) return [];
  const primaryId = userData.restaurantId;
  let restaurantIds = userData.restaurantIds;
  if (!Array.isArray(restaurantIds) || restaurantIds.length === 0) {
    restaurantIds = primaryId ? [primaryId] : [];
  }
  const combined = primaryId ? [primaryId, ...restaurantIds] : restaurantIds;
  return [...new Set(combined.filter(Boolean))];
}

async function loadUser(uid) {
  const snap = await getFirestore().collection('users').doc(uid).get();
  return {exists: snap.exists, data: snap.exists ? snap.data() : null, id: uid};
}

async function loadMembership(uid, restaurantId) {
  const snap = await getFirestore()
    .collection('users')
    .doc(uid)
    .collection('memberships')
    .doc(restaurantId)
    .get();
  return snap.exists ? snap.data() : null;
}

async function requireAuth(request) {
  if (!request.auth || !request.auth.uid) {
    const error = new Error('Sign in required.');
    error.code = 'unauthenticated';
    throw error;
  }
  return request.auth;
}

async function requireSuperAdmin(request) {
  const auth = await requireAuth(request);
  const user = await loadUser(auth.uid);
  if (!user.exists || !isSuperAdminData(user.data)) {
    const error = new Error('Super Admin permission required.');
    error.code = 'permission-denied';
    throw error;
  }
  return {auth, user};
}

async function roleForRestaurant(uid, restaurantId) {
  const membership = await loadMembership(uid, restaurantId);
  if (membership && membership.status === 'active' && membership.role) {
    return normalizeRole(membership.role);
  }
  const user = await loadUser(uid);
  if (!user.exists) return '';
  if (!restaurantIdsFromUser(user.data).includes(restaurantId) && !isSuperAdminData(user.data)) {
    return '';
  }
  return normalizeRole(user.data.role);
}

async function requireManagerOf(request, restaurantId) {
  const auth = await requireAuth(request);
  const user = await loadUser(auth.uid);
  if (user.exists && isSuperAdminData(user.data)) {
    return {auth, user, role: 'super_admin'};
  }
  const role = await roleForRestaurant(auth.uid, restaurantId);
  if (role !== 'manager' && role !== 'admin') {
    const error = new Error('Manager permission required for this restaurant.');
    error.code = 'permission-denied';
    throw error;
  }
  return {auth, user, role};
}

async function countActiveManagers(restaurantId) {
  const db = getFirestore();
  const memberships = await db.collectionGroup('memberships')
    .where('restaurantId', '==', restaurantId)
    .where('status', '==', 'active')
    .where('role', '==', 'manager')
    .get();
  if (!memberships.empty) {
    return memberships.size;
  }

  const users = await db.collection('users').get();
  let count = 0;
  users.forEach((docSnap) => {
    const data = docSnap.data() || {};
    const role = normalizeRole(data.role);
    if ((role === 'manager' || role === 'admin') && restaurantIdsFromUser(data).includes(restaurantId)) {
      count += 1;
    }
  });
  return count;
}

module.exports = {
  normalizeRole,
  isSuperAdminData,
  restaurantIdsFromUser,
  loadUser,
  loadMembership,
  requireAuth,
  requireSuperAdmin,
  roleForRestaurant,
  requireManagerOf,
  countActiveManagers,
};
