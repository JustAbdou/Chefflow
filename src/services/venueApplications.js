import { addDoc, collection, doc, getDocs, query, updateDoc, where, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../../firebase';
import { listMyApplications, submitRestaurantApplication } from './cloudFunctions';
import { isFunctionUnavailable } from './restaurantTeam';

function cleanText(value) {
  return String(value || '').trim();
}

function normalizeKey(value) {
  return cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function createdAtMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function publicApplication(id, data) {
  return {
    id,
    restaurantName: data.restaurantName || '',
    town: data.town || '',
    postcode: data.postcode || '',
    status: data.status || 'pending',
    rejectionReason: data.rejectionReason || '',
    createdRestaurantId: data.createdRestaurantId || null,
    createdAt: data.createdAt || null,
    duplicateFlags: data.duplicateFlags || [],
  };
}

async function findDuplicateFlags(application, applicationId) {
  const flags = [];
  try {
    const emailSnap = await getDocs(query(
      collection(db, 'restaurantApplications'),
      where('applicantEmail', '==', application.applicantEmail),
    ));
    emailSnap.forEach((docSnap) => {
      if (docSnap.id === applicationId) return;
      flags.push({
        applicationId: docSnap.id,
        reason: 'same-email',
        status: docSnap.data().status || '',
      });
    });

    if (application.duplicateKey) {
      const venueSnap = await getDocs(query(
        collection(db, 'restaurantApplications'),
        where('duplicateKey', '==', application.duplicateKey),
      ));
      venueSnap.forEach((docSnap) => {
        if (docSnap.id === applicationId) return;
        flags.push({
          applicationId: docSnap.id,
          reason: 'same-restaurant-and-postcode',
          status: docSnap.data().status || '',
        });
      });
    }
  } catch (error) {
    console.warn('Could not check for duplicate venue requests:', error.message || error);
  }
  return flags;
}

async function submitVenueApplicationLocally(form) {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in required.');
  }

  const applicantEmail = cleanText(user.email).toLowerCase();
  if (!applicantEmail) {
    throw new Error('An email address is required.');
  }

  const application = {
    applicantUid: user.uid,
    applicantEmail,
    applicantName: cleanText(form.applicantName),
    restaurantName: cleanText(form.restaurantName),
    addressLine: cleanText(form.addressLine),
    town: cleanText(form.town),
    postcode: cleanText(form.postcode).toUpperCase(),
    phone: cleanText(form.phone),
    position: cleanText(form.position),
    groupName: cleanText(form.groupName),
    additionalInfo: cleanText(form.additionalInfo),
  };

  if (!application.restaurantName || !application.addressLine || !application.town || !application.postcode
    || !application.applicantName || !application.phone || !application.position) {
    throw new Error('Fill in all required venue details.');
  }

  application.duplicateKey = `${normalizeKey(application.restaurantName)}|${normalizeKey(application.postcode)}`;

  const ref = await addDoc(collection(db, 'restaurantApplications'), {
    ...application,
    status: 'pending',
    duplicateFlags: [],
    reviewTokenHash: null,
    reviewTokenExpiresAt: null,
    reviewTokenUsedAt: null,
    createdRestaurantId: null,
    decidedAt: null,
    decidedBy: null,
    decision: null,
    rejectionReason: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const duplicateFlags = await findDuplicateFlags(application, ref.id);
  await updateDoc(doc(db, 'restaurantApplications', ref.id), {
    id: ref.id,
    duplicateFlags,
    updatedAt: serverTimestamp(),
  });
  return { applicationId: ref.id, status: 'pending', duplicateFlags };
}

async function listMyVenueApplicationsLocally() {
  const user = auth.currentUser;
  if (!user) return { applications: [] };

  const snap = await getDocs(query(
    collection(db, 'restaurantApplications'),
    where('applicantUid', '==', user.uid),
  ));
  const applications = snap.docs.map((docSnap) => publicApplication(docSnap.id, docSnap.data()));
  applications.sort((a, b) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt));
  return { applications };
}

export async function submitVenueApplication(form) {
  try {
    return await submitRestaurantApplication(form);
  } catch (error) {
    if (!isFunctionUnavailable(error)) throw error;
    console.warn('Venue request function unavailable, saving the request directly.');
    return submitVenueApplicationLocally(form);
  }
}

export async function listMyVenueApplications() {
  try {
    return await listMyApplications();
  } catch (error) {
    if (!isFunctionUnavailable(error)) throw error;
    return listMyVenueApplicationsLocally();
  }
}
