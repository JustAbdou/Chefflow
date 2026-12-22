import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  where,
} from 'firebase/firestore';
import { deleteUser, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { auth, db, secondaryAuth } from '../../firebase';
import { deleteStaffUser as deleteStaffUserCallable } from './cloudFunctions';
import { restaurantIdsFromUser } from '../utils/permissions';

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isFunctionUnavailable(error) {
  const code = String(error && error.code ? error.code : '');
  const message = String(error && error.message ? error.message : '');
  return ['not-found', 'internal', 'unavailable', 'unimplemented'].some(
    (value) => code.includes(value) || message.includes(value),
  );
}

async function deleteMatchingRestaurantUsers(restaurantId, uid, email, restaurantUserId) {
  const usersRef = collection(db, 'restaurants', restaurantId, 'users');
  if (restaurantUserId) {
    await deleteDoc(doc(usersRef, restaurantUserId)).catch(() => {});
  }
  if (uid) {
    await deleteDoc(doc(usersRef, uid)).catch(() => {});
  }

  const snapshot = await getDocs(usersRef);
  const matches = snapshot.docs.filter((snap) => {
    const data = snap.data() || {};
    return (uid && (snap.id === uid || data.authUid === uid))
      || (email && normalizeEmail(data.email) === email);
  });
  await Promise.all(matches.map((snap) => deleteDoc(snap.ref)));
  return snapshot.docs
    .map((snap) => snap.data() || {})
    .find((data) => (uid && data.authUid === uid) || (email && normalizeEmail(data.email) === email)) || null;
}

async function deleteAuthAccount(email, password) {
  if (!email || !password) return false;
  try {
    const credential = await signInWithEmailAndPassword(secondaryAuth, email, password);
    await deleteUser(credential.user);
    return true;
  } catch (error) {
    try {
      await signOut(secondaryAuth);
    } catch (signOutError) {
      // Ignore secondary session cleanup failures.
    }
    if (error && error.code === 'auth/user-not-found') return true;
    return false;
  }
}

async function deleteStaffUserLocally({ restaurantId, uid, restaurantUserId, email }) {
  const normalizedEmail = normalizeEmail(email);
  let targetUid = uid || '';
  let password = '';
  let restaurantIds = restaurantId ? [restaurantId] : [];

  if (targetUid && auth.currentUser && targetUid === auth.currentUser.uid) {
    throw new Error('You cannot delete your own account.');
  }
  if (normalizedEmail === 'massibouldjenet@gmail.com') {
    throw new Error('The Super Admin account cannot be deleted.');
  }

  if (restaurantId) {
    const restaurantUsers = await getDocs(collection(db, 'restaurants', restaurantId, 'users'));
    const restaurantUser = restaurantUsers.docs
      .map((snap) => ({ id: snap.id, ...(snap.data() || {}) }))
      .find((data) => (
        (restaurantUserId && data.id === restaurantUserId)
        || (targetUid && (data.id === targetUid || data.authUid === targetUid))
        || (normalizedEmail && normalizeEmail(data.email) === normalizedEmail)
      ));
    if (restaurantUser) {
      targetUid = targetUid || restaurantUser.authUid || '';
      password = restaurantUser.password || '';
    }
    await deleteMatchingRestaurantUsers(
      restaurantId,
      targetUid,
      normalizedEmail,
      restaurantUserId,
    );
  }

  if (!targetUid && normalizedEmail) {
    const claimSnap = await getDoc(doc(db, 'userEmails', normalizedEmail));
    if (claimSnap.exists()) targetUid = claimSnap.data().uid || '';
  }

  if (targetUid) {
    const userRef = doc(db, 'users', targetUid);
    const userSnap = await getDoc(userRef);
    if (userSnap.exists()) {
      const userData = userSnap.data() || {};
      restaurantIds = [...new Set([...restaurantIds, ...restaurantIdsFromUser(userData)])];
      const memberships = await getDocs(collection(userRef, 'memberships'));
      await Promise.all(memberships.docs.map((snap) => deleteDoc(snap.ref)));
    }
  }

  for (const id of restaurantIds) {
    if (id === restaurantId) continue;
    await deleteMatchingRestaurantUsers(id, targetUid, normalizedEmail, null);
  }

  if (normalizedEmail) {
    await deleteDoc(doc(db, 'userEmails', normalizedEmail)).catch(() => {});
    try {
      const invitations = await getDocs(query(collection(db, 'invitations'), where('email', '==', normalizedEmail)));
      await Promise.all(invitations.docs.map((snap) => deleteDoc(snap.ref)));
    } catch (error) {
      // Invitations may be unreadable until the delete function is deployed.
    }
  }

  if (targetUid) {
    await deleteDoc(doc(db, 'users', targetUid));
  }

  const authDeleted = await deleteAuthAccount(normalizedEmail, password);
  if (targetUid && !authDeleted) {
    throw new Error('The user records were removed, but the login account could not be deleted.');
  }
  return { ok: true, authDeleted };
}

export async function deleteStaffUserCompletely(payload) {
  try {
    return await deleteStaffUserCallable(payload);
  } catch (error) {
    if (!isFunctionUnavailable(error)) throw error;
    return deleteStaffUserLocally(payload);
  }
}
