const {getFirestore, Timestamp} = require('firebase-admin/firestore');

async function consumeRateLimit(key, {limit, windowMs}) {
  const db = getFirestore();
  const ref = db.collection('rateLimits').doc(key);
  const now = Date.now();

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : {count: 0, windowStart: now};
    const windowStart = data.windowStart && data.windowStart.toMillis
      ? data.windowStart.toMillis()
      : Number(data.windowStart || now);
    const inWindow = now - windowStart < windowMs;
    const count = inWindow ? Number(data.count || 0) : 0;
    if (count >= limit) {
      const error = new Error('Too many requests. Please try again later.');
      error.code = 'resource-exhausted';
      throw error;
    }
    tx.set(ref, {
      count: count + 1,
      windowStart: inWindow ? Timestamp.fromMillis(windowStart) : Timestamp.fromMillis(now),
      updatedAt: Timestamp.fromMillis(now),
    });
  });
}

module.exports = {consumeRateLimit};
