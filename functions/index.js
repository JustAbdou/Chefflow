const {onSchedule} = require('firebase-functions/v2/scheduler');
const {onRequest, onCall, HttpsError} = require('firebase-functions/v2/https');
const {defineSecret} = require('firebase-functions/params');
const {initializeApp} = require('firebase-admin/app');
const {getFirestore, FieldValue} = require('firebase-admin/firestore');
const {sendWeeklyReportsToManagers} = require('./weeklyReportService');
const onboardingService = require('./onboardingService');
const staffService = require('./staffService');
const {processOutbox} = require('./emailOutbox');
const legacyAdminResets = require('./legacyAdminResets');

initializeApp();
const db = getFirestore();

const smtpHost = defineSecret('SMTP_HOST');
const smtpUser = defineSecret('SMTP_USER');
const smtpPass = defineSecret('SMTP_PASS');

/**
 * Scheduled function that runs daily at 3 AM London time to delete daily collections
 * Schedule: "0 3 * * *" = At 03:00 (3 AM) every day in Europe/London timezone
 * Items are permanently deleted - no archiving is performed
 */
exports.dailyReset = onSchedule({
  schedule: '0 3 * * *',
  timeZone: 'Europe/London'
}, async (event) => {
  console.log('🕒 Daily reset started at 3 AM London time');
  
  try {
    // Get all restaurants
    const restaurantsSnapshot = await db.collection('restaurants').get();
    
    if (restaurantsSnapshot.empty) {
      console.log('No restaurants found');
      return null;
    }

    const resetPromises = [];
    
    // Process each restaurant
    restaurantsSnapshot.forEach(restaurantDoc => {
      const restaurantId = restaurantDoc.id;
      console.log(`📍 Processing restaurant: ${restaurantId}`);
      
      resetPromises.push(resetRestaurantData(restaurantId));
    });

    // Wait for all restaurants to be processed
    await Promise.all(resetPromises);
    
    console.log('✅ Daily reset completed successfully');
    return null;
    
  } catch (error) {
    console.error('❌ Daily reset failed:', error);
    throw error;
  }
});

/**
 * Reset data for a specific restaurant
 */
async function resetRestaurantData(restaurantId) {
  const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD format
  
  try {
    // 1. Reset Order Lists (delete ALL)
    await deleteCollectionItems(restaurantId, 'orders', today, 'all');
    
    // 2. Reset Prep Lists (delete DONE only)
    await deleteCollectionItems(restaurantId, 'preplist', today, 'done-only');
    
    // 3. Reset Fridge Temp Logs (reset AM/PM temperatures and set done: false)
    await resetFridgeTemperatures(restaurantId);
    
    // 4. Reset Delivery Temp Logs (reset chilled/frozen temperatures and set done: false)
    await resetDeliveryTemperatures(restaurantId);
    
    // 5. Reset Closing Checklist (set done: false)
    await resetClosingChecklist(restaurantId);
    
    // 6. Reset Opening Checklist (set done: false)
    await resetOpeningChecklist(restaurantId);
    
    console.log(`✅ Restaurant ${restaurantId} reset completed`);
    
  } catch (error) {
    console.error(`❌ Error resetting restaurant ${restaurantId}:`, error);
    throw error;
  }
}

/**
 * Delete documents from a collection (no archiving)
 * @param {string} restaurantId - Restaurant ID
 * @param {string} collectionName - Collection to process
 * @param {string} date - Date string for logging purposes
 * @param {string} mode - 'all' or 'done-only'
 */
async function deleteCollectionItems(restaurantId, collectionName, date, mode) {
  try {
    console.log(`�️ Deleting ${collectionName} for restaurant ${restaurantId} (mode: ${mode})`);
    
    // Get the collection reference
    const collectionRef = db.collection('restaurants').doc(restaurantId).collection(collectionName);
    
    // Query based on mode
    let query = collectionRef;
    if (mode === 'done-only') {
      query = collectionRef.where('done', '==', true);
    }
    
    const snapshot = await query.get();
    
    if (snapshot.empty) {
      console.log(`No documents to process in ${collectionName}`);
      return;
    }
    
    console.log(`Found ${snapshot.size} documents to delete in ${collectionName}`);
    
    // Use batch operations for efficiency
    const batch = db.batch();
    
    snapshot.forEach(doc => {
      // Mark for deletion from original collection (no archiving)
      batch.delete(doc.ref);
    });
    
    // Execute delete operation
    await batch.commit();
    console.log(`🗑️ Deleted ${snapshot.size} documents from ${collectionName}`);
    
  } catch (error) {
    console.error(`❌ Error processing ${collectionName}:`, error);
    throw error;
  }
}

function londonDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function logDateKey(createdAt) {
  if (!createdAt) return null;
  const date = typeof createdAt.toDate === 'function' ? createdAt.toDate() : new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return londonDateKey(date);
}

/**
 * Clear AM/PM temperatures only on fridge logs for the current London day.
 * Past days keep their recorded temperatures so historical compliance stays intact.
 * @param {string} restaurantId - Restaurant ID
 */
async function resetFridgeTemperatures(restaurantId) {
  try {
    console.log(`🧊 Resetting fridge temperatures for restaurant ${restaurantId}`);
    
    const collectionRef = db.collection('restaurants').doc(restaurantId).collection('fridgelogs');
    const snapshot = await collectionRef.get();
    
    if (snapshot.empty) {
      console.log('No fridge logs to reset');
      return;
    }

    const todayKey = londonDateKey();
    const docsToReset = snapshot.docs.filter((doc) => logDateKey(doc.data().createdAt) === todayKey);
    
    if (docsToReset.length === 0) {
      console.log('No fridge logs for today to reset');
      return;
    }

    console.log(`Found ${docsToReset.length} fridge logs to reset`);
    
    const batch = db.batch();
    
    docsToReset.forEach(doc => {
      batch.update(doc.ref, {
        temperatureAM: '',
        temperaturePM: '',
        done: false
      });
    });
    
    await batch.commit();
    console.log(`🧊 Reset ${docsToReset.length} fridge temperature logs`);
    
  } catch (error) {
    console.error('❌ Error resetting fridge temperatures:', error);
    throw error;
  }
}

/**
 * Reset delivery temperature logs (clear chilled/frozen temperatures and set done: false)
 * @param {string} restaurantId - Restaurant ID
 */
async function resetDeliveryTemperatures(restaurantId) {
  try {
    console.log(`🚚 Resetting delivery temperatures for restaurant ${restaurantId}`);
    
    const collectionRef = db.collection('restaurants').doc(restaurantId).collection('deliverylogs');
    const snapshot = await collectionRef.get();
    
    if (snapshot.empty) {
      console.log('No delivery logs to reset');
      return;
    }

    const todayKey = londonDateKey();
    const docsToReset = snapshot.docs.filter((doc) => logDateKey(doc.data().createdAt) === todayKey);

    if (docsToReset.length === 0) {
      console.log('No delivery logs for today to reset');
      return;
    }
    
    console.log(`Found ${docsToReset.length} delivery logs to reset`);
    
    const batch = db.batch();
    
    docsToReset.forEach(doc => {
      batch.update(doc.ref, {
        chilled: '',
        frozen: '',
        done: false
      });
    });
    
    await batch.commit();
    console.log(`🚚 Reset ${docsToReset.length} delivery temperature logs`);
    
  } catch (error) {
    console.error('❌ Error resetting delivery temperatures:', error);
    throw error;
  }
}

/**
 * Reset closing checklist (set done: false for all items)
 * @param {string} restaurantId - Restaurant ID
 */
async function resetClosingChecklist(restaurantId) {
  try {
    console.log(`🧹 Resetting closing checklist for restaurant ${restaurantId}`);
    
    const collectionRef = db.collection('restaurants').doc(restaurantId).collection('cleaninglist');
    const snapshot = await collectionRef.get();
    
    if (snapshot.empty) {
      console.log('No cleaning checklist items to reset');
      return;
    }
    
    console.log(`Found ${snapshot.size} checklist items to reset`);
    
    const batch = db.batch();
    
    snapshot.forEach(doc => {
      batch.update(doc.ref, {
        done: false
      });
    });
    
    await batch.commit();
    console.log(`🧹 Reset ${snapshot.size} cleaning checklist items`);
    
  } catch (error) {
    console.error('❌ Error resetting closing checklist:', error);
    throw error;
  }
}

/**
 * Reset opening checklist (set done: false for all items)
 * @param {string} restaurantId - Restaurant ID
 */
async function resetOpeningChecklist(restaurantId) {
  try {
    console.log(`🌅 Resetting opening checklist for restaurant ${restaurantId}`);
    
    const collectionRef = db.collection('restaurants').doc(restaurantId).collection('openinglist');
    const snapshot = await collectionRef.get();
    
    if (snapshot.empty) {
      console.log('No opening checklist items to reset');
      return;
    }
    
    console.log(`Found ${snapshot.size} opening checklist items to reset`);
    
    const batch = db.batch();
    
    snapshot.forEach(doc => {
      batch.update(doc.ref, {
        done: false
      });
    });
    
    await batch.commit();
    console.log(`🌅 Reset ${snapshot.size} opening checklist items`);
    
  } catch (error) {
    console.error('❌ Error resetting opening checklist:', error);
    throw error;
  }
}

