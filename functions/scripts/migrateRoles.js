/**
 * One-off migration helper.
 * Dry-run by default. Pass --apply to write.
 *
 * - Assigns platformRole super_admin to massibouldjenet@gmail.com
 * - Converts restaurant-level role "admin" to "manager"
 * - Creates memberships from existing restaurant assignments
 *
 * Does not change restaurant access.
 */
const {initializeApp} = require('firebase-admin/app');
const {getFirestore, FieldValue} = require('firebase-admin/firestore');
const {getAuth} = require('firebase-admin/auth');

const SUPER_ADMIN_EMAIL = 'massibouldjenet@gmail.com';
const apply = process.argv.includes('--apply');

function restaurantIdsFromUser(userData) {
  const primaryId = userData.restaurantId;
  let restaurantIds = userData.restaurantIds;
  if (!Array.isArray(restaurantIds) || restaurantIds.length === 0) {
    restaurantIds = primaryId ? [primaryId] : [];
  }
  const combined = primaryId ? [primaryId, ...restaurantIds] : restaurantIds;
  return [...new Set(combined.filter(Boolean))];
}

function membershipRole(role) {
  const normalized = String(role || '').trim().toLowerCase();
  if (normalized === 'manager' || normalized === 'admin') return 'manager';
  return 'employee';
}

async function main() {
  initializeApp();
  const db = getFirestore();
  const auth = getAuth();
  const users = await db.collection('users').get();
  const summary = {
    users: users.size,
    adminToManager: 0,
    memberships: 0,
    superAdmin: null,
    apply,
  };

  let superAdminUid = null;
  try {
    const superAdmin = await auth.getUserByEmail(SUPER_ADMIN_EMAIL);
    superAdminUid = superAdmin.uid;
    summary.superAdmin = {email: SUPER_ADMIN_EMAIL, uid: superAdmin.uid, found: true};
  } catch (error) {
    summary.superAdmin = {email: SUPER_ADMIN_EMAIL, found: false, error: error.message};
  }

  for (const userDoc of users.docs) {
    const data = userDoc.data() || {};
    const updates = {};
    if (String(data.role || '').toLowerCase() === 'admin') {
      updates.role = 'manager';
      summary.adminToManager += 1;
    }
    if (userDoc.id === superAdminUid) {
      updates.platformRole = 'super_admin';
    }

    const restaurantIds = restaurantIdsFromUser(data);
    const role = membershipRole(updates.role || data.role);
    summary.memberships += restaurantIds.length;

    if (!apply) continue;

    if (Object.keys(updates).length) {
      updates.updatedAt = FieldValue.serverTimestamp();
      await userDoc.ref.set(updates, {merge: true});
    }
    for (const restaurantId of restaurantIds) {
      await userDoc.ref.collection('memberships').doc(restaurantId).set({
        restaurantId,
        role,
        status: 'active',
        migratedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, {merge: true});
    }
  }

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
