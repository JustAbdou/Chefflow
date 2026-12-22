/**
 * Preserve the currently deployed admin-panel checklist reset jobs.
 * Chefflow and the admin panel share one Cloud Functions codebase, so these
 * exports must remain present if Chefflow functions are deployed later.
 */
const {onSchedule} = require('firebase-functions/v2/scheduler');
const {onRequest} = require('firebase-functions/v2/https');
const {getFirestore, FieldValue} = require('firebase-admin/firestore');

async function resetCompleted(restaurantId, collectionName) {
  const db = getFirestore();
  const snap = await db.collection('restaurants').doc(restaurantId).collection(collectionName)
    .where('done', '==', true)
    .get();
  if (snap.empty) return 0;
  const batch = db.batch();
  snap.docs.forEach((docSnap) => batch.update(docSnap.ref, {done: false}));
  await batch.commit();
  return snap.size;
}

async function resetAllRestaurants() {
  const db = getFirestore();
  const restaurants = await db.collection('restaurants').get();
  let closing = 0;
  let opening = 0;
  for (const restaurantDoc of restaurants.docs) {
    closing += await resetCompleted(restaurantDoc.id, 'closinglist');
    opening += await resetCompleted(restaurantDoc.id, 'openinglist');
  }
  return {restaurants: restaurants.size, closing, opening};
}

const resetChecklistsDaily = onSchedule({
  schedule: '0 2 * * *',
  timeZone: 'Europe/Paris',
}, async () => {
  const result = await resetAllRestaurants();
  await getFirestore().collection('system_logs').add({
    action: 'daily_checklists_reset',
    timestamp: FieldValue.serverTimestamp(),
    ...result,
    success: true,
  });
});

const resetOpeningChecklistDaily = onSchedule({
  schedule: '0 2 * * *',
  timeZone: 'Europe/Paris',
}, async () => {
  const db = getFirestore();
  const restaurants = await db.collection('restaurants').get();
  let total = 0;
  for (const restaurantDoc of restaurants.docs) {
    total += await resetCompleted(restaurantDoc.id, 'openinglist');
  }
  await db.collection('system_logs').add({
    action: 'daily_opening_reset',
    timestamp: FieldValue.serverTimestamp(),
    totalRestaurants: restaurants.size,
    totalItemsReset: total,
    success: true,
  });
});

const resetChecklistsManual = onRequest(async (req, res) => {
  try {
    const result = await resetAllRestaurants();
    res.json({success: true, ...result});
  } catch (error) {
    res.status(500).json({success: false, error: error.message});
  }
});

const resetOpeningChecklistManual = onRequest(async (req, res) => {
  try {
    const db = getFirestore();
    const restaurants = await db.collection('restaurants').get();
    let total = 0;
    for (const restaurantDoc of restaurants.docs) {
      total += await resetCompleted(restaurantDoc.id, 'openinglist');
    }
    res.json({success: true, totalItemsReset: total});
  } catch (error) {
    res.status(500).json({success: false, error: error.message});
  }
});

module.exports = {
  resetChecklistsDaily,
  resetOpeningChecklistDaily,
  resetChecklistsManual,
  resetOpeningChecklistManual,
};
