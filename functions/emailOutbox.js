const {getFirestore, FieldValue, Timestamp} = require('firebase-admin/firestore');
const {sendMail} = require('./mailer');

const MAX_ATTEMPTS = 6;

function backoffMs(attempts) {
  return Math.min(60 * 60 * 1000, 30 * 1000 * (2 ** Math.max(0, attempts - 1)));
}

async function enqueueEmail({to, subject, text, html, type, relatedId}) {
  const ref = await getFirestore().collection('emailOutbox').add({
    to,
    subject,
    text,
    html,
    type: type || 'generic',
    relatedId: relatedId || null,
    status: 'pending',
    attempts: 0,
    lastError: null,
    nextAttemptAt: Timestamp.now(),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return ref.id;
}

async function processOutbox(smtp, {limit = 20} = {}) {
  const db = getFirestore();
  const now = Timestamp.now();
  const snap = await db.collection('emailOutbox')
    .where('status', 'in', ['pending', 'retry'])
    .where('nextAttemptAt', '<=', now)
    .limit(limit)
    .get();

  const results = [];
  for (const docSnap of snap.docs) {
    const data = docSnap.data() || {};
    const attempts = Number(data.attempts || 0) + 1;
    try {
      await sendMail(smtp, data);
      await docSnap.ref.update({
        status: 'sent',
        attempts,
        lastError: null,
        sentAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      results.push({id: docSnap.id, sent: true});
    } catch (error) {
      const failed = attempts >= MAX_ATTEMPTS;
      await docSnap.ref.update({
        status: failed ? 'failed' : 'retry',
        attempts,
        lastError: error.message || String(error),
        nextAttemptAt: Timestamp.fromMillis(Date.now() + backoffMs(attempts)),
        updatedAt: FieldValue.serverTimestamp(),
      });
      results.push({id: docSnap.id, sent: false, error: error.message});
    }
  }
  return results;
}

module.exports = {
  enqueueEmail,
  processOutbox,
};
