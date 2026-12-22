const crypto = require('crypto');
const {getFirestore, FieldValue} = require('firebase-admin/firestore');
const {getAuth} = require('firebase-admin/auth');
const {
  requireAuth,
  requireSuperAdmin,
  loadUser,
  restaurantIdsFromUser,
} = require('./authz');
const {consumeRateLimit} = require('./rateLimit');
const {enqueueEmail, processOutbox} = require('./emailOutbox');
const {writeAuditLog} = require('./audit');
const {OPENING_TASKS, CLOSING_TASKS, CLEANING_TASKS} = require('./defaultTemplates');

const SUPER_ADMIN_EMAIL = 'massibouldjenet@gmail.com';
const ADMIN_PANEL_ORIGIN = 'https://admin.chefflowapp.net';
const REVIEW_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function httpError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function cleanText(value, {max = 200, required = false, label = 'Value'} = {}) {
  const text = String(value || '').trim();
  if (required && !text) {
    throw httpError('invalid-argument', `${label} is required.`);
  }
  if (text.length > max) {
    throw httpError('invalid-argument', `${label} is too long.`);
  }
  return text;
}

function normalizeKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugify(name) {
  const slug = String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'restaurant';
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function createToken() {
  return crypto.randomBytes(32).toString('hex');
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function findDuplicateFlags(db, application) {
  const flags = [];
  const emailSnap = await db.collection('restaurantApplications')
    .where('applicantEmail', '==', application.applicantEmail)
    .get();
  emailSnap.forEach((docSnap) => {
    if (docSnap.id === application.id) return;
    flags.push({
      applicationId: docSnap.id,
      reason: 'same-email',
      status: docSnap.data().status || '',
    });
  });

  if (application.duplicateKey) {
    const venueSnap = await db.collection('restaurantApplications')
      .where('duplicateKey', '==', application.duplicateKey)
      .get();
    venueSnap.forEach((docSnap) => {
      if (docSnap.id === application.id) return;
      flags.push({
        applicationId: docSnap.id,
        reason: 'same-restaurant-and-postcode',
        status: docSnap.data().status || '',
      });
    });
  }
  return flags;
}

async function allocateRestaurantId(db, restaurantName) {
  const base = slugify(restaurantName);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const suffix = crypto.randomBytes(2).toString('hex');
    const restaurantId = `${base}-${suffix}`;
    const snap = await db.collection('restaurants').doc(restaurantId).get();
    if (!snap.exists) return restaurantId;
  }
  throw httpError('aborted', 'Could not allocate a unique restaurant ID.');
}

async function seedRestaurantDefaults(db, restaurantId, actorUid) {
  const batch = db.batch();
  OPENING_TASKS.forEach((name) => {
    const ref = db.collection('restaurants').doc(restaurantId).collection('openinglist').doc();
    batch.set(ref, {
      name,
      done: false,
      createdAt: FieldValue.serverTimestamp(),
      createdBy: actorUid,
      restaurantId,
      completedAt: null,
    });
  });
  CLOSING_TASKS.forEach((name) => {
    const ref = db.collection('restaurants').doc(restaurantId).collection('closinglist').doc();
    batch.set(ref, {
      name,
      done: false,
      createdAt: FieldValue.serverTimestamp(),
      createdBy: actorUid,
      restaurantId,
      completedAt: null,
    });
  });
  CLEANING_TASKS.forEach((task, index) => {
    const ref = db.collection('restaurants').doc(restaurantId).collection('cleaningTasks').doc();
    batch.set(ref, {
      taskName: task.taskName,
      frequency: task.frequency,
      daysOfWeek: task.daysOfWeek,
      sortOrder: index + 1,
      active: true,
      createdAt: FieldValue.serverTimestamp(),
      createdBy: actorUid,
    });
  });
  await batch.commit();
}

function applicationEmailHtml(application, reviewUrl) {
  const rows = [
    ['Restaurant', application.restaurantName],
    ['Address', application.addressLine],
    ['Town / city', application.town],
    ['Postcode', application.postcode],
    ['Group / company', application.groupName || '—'],
    ['Applicant', application.applicantName],
    ['Email', application.applicantEmail],
    ['Telephone', application.phone],
    ['Position', application.position],
    ['Additional information', application.additionalInfo || '—'],
  ];
  const details = rows.map(([label, value]) => (
    `<tr><td style="padding:6px 12px;color:#4b5563;">${escapeHtml(label)}</td><td style="padding:6px 12px;">${escapeHtml(value)}</td></tr>`
  )).join('');
  const duplicateNote = (application.duplicateFlags || []).length
    ? `<p style="color:#b45309;">Possible duplicate application. Review the matching records before approving.</p>`
    : '';
  return `
    <div style="font-family:Arial,sans-serif;color:#111827;">
      <h2>New restaurant application</h2>
      ${duplicateNote}
      <table>${details}</table>
      <p>
        <a href="${escapeHtml(reviewUrl)}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;margin-right:8px;">Review application</a>
      </p>
      <p>Opening this link does not approve or decline the application. You must sign in as Super Admin and confirm the decision.</p>
    </div>
  `;
}

async function submitRestaurantApplication(request) {
  const auth = await requireAuth(request);
  await consumeRateLimit(`application:${auth.uid}`, {limit: 5, windowMs: 60 * 60 * 1000});

  const payload = request.data || {};
  const user = await loadUser(auth.uid);
  const applicantEmail = String(auth.token.email || (user.data && user.data.email) || '').trim().toLowerCase();
  if (!applicantEmail) {
    throw httpError('failed-precondition', 'An email address is required.');
  }

  const application = {
    applicantUid: auth.uid,
    applicantEmail,
    applicantName: cleanText(payload.applicantName || (user.data && user.data.fullName), {required: true, label: 'Full name', max: 120}),
    restaurantName: cleanText(payload.restaurantName, {required: true, label: 'Restaurant name', max: 120}),
    addressLine: cleanText(payload.addressLine, {required: true, label: 'Restaurant address', max: 240}),
    town: cleanText(payload.town, {required: true, label: 'Town or city', max: 80}),
    postcode: cleanText(payload.postcode, {required: true, label: 'Postcode', max: 16}).toUpperCase(),
    phone: cleanText(payload.phone, {required: true, label: 'Telephone number', max: 40}),
    position: cleanText(payload.position, {required: true, label: 'Position', max: 80}),
    groupName: cleanText(payload.groupName, {label: 'Group or company name', max: 120}),
    additionalInfo: cleanText(payload.additionalInfo, {label: 'Additional information', max: 2000}),
  };
  application.duplicateKey = `${normalizeKey(application.restaurantName)}|${normalizeKey(application.postcode)}`;

  const db = getFirestore();
  const ref = db.collection('restaurantApplications').doc();
  const reviewToken = createToken();
  const record = {
    ...application,
    id: ref.id,
    status: 'pending',
    duplicateFlags: [],
    reviewTokenHash: hashToken(reviewToken),
    reviewTokenExpiresAt: Date.now() + REVIEW_TOKEN_TTL_MS,
    reviewTokenUsedAt: null,
    createdRestaurantId: null,
    decidedAt: null,
    decidedBy: null,
    decision: null,
    rejectionReason: null,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  await ref.set(record);
  const duplicateFlags = await findDuplicateFlags(db, {...application, id: ref.id});
  if (duplicateFlags.length) {
    await ref.update({duplicateFlags, updatedAt: FieldValue.serverTimestamp()});
    record.duplicateFlags = duplicateFlags;
  }

  const reviewUrl = `${ADMIN_PANEL_ORIGIN}/applications/${ref.id}?token=${reviewToken}`;
  await enqueueEmail({
    to: SUPER_ADMIN_EMAIL,
    subject: `Restaurant application: ${application.restaurantName}`,
    text: `A new restaurant application was submitted for ${application.restaurantName}. Review it at ${reviewUrl}`,
    html: applicationEmailHtml(record, reviewUrl),
    type: 'application-submitted',
    relatedId: ref.id,
  });

  await writeAuditLog({
    actorUid: auth.uid,
    actorEmail: applicantEmail,
    action: 'application.submitted',
    targetType: 'restaurantApplication',
    targetId: ref.id,
    details: {restaurantName: application.restaurantName, duplicateCount: duplicateFlags.length},
  });

  return {applicationId: ref.id, status: 'pending', duplicateFlags};
}

async function listMyApplications(request) {
  const auth = await requireAuth(request);
  const snap = await getFirestore().collection('restaurantApplications')
    .where('applicantUid', '==', auth.uid)
    .get();
  const applications = snap.docs.map((docSnap) => {
    const data = docSnap.data();
    return {
      id: docSnap.id,
      restaurantName: data.restaurantName,
      town: data.town,
      postcode: data.postcode,
      status: data.status,
      rejectionReason: data.rejectionReason || '',
      createdRestaurantId: data.createdRestaurantId || null,
      createdAt: data.createdAt || null,
      duplicateFlags: data.duplicateFlags || [],
    };
  });
  applications.sort((a, b) => {
    const aTime = a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : 0;
    const bTime = b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0;
    return bTime - aTime;
  });
  return {applications};
}

async function loadApplicationForReview(applicationId, token, {requireToken = true} = {}) {
  const ref = getFirestore().collection('restaurantApplications').doc(applicationId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw httpError('not-found', 'Application not found.');
  }
  const data = snap.data();
  if (requireToken) {
    if (!token || hashToken(token) !== data.reviewTokenHash) {
      throw httpError('permission-denied', 'This review link is invalid.');
    }
    if (Date.now() > Number(data.reviewTokenExpiresAt || 0)) {
      throw httpError('failed-precondition', 'This review link has expired.');
    }
  }
  return {ref, data};
}

function publicApplication(id, data) {
  return {
    id,
    restaurantName: data.restaurantName,
    addressLine: data.addressLine,
    town: data.town,
    postcode: data.postcode,
    groupName: data.groupName || '',
    applicantName: data.applicantName,
    applicantEmail: data.applicantEmail,
    phone: data.phone,
    position: data.position,
    additionalInfo: data.additionalInfo || '',
    status: data.status,
    duplicateFlags: data.duplicateFlags || [],
    rejectionReason: data.rejectionReason || '',
    createdRestaurantId: data.createdRestaurantId || null,
    decidedAt: data.decidedAt || null,
    decidedBy: data.decidedBy || null,
  };
}

async function getApplicationReview(request) {
  await requireSuperAdmin(request);
  const applicationId = cleanText(request.data && request.data.applicationId, {required: true, label: 'Application ID'});
  const token = cleanText(request.data && request.data.token, {label: 'Review token', max: 128});
  const {data} = await loadApplicationForReview(applicationId, token, {requireToken: Boolean(token)});
  return {application: publicApplication(applicationId, data)};
}

async function listApplicationsForAdmin(request) {
  await requireSuperAdmin(request);
  const snap = await getFirestore().collection('restaurantApplications').get();
  const applications = snap.docs.map((docSnap) => publicApplication(docSnap.id, docSnap.data()));
  applications.sort((a, b) => String(b.id).localeCompare(String(a.id)));
  return {applications};
}

async function assignManagerMembership(db, {uid, restaurantId, actorUid}) {
  const userRef = db.collection('users').doc(uid);
  const membershipRef = userRef.collection('memberships').doc(restaurantId);
  await db.runTransaction(async (tx) => {
    const userSnap = await tx.get(userRef);
    const userData = userSnap.exists ? userSnap.data() : {};
    const existingIds = restaurantIdsFromUser(userData);
    const restaurantIds = [...new Set([...existingIds, restaurantId])];
    tx.set(membershipRef, {
      restaurantId,
      role: 'manager',
      status: 'active',
      invitedBy: actorUid || null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, {merge: true});
    tx.set(userRef, {
      restaurantId: userData.restaurantId || restaurantId,
      restaurantIds,
      role: userData.role === 'employee' || !userData.role ? 'manager' : userData.role,
      updatedAt: FieldValue.serverTimestamp(),
    }, {merge: true});
  });
}

async function provisionApprovedRestaurant(applicationId, actor) {
  const db = getFirestore();
  const appRef = db.collection('restaurantApplications').doc(applicationId);

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(appRef);
    if (!snap.exists) throw httpError('not-found', 'Application not found.');
    const data = snap.data();
    if (data.createdRestaurantId) {
      return {restaurantId: data.createdRestaurantId, alreadyProvisioned: true, data};
    }
    if (data.status === 'declined') {
      throw httpError('failed-precondition', 'A declined application cannot create a restaurant.');
    }
    const restaurantId = data.pendingRestaurantId || null;
    tx.update(appRef, {
      status: 'approving',
      updatedAt: FieldValue.serverTimestamp(),
    });
    return {restaurantId, alreadyProvisioned: false, data};
  });

  if (result.alreadyProvisioned) {
    return {restaurantId: result.restaurantId, alreadyProvisioned: true};
  }

  const restaurantId = result.restaurantId || await allocateRestaurantId(db, result.data.restaurantName);
  await appRef.update({pendingRestaurantId: restaurantId, updatedAt: FieldValue.serverTimestamp()});

  const restaurantRef = db.collection('restaurants').doc(restaurantId);
  const restaurantSnap = await restaurantRef.get();
  if (!restaurantSnap.exists) {
    await restaurantRef.set({
      name: result.data.restaurantName,
      addressLine: result.data.addressLine,
      town: result.data.town,
      postcode: result.data.postcode,
      groupName: result.data.groupName || '',
      status: 'active',
      createdFromApplicationId: applicationId,
      onboarding: {
        restaurantDetailsConfirmed: false,
        checklistsReviewed: false,
        equipmentAdded: false,
        staffInvited: false,
      },
      createdAt: FieldValue.serverTimestamp(),
      createdBy: actor.uid,
    });
    await seedRestaurantDefaults(db, restaurantId, actor.uid);
  }

  await assignManagerMembership(db, {
    uid: result.data.applicantUid,
    restaurantId,
    actorUid: actor.uid,
  });

  await appRef.update({
    status: 'approved',
    decision: 'approved',
    createdRestaurantId: restaurantId,
    decidedAt: FieldValue.serverTimestamp(),
    decidedBy: actor.uid,
    reviewTokenUsedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  return {restaurantId, alreadyProvisioned: false};
}

async function decideRestaurantApplication(request, smtp) {
  const {auth, user} = await requireSuperAdmin(request);
  const applicationId = cleanText(request.data && request.data.applicationId, {required: true, label: 'Application ID'});
  const token = cleanText(request.data && request.data.token, {label: 'Review token', max: 128});
  const decision = cleanText(request.data && request.data.decision, {required: true, label: 'Decision'}).toLowerCase();
  const rejectionReason = cleanText(request.data && request.data.rejectionReason, {label: 'Rejection reason', max: 1000});
  const confirmed = request.data && request.data.confirmed === true;

  if (!confirmed) {
    throw httpError('failed-precondition', 'Explicit confirmation is required.');
  }
  if (decision !== 'approved' && decision !== 'declined') {
    throw httpError('invalid-argument', 'Decision must be approved or declined.');
  }

  const {ref, data} = await loadApplicationForReview(applicationId, token, {requireToken: Boolean(token)});
  if (data.status === 'approved' && data.createdRestaurantId) {
    return {status: 'approved', restaurantId: data.createdRestaurantId, alreadyDecided: true};
  }
  if (data.status === 'declined') {
    return {status: 'declined', alreadyDecided: true};
  }
  if (token && data.reviewTokenUsedAt && data.status !== 'pending' && data.status !== 'approving') {
    throw httpError('failed-precondition', 'This review link has already been used.');
  }

  if (decision === 'declined') {
    await ref.update({
      status: 'declined',
      decision: 'declined',
      rejectionReason: rejectionReason || '',
      decidedAt: FieldValue.serverTimestamp(),
      decidedBy: auth.uid,
      reviewTokenUsedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    await enqueueEmail({
      to: data.applicantEmail,
      subject: `Your Chefflow application for ${data.restaurantName} was declined`,
      text: rejectionReason
        ? `Your application for ${data.restaurantName} was declined. Reason: ${rejectionReason}`
        : `Your application for ${data.restaurantName} was declined.`,
      html: `<p>Your application for <strong>${escapeHtml(data.restaurantName)}</strong> was declined.</p>${
        rejectionReason ? `<p>Reason: ${escapeHtml(rejectionReason)}</p>` : ''
      }<p>You can submit another application from your Chefflow account whenever you wish.</p>`,
      type: 'application-declined',
      relatedId: applicationId,
    });
    await writeAuditLog({
      actorUid: auth.uid,
      actorEmail: user.data.email || auth.token.email,
      action: 'application.declined',
      targetType: 'restaurantApplication',
      targetId: applicationId,
      details: {rejectionReason: rejectionReason || ''},
    });
    await processOutbox(smtp);
    return {status: 'declined'};
  }

  const provisioned = await provisionApprovedRestaurant(applicationId, {uid: auth.uid});
  await enqueueEmail({
    to: data.applicantEmail,
    subject: `Your restaurant ${data.restaurantName} has been approved`,
    text: `Your Chefflow application for ${data.restaurantName} has been approved. Sign in to complete the initial restaurant setup.`,
    html: `<p>Your Chefflow application for <strong>${escapeHtml(data.restaurantName)}</strong> has been approved.</p><p>Sign in to the Chefflow app to complete the initial restaurant setup. Default opening, closing and cleaning checklists have been added and can be customised.</p>`,
    type: 'application-approved',
    relatedId: applicationId,
  });
  await writeAuditLog({
    actorUid: auth.uid,
    actorEmail: user.data.email || auth.token.email,
    action: 'application.approved',
    targetType: 'restaurantApplication',
    targetId: applicationId,
    restaurantId: provisioned.restaurantId,
    details: {alreadyProvisioned: provisioned.alreadyProvisioned},
  });
  await processOutbox(smtp);
  return {status: 'approved', restaurantId: provisioned.restaurantId};
}

async function completeOnboardingStep(request) {
  const auth = await requireAuth(request);
  const restaurantId = cleanText(request.data && request.data.restaurantId, {required: true, label: 'Restaurant ID'});
  const step = cleanText(request.data && request.data.step, {required: true, label: 'Onboarding step'});
  const allowed = ['restaurantDetailsConfirmed', 'checklistsReviewed', 'equipmentAdded', 'staffInvited'];
  if (!allowed.includes(step)) {
    throw httpError('invalid-argument', 'Unknown onboarding step.');
  }
  const {requireManagerOf} = require('./authz');
  await requireManagerOf(request, restaurantId);
  await getFirestore().collection('restaurants').doc(restaurantId).set({
    onboarding: {[step]: true},
    updatedAt: FieldValue.serverTimestamp(),
  }, {merge: true});
  return {ok: true, restaurantId, step, uid: auth.uid};
}

async function ensureAccountProfile(request) {
  const auth = await requireAuth(request);
  const fullName = cleanText(request.data && request.data.fullName, {required: true, label: 'Full name', max: 120});
  const email = String(auth.token.email || '').trim().toLowerCase();
  const ref = getFirestore().collection('users').doc(auth.uid);
  const snap = await ref.get();
  if (!snap.exists) {
    await ref.set({
      fullName,
      email,
      role: 'employee',
      restaurantId: null,
      restaurantIds: [],
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  } else if (!snap.data().fullName) {
    await ref.set({fullName, email, updatedAt: FieldValue.serverTimestamp()}, {merge: true});
  }
  return {ok: true};
}

module.exports = {
  SUPER_ADMIN_EMAIL,
  submitRestaurantApplication,
  listMyApplications,
  getApplicationReview,
  listApplicationsForAdmin,
  decideRestaurantApplication,
  completeOnboardingStep,
  ensureAccountProfile,
};