/**
 * Every Monday at 09:00 Europe/London, email each active manager
 * one consolidated report for the week that just ended. Recipients and
 * restaurant access are re-read immediately before each email is generated.
 */
exports.weeklyManagerReports = onSchedule({
  schedule: '0 9 * * 1',
  timeZone: 'Europe/London',
  timeoutSeconds: 540,
  memory: '1GiB',
  secrets: [smtpHost, smtpUser, smtpPass],
}, async () => {
  const summary = await sendWeeklyReportsToManagers(db, {
    smtp: {
      host: String(smtpHost.value() || '').trim(),
      port: 587,
      user: String(smtpUser.value() || '').trim(),
      pass: String(smtpPass.value() || '').trim(),
      from: 'Chefflow Reports <contact@chefflowapp.net>',
    },
  });
  const sent = summary.results.filter((item) => item.sent).length;
  const skipped = summary.results.length - sent;
  console.log(`Weekly manager reports for ${summary.weekMonday}: sent ${sent}, skipped ${skipped}`);
  return null;
});

exports.manualReset = onRequest(async (req, res) => {
  try {
    console.log('🔧 Manual reset triggered');
    
    // Get restaurant ID from query parameter
    const restaurantId = req.query.restaurantId;
    
    if (!restaurantId) {
      res.status(400).send('Missing restaurantId parameter');
      return;
    }
    
    await resetRestaurantData(restaurantId);
    
    res.status(200).send(`✅ Manual reset completed for restaurant: ${restaurantId}`);
    
  } catch (error) {
    console.error('❌ Manual reset failed:', error);
    res.status(500).send('Manual reset failed: ' + error.message);
  }
});

function smtpSecrets() {
  return {
    host: String(smtpHost.value() || '').trim(),
    user: String(smtpUser.value() || '').trim(),
    pass: String(smtpPass.value() || '').trim(),
  };
}

function callable(handler, {withSmtp = false} = {}) {
  return onCall({
    secrets: withSmtp ? [smtpHost, smtpUser, smtpPass] : [],
  }, async (request) => {
    try {
      return await handler(request, withSmtp ? smtpSecrets() : undefined);
    } catch (error) {
      const code = error.code && String(error.code).includes('/')
        ? String(error.code).split('/').pop()
        : (error.code || 'internal');
      throw new HttpsError(code, error.message || 'Request failed.');
    }
  });
}

exports.ensureAccountProfile = callable((request) => onboardingService.ensureAccountProfile(request));
exports.submitRestaurantApplication = callable(async (request, smtp) => {
  const result = await onboardingService.submitRestaurantApplication(request);
  await processOutbox(smtp);
  return result;
}, {withSmtp: true});
exports.listMyApplications = callable((request) => onboardingService.listMyApplications(request));
exports.getApplicationReview = callable((request) => onboardingService.getApplicationReview(request));
exports.listApplicationsForAdmin = callable((request) => onboardingService.listApplicationsForAdmin(request));
exports.decideRestaurantApplication = callable(
  (request, smtp) => onboardingService.decideRestaurantApplication(request, smtp),
  {withSmtp: true},
);
exports.completeOnboardingStep = callable((request) => onboardingService.completeOnboardingStep(request));
exports.inviteStaff = callable((request, smtp) => staffService.inviteStaff(request, smtp), {withSmtp: true});
exports.acceptInvitation = callable((request) => staffService.acceptInvitation(request));
exports.listRestaurantStaff = callable((request) => staffService.listRestaurantStaff(request));
exports.updateStaffMembership = callable((request) => staffService.updateStaffMembership(request));
exports.removeStaffMembership = callable((request) => staffService.removeStaffMembership(request));
exports.deleteStaffUser = callable((request) => staffService.deleteStaffUser(request));

exports.processEmailOutbox = onSchedule({
  schedule: 'every 15 minutes',
  timeZone: 'Europe/London',
  secrets: [smtpHost, smtpUser, smtpPass],
}, async () => {
  const results = await processOutbox(smtpSecrets());
  const sent = results.filter((item) => item.sent).length;
  console.log(`Email outbox processed: ${sent}/${results.length} sent`);
});

exports.resetChecklistsDaily = legacyAdminResets.resetChecklistsDaily;
exports.resetOpeningChecklistDaily = legacyAdminResets.resetOpeningChecklistDaily;
exports.resetChecklistsManual = legacyAdminResets.resetChecklistsManual;
exports.resetOpeningChecklistManual = legacyAdminResets.resetOpeningChecklistManual;
