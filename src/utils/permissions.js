export function normalizeRole(role) {
  return String(role || '').trim().toLowerCase();
}

export function isSuperAdmin(userData) {
  if (!userData) return false;
  return (
    normalizeRole(userData.platformRole) === 'super_admin' ||
    normalizeRole(userData.role) === 'super_admin'
  );
}

export function restaurantIdsFromUser(userData) {
  if (!userData) return [];
  const primaryId = userData.restaurantId;
  let restaurantIds = userData.restaurantIds;
  if (!Array.isArray(restaurantIds) || restaurantIds.length === 0) {
    restaurantIds = primaryId ? [primaryId] : [];
  }
  const combined = primaryId ? [primaryId, ...restaurantIds] : restaurantIds;
  return [...new Set(combined.filter(Boolean))];
}

export function membershipForRestaurant(memberships, restaurantId) {
  if (!restaurantId || !Array.isArray(memberships)) return null;
  return memberships.find((item) => item.restaurantId === restaurantId && item.status !== 'removed') || null;
}

export function roleForRestaurant(userData, restaurantId, memberships = []) {
  const membership = membershipForRestaurant(memberships, restaurantId);
  if (membership && membership.role) {
    return normalizeRole(membership.role);
  }
  return normalizeRole(userData && userData.role);
}

export function isManagerForRestaurant(userData, restaurantId, memberships = []) {
  const role = roleForRestaurant(userData, restaurantId, memberships);
  return role === 'manager' || role === 'admin';
}

export function canAccessAdminPanel(userData, memberships = []) {
  if (isSuperAdmin(userData)) return true;
  if (['manager', 'admin'].includes(normalizeRole(userData && userData.role))) return true;
  return (memberships || []).some(
    (item) => item.status !== 'removed' && ['manager', 'admin'].includes(normalizeRole(item.role)),
  );
}
