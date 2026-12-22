const crypto = require('crypto');
const {getFirestore, FieldValue} = require('firebase-admin/firestore');
const {getAuth} = require('firebase-admin/auth');
const {
  requireAuth,
  requireManagerOf,
  loadUser,
  restaurantIdsFromUser,
  countActiveManagers,
  normalizeRole,
  isSuperAdminData,
} = require('./authz');
const {consumeRateLimit} = require('./rateLimit');
const {enqueueEmail, processOutbox} = require('./emailOutbox');
const {writeAuditLog} = require('./audit');

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const APP_ORIGIN = 'https://admin.chefflowapp.net';

function httpError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function cleanText(value, {max = 200, required = false, label = 'Value'} = {}) {
  const text = String(value || '').trim();
  if (required && !text) throw httpError('invalid-argument', `${label} is required.`);
  if (text.length > max) throw httpError('invalid-argument', `${label} is too long.`);
  return text;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

async function inviteStaff(request, smtp) {
  const restaurantId = cleanText(request.data && request.data.restaurantId, {required: true, label: 'Restaurant ID'});
  const {auth, user} = await requireManagerOf(request, restaurantId);
  await consumeRateLimit(`invite:${auth.uid}`, {limit: 20, windowMs: 60 * 60 * 1000});

  const email = cleanText(request.data && request.data.email, {required: true, label: 'Email', max: 160}).toLowerCase();
  const role = normalizeRole(request.data && request.data.role);
  const fullName = cleanText(request.data && request.data.fullName, {label: 'Full name', max: 120});
  if (role !== 'manager' && role !== 'employee') {
    throw httpError('invalid-argument', 'Invitations can only assign manager or employee.');
  }
  if (!email.includes('@')) {
    throw httpError('invalid-argument', 'Enter a valid email address.');
  }

  const token = crypto.randomBytes(32).toString('hex');
  const ref = getFirestore().collection('invitations').doc();
  await ref.set({
    email,
    fullName,
    role,
    restaurantIds: [restaurantId],
    invitedBy: auth.uid,
    tokenHash: hashToken(token),
    status: 'pending',
    expiresAt: Date.now() + INVITE_TTL_MS,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  const inviteUrl = `${APP_ORIGIN}/invite/${ref.id}?token=${token}`;
  await enqueueEmail({
    to: email,
    subject: 'You have been invited to Chefflow',
    text: `You have been invited to join a Chefflow restaurant as ${role}. Accept the invitation: ${inviteUrl}`,
    html: `<p>You have been invited to join a Chefflow restaurant as <strong>${role}</strong>.</p><p><a href="${inviteUrl}">Accept invitation</a></p><p>This invitation expires in 7 days. If you already have a Chefflow account, sign in with the same email address to accept it.</p>`,
    type: 'staff-invitation',
    relatedId: ref.id,
  });
  await processOutbox(smtp);
  await writeAuditLog({
    actorUid: auth.uid,
    actorEmail: (user.data && user.data.email) || auth.token.email,
    action: 'staff.invited',
    targetType: 'invitation',
    targetId: ref.id,
    restaurantId,
    details: {email, role},
  });
  return {invitationId: ref.id, expiresInDays: 7};
}

async function acceptInvitation(request) {
  const auth = await requireAuth(request);
  const invitationId = cleanText(request.data && request.data.invitationId, {required: true, label: 'Invitation ID'});
  const token = cleanText(request.data && request.data.token, {required: true, label: 'Invitation token', max: 128});
  const ref = getFirestore().collection('invitations').doc(invitationId);
  const snap = await ref.get();
  if (!snap.exists) throw httpError('not-found', 'Invitation not found.');
  const invitation = snap.data();
  if (invitation.status !== 'pending') throw httpError('failed-precondition', 'This invitation is no longer valid.');
  if (Date.now() > Number(invitation.expiresAt || 0)) {
    await ref.update({status: 'expired', updatedAt: FieldValue.serverTimestamp()});
    throw httpError('failed-precondition', 'This invitation has expired.');
  }
  if (hashToken(token) !== invitation.tokenHash) {
    throw httpError('permission-denied', 'This invitation link is invalid.');
  }

  const authUser = await getAuth().getUser(auth.uid);
  const signedInEmail = String(authUser.email || '').trim().toLowerCase();
  if (signedInEmail !== String(invitation.email || '').trim().toLowerCase()) {
    throw httpError('permission-denied', 'Sign in with the invited email address to accept this invitation.');
  }

  const db = getFirestore();
  const userRef = db.collection('users').doc(auth.uid);
  await db.runTransaction(async (tx) => {
    const userSnap = await tx.get(userRef);
    const userData = userSnap.exists ? userSnap.data() : {};
    const restaurantIds = [...new Set([...restaurantIdsFromUser(userData), ...invitation.restaurantIds])];
    invitation.restaurantIds.forEach((restaurantId) => {
      tx.set(userRef.collection('memberships').doc(restaurantId), {
        restaurantId,
        role: invitation.role,
        status: 'active',
        invitedBy: invitation.invitedBy || null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, {merge: true});
    });
    tx.set(userRef, {
      email: signedInEmail,
      fullName: userData.fullName || invitation.fullName || '',
      role: userData.role || invitation.role,
      restaurantId: userData.restaurantId || invitation.restaurantIds[0],
      restaurantIds,
      updatedAt: FieldValue.serverTimestamp(),
    }, {merge: true});
    tx.update(ref, {
      status: 'accepted',
      acceptedBy: auth.uid,
      acceptedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  await writeAuditLog({
    actorUid: auth.uid,
    actorEmail: signedInEmail,
    action: 'staff.invitationAccepted',
    targetType: 'invitation',
    targetId: invitationId,
    restaurantId: invitation.restaurantIds[0],
  });
  return {ok: true, restaurantIds: invitation.restaurantIds, role: invitation.role};
}

function staffRole(role) {
  const normalized = normalizeRole(role);
  if (normalized === 'admin' || normalized === 'manager' || normalized === 'super_admin') return 'manager';
  return 'employee';
}

function staffKey(member) {
  if (member.uid) return `uid:${member.uid}`;
  if (member.email) return `email:${String(member.email).trim().toLowerCase()}`;
  return `id:${member.id}`;
}

function addStaffMember(staff, member) {
  const key = staffKey(member);
  const existing = staff.get(key);
  if (!existing) {
    staff.set(key, member);
    return;
  }
  staff.set(key, {
    ...existing,
    ...member,
    uid: existing.uid || member.uid,
    restaurantUserId: existing.restaurantUserId || member.restaurantUserId,
    fullName: existing.fullName || member.fullName,
    email: existing.email || member.email,
    role: member.source === 'membership' ? member.role : (existing.role || member.role),
  });
}

async function listRestaurantStaff(request) {
  const restaurantId = cleanText(request.data && request.data.restaurantId, {required: true, label: 'Restaurant ID'});
  await requireManagerOf(request, restaurantId);
  const db = getFirestore();
  const staff = new Map();

  const memberships = await db.collectionGroup('memberships')
    .where('restaurantId', '==', restaurantId)
    .where('status', '==', 'active')
    .get();
  for (const membershipDoc of memberships.docs) {
    const uid = membershipDoc.ref.parent.parent.id;
    const user = await loadUser(uid);
    addStaffMember(staff, {
      uid,
      restaurantUserId: null,
      fullName: (user.data && user.data.fullName) || '',
      email: (user.data && user.data.email) || '',
      role: staffRole(membershipDoc.data().role),
      source: 'membership',
    });
  }

  const restaurantUsers = await db.collection('restaurants').doc(restaurantId).collection('users').get();
  restaurantUsers.forEach((userDoc) => {
    const data = userDoc.data() || {};
    addStaffMember(staff, {
      uid: data.authUid || null,
      restaurantUserId: userDoc.id,
      fullName: data.fullName || data.name || '',
      email: data.email || '',
      role: staffRole(data.role),
      source: 'restaurant',
    });
  });

  const users = await db.collection('users').get();
  users.forEach((userDoc) => {
    const data = userDoc.data() || {};
    if (!restaurantIdsFromUser(data).includes(restaurantId)) return;
    addStaffMember(staff, {
      uid: userDoc.id,
      restaurantUserId: null,
      fullName: data.fullName || data.name || '',
      email: data.email || '',
      role: staffRole(data.role),
      source: 'legacy',
    });
  });

  return {
    staff: [...staff.values()].sort((left, right) => {
      const leftName = String(left.fullName || left.email || '').toLowerCase();
      const rightName = String(right.fullName || right.email || '').toLowerCase();
      return leftName.localeCompare(rightName);
    }),
  };
}

async function updateStaffMembership(request) {
  const restaurantId = cleanText(request.data && request.data.restaurantId, {required: true, label: 'Restaurant ID'});
  const targetUid = cleanText(request.data && request.data.uid, {required: true, label: 'User ID'});
  const role = normalizeRole(request.data && request.data.role);
  const {auth} = await requireManagerOf(request, restaurantId);
  if (role !== 'manager' && role !== 'employee') {
    throw httpError('invalid-argument', 'Role must be manager or employee.');
  }
  if (targetUid === auth.uid && role !== 'manager') {
    const managers = await countActiveManagers(restaurantId);
    if (managers <= 1) {
      throw httpError('failed-precondition', 'A restaurant must keep at least one active manager.');
    }
  }

  const db = getFirestore();
  const membershipRef = db.collection('users').doc(targetUid).collection('memberships').doc(restaurantId);
  await membershipRef.set({
    restaurantId,
    role,
    status: 'active',
    updatedAt: FieldValue.serverTimestamp(),
  }, {merge: true});

  const user = await loadUser(targetUid);
  if (user.exists) {
    const memberships = await db.collection('users').doc(targetUid).collection('memberships').get();
    const hasManagerMembership = memberships.docs.some((docSnap) => (
      docSnap.data().status === 'active' && normalizeRole(docSnap.data().role) === 'manager'
    ));
    if (hasManagerMembership && normalizeRole(user.data.role) === 'employee') {
      await db.collection('users').doc(targetUid).set({role: 'manager', updatedAt: FieldValue.serverTimestamp()}, {merge: true});
    }
  }

  await writeAuditLog({
    actorUid: auth.uid,
    action: 'staff.roleUpdated',
    targetType: 'user',
    targetId: targetUid,
    restaurantId,
    details: {role},
  });
  return {ok: true};
}

async function removeStaffMembership(request) {
  return deleteStaffUser(request);
}

async function resolveDeleteTarget(request, restaurantId) {
  const db = getFirestore();
  let targetUid = cleanText(request.data && request.data.uid, {label: 'User ID'});
  const restaurantUserId = cleanText(request.data && request.data.restaurantUserId, {label: 'Restaurant user ID'});
  let email = cleanText(request.data && request.data.email, {label: 'Email', max: 160}).toLowerCase();

  if (restaurantUserId) {
    const restaurantUserSnap = await db.collection('restaurants').doc(restaurantId).collection('users').doc(restaurantUserId).get();
    if (restaurantUserSnap.exists) {
      const data = restaurantUserSnap.data() || {};
      targetUid = targetUid || data.authUid || '';
      email = email || String(data.email || '').trim().toLowerCase();
    }
  }

  if (!targetUid && email) {
    const claimSnap = await db.collection('userEmails').doc(email).get();
    if (claimSnap.exists && claimSnap.data().uid) {
      targetUid = claimSnap.data().uid;
    }
  }

  if (!targetUid && email) {
    const usersSnap = await db.collection('users').where('email', '==', email).limit(1).get();
    if (!usersSnap.empty) targetUid = usersSnap.docs[0].id;
  }

  const user = targetUid ? await loadUser(targetUid) : {exists: false, data: null, id: targetUid};
  if (user.exists) {
    email = email || String(user.data.email || '').trim().toLowerCase();
  }

  return {targetUid, restaurantUserId, email, user};
}

async function deleteQueryDocs(querySnap) {
  const db = getFirestore();
  const batch = db.batch();
  querySnap.docs.forEach((docSnap) => batch.delete(docSnap.ref));
  if (!querySnap.empty) await batch.commit();
}

async function deleteRestaurantUserRecords(restaurantIds, targetUid, email, restaurantId, restaurantUserId) {
  const db = getFirestore();
  const ids = [...new Set([restaurantId, ...restaurantIds].filter(Boolean))];
  for (const id of ids) {
    const usersRef = db.collection('restaurants').doc(id).collection('users');
    if (restaurantUserId && id === restaurantId) {
      await usersRef.doc(restaurantUserId).delete().catch(() => {});
    }
    if (targetUid) {
      await usersRef.doc(targetUid).delete().catch(() => {});
      await deleteQueryDocs(await usersRef.where('authUid', '==', targetUid).get());
    }
    if (email) {
      await deleteQueryDocs(await usersRef.where('email', '==', email).get());
    }
  }
}

async function deleteStaffUser(request) {
  const restaurantId = cleanText(request.data && request.data.restaurantId, {required: true, label: 'Restaurant ID'});
  const {auth} = await requireManagerOf(request, restaurantId);
  const {targetUid, restaurantUserId, email, user} = await resolveDeleteTarget(request, restaurantId);

  if (!targetUid && !restaurantUserId && !email) {
    throw httpError('invalid-argument', 'User ID is required.');
  }
  if (targetUid && targetUid === auth.uid) {
    throw httpError('failed-precondition', 'You cannot delete your own account.');
  }
  if (user.exists && (isSuperAdminData(user.data) || String(user.data.email || '').trim().toLowerCase() === 'massibouldjenet@gmail.com')) {
    throw httpError('permission-denied', 'The Super Admin account cannot be deleted.');
  }

  const assignedRestaurantIds = user.exists ? restaurantIdsFromUser(user.data) : [restaurantId];
  if (!assignedRestaurantIds.includes(restaurantId) && restaurantUserId) {
    assignedRestaurantIds.push(restaurantId);
  }

  const currentRole = targetUid
    ? await require('./authz').roleForRestaurant(targetUid, restaurantId)
    : '';
  if (currentRole === 'manager' || currentRole === 'admin') {
    const managers = await countActiveManagers(restaurantId);
    if (managers <= 1) {
      throw httpError('failed-precondition', 'A restaurant must keep at least one active manager.');
    }
  }

  if (targetUid) {
    try {
      await getAuth().deleteUser(targetUid);
    } catch (error) {
      if (error.code !== 'auth/user-not-found') {
        throw httpError('internal', 'Could not delete the login account.');
      }
    }
  }

  const db = getFirestore();
  if (targetUid) {
    const memberships = await db.collection('users').doc(targetUid).collection('memberships').get();
    await deleteQueryDocs(memberships);
  }
  await deleteRestaurantUserRecords(assignedRestaurantIds, targetUid, email, restaurantId, restaurantUserId);
  if (email) {
    await db.collection('userEmails').doc(email).delete().catch(() => {});
    await deleteQueryDocs(await db.collection('invitations').where('email', '==', email).get());
  }
  if (targetUid) {
    await db.collection('users').doc(targetUid).delete().catch(() => {});
  }

  await writeAuditLog({
    actorUid: auth.uid,
    action: 'staff.deleted',
    targetType: 'user',
    targetId: targetUid || restaurantUserId || email,
    restaurantId,
    details: {email: email || null},
  });
  return {ok: true};
}

module.exports = {
  inviteStaff,
  acceptInvitation,
  listRestaurantStaff,
  updateStaffMembership,
  removeStaffMembership,
  deleteStaffUser,
};
