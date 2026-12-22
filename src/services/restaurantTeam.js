import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { normalizeRole, restaurantIdsFromUser } from '../utils/permissions';

function displayRole(role) {
  const normalized = normalizeRole(role);
  if (normalized === 'admin' || normalized === 'manager' || normalized === 'super_admin') {
    return 'manager';
  }
  return 'employee';
}

function memberKey(member) {
  if (member.uid) return `uid:${member.uid}`;
  if (member.email) return `email:${String(member.email).trim().toLowerCase()}`;
  return `id:${member.id}`;
}

function addMember(members, member) {
  const key = memberKey(member);
  const existing = members.get(key);
  if (!existing) {
    members.set(key, member);
    return;
  }
  members.set(key, {
    ...existing,
    ...member,
    id: existing.id || member.id,
    uid: existing.uid || member.uid,
    restaurantUserId: existing.restaurantUserId || member.restaurantUserId,
    fullName: existing.fullName || member.fullName,
    email: existing.email || member.email,
    role: existing.restaurantUserId ? existing.role : member.role,
  });
}

export async function loadRestaurantTeam(restaurantId) {
  if (!restaurantId) return [];

  const members = new Map();

  const restaurantUsers = await getDocs(collection(db, 'restaurants', restaurantId, 'users'));
  restaurantUsers.forEach((snap) => {
    const data = snap.data() || {};
    addMember(members, {
      id: data.authUid || snap.id,
      uid: data.authUid || null,
      restaurantUserId: snap.id,
      fullName: data.fullName || data.name || '',
      email: data.email || '',
      role: displayRole(data.role),
    });
  });

  try {
    const [primaryUsers, assignedUsers] = await Promise.all([
      getDocs(query(collection(db, 'users'), where('restaurantId', '==', restaurantId))),
      getDocs(query(collection(db, 'users'), where('restaurantIds', 'array-contains', restaurantId))),
    ]);

    [...primaryUsers.docs, ...assignedUsers.docs].forEach((snap) => {
      const data = snap.data() || {};
      if (!restaurantIdsFromUser(data).includes(restaurantId)) return;
      addMember(members, {
        id: snap.id,
        uid: snap.id,
        restaurantUserId: null,
        fullName: data.fullName || data.name || '',
        email: data.email || '',
        role: displayRole(data.role),
      });
    });
  } catch (error) {
    console.warn('Could not load assigned user accounts for this restaurant:', error.message || error);
  }

  return [...members.values()].sort((left, right) => {
    const leftName = (left.fullName || left.email || '').toLowerCase();
    const rightName = (right.fullName || right.email || '').toLowerCase();
    return leftName.localeCompare(rightName);
  });
}

export function isFunctionUnavailable(error) {
  const code = String(error && error.code ? error.code : '');
  const message = String(error && error.message ? error.message : '');
  return code.includes('not-found') || message.includes('not-found');
}
