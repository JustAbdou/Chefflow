const {getFirestore, FieldValue} = require('firebase-admin/firestore');

async function writeAuditLog({actorUid, actorEmail, action, targetType, targetId, restaurantId, details}) {
  await getFirestore().collection('auditLogs').add({
    actorUid: actorUid || null,
    actorEmail: actorEmail || null,
    action,
    targetType: targetType || null,
    targetId: targetId || null,
    restaurantId: restaurantId || null,
    details: details || {},
    createdAt: FieldValue.serverTimestamp(),
  });
}

module.exports = {writeAuditLog};
