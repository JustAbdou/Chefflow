/**
 * Weekly report recipients come from existing Chefflow accounts.
 * users/{uid}.role is the permission source of truth. Weekly reports go only to role "manager".
 * Restaurant access is users/{uid}.restaurantId plus restaurantIds, matching the app.
 */

const MANAGER_PERMISSION_ROLES = new Set(['manager']);

function normalizeRole(role) {
  return String(role || '').trim().toLowerCase();
}

function hasManagerPermissions(userData) {
  return MANAGER_PERMISSION_ROLES.has(normalizeRole(userData && userData.role));
}

function getUserRestaurantIds(userData) {
  if (!userData) return [];
  const primaryId = userData.restaurantId;
  let restaurantIds = userData.restaurantIds;
  if (!Array.isArray(restaurantIds) || restaurantIds.length === 0) {
    restaurantIds = primaryId ? [primaryId] : [];
  }
  const combined = primaryId ? [primaryId, ...restaurantIds] : restaurantIds;
  return [...new Set(combined.filter(Boolean))];
}

function accountEmail(authUser, userData) {
  const authEmail = authUser && typeof authUser.email === 'string' ? authUser.email.trim() : '';
  if (authEmail) return authEmail;
  const docEmail = userData && typeof userData.email === 'string' ? userData.email.trim() : '';
  return docEmail;
}

function isActiveAuthUser(authUser) {
  return Boolean(authUser && authUser.disabled !== true);
}

/**
 * Decide whether this account may receive a weekly report, using a fresh user
 * document and a fresh Auth record. Call immediately before generating a send.
 */
function evaluateReportRecipient({userDocExists, userData, authUser}) {
  if (!userDocExists || !userData) {
    return {eligible: false, reason: 'missing-user-document'};
  }
  if (!authUser) {
    return {eligible: false, reason: 'missing-auth-account'};
  }
  if (!isActiveAuthUser(authUser)) {
    return {eligible: false, reason: 'inactive-account'};
  }
  if (!hasManagerPermissions(userData)) {
    return {eligible: false, reason: 'no-manager-permissions'};
  }
  const restaurantIds = getUserRestaurantIds(userData);
  if (restaurantIds.length === 0) {
    return {eligible: false, reason: 'no-restaurant-assignment'};
  }
  const email = accountEmail(authUser, userData);
  if (!email || !email.includes('@')) {
    return {eligible: false, reason: 'missing-account-email'};
  }
  return {
    eligible: true,
    email,
    restaurantIds,
    role: normalizeRole(userData.role),
    fullName: userData.fullName || userData.name || '',
  };
}

module.exports = {
  MANAGER_PERMISSION_ROLES,
  normalizeRole,
  hasManagerPermissions,
  getUserRestaurantIds,
  accountEmail,
  isActiveAuthUser,
  evaluateReportRecipient,
};
