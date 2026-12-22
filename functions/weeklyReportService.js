const {FieldPath} = require('firebase-admin/firestore');
const {getAuth} = require('firebase-admin/auth');
const nodemailer = require('nodemailer');
const {evaluateReportRecipient} = require('./reportRecipients');
const {
  addDays,
  buildNoDeliveryByDateKeyFromDocs,
  buildWeeklyComplianceReport,
  compareWeeklyScores,
  formatWeekRangeLabel,
  getMondayOfWeek,
  getWeekDateKeys,
  londonEndOfDay,
  londonStartOfDay,
  masterFridgesFromSnapshot,
} = require('./reportingHelpers');

const DELIVERY_DAY_STATUS_COLLECTION = 'deliverydaystatus';
const DEFAULT_FROM = 'Chefflow Reports <contact@chefflowapp.net>';
const REPLY_TO = 'contact@chefflowapp.net';

function restaurantDisplayName(restaurantData, restaurantId) {
  const candidates = [
    restaurantData && restaurantData.name,
    restaurantData && restaurantData.Name,
    restaurantData && restaurantData.restaurantName,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return String(restaurantId || '').replace(/-/g, ' ').trim() || restaurantId;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatScore(scorePercent) {
  if (scorePercent == null) return '—';
  return `${Math.round(scorePercent)}%`;
}

function trendText(delta) {
  if (delta == null) return 'No previous week score to compare';
  if (delta > 0) return `Up ${delta} point${delta === 1 ? '' : 's'} from the week before`;
  if (delta < 0) return `Down ${Math.abs(delta)} point${delta === -1 ? '' : 's'} from the week before`;
  return 'Same as the week before';
}

function logsByDateFromSnap(snap) {
  const byDate = {};
  snap.forEach((docSnap) => {
    const data = docSnap.data();
    if (!data.date || !data.taskId) return;
    if (!byDate[data.date]) byDate[data.date] = {};
    byDate[data.date][data.taskId] = data.completed === true;
  });
  return byDate;
}

async function loadRestaurantWeekInput(db, restaurantId, weekMonday) {
  const previousMonday = addDays(weekMonday, -7);
  const weekKeys = getWeekDateKeys(weekMonday);
  const previousWeekKeys = getWeekDateKeys(previousMonday);
  const rangeKeys = [...previousWeekKeys, ...weekKeys];
  const rangeStart = londonStartOfDay(previousWeekKeys[0]);
  const rangeEnd = londonEndOfDay(weekKeys[6]);
  const restaurantRef = db.collection('restaurants').doc(restaurantId);

  const [
    restaurantSnap,
    openingSnap,
    closingSnap,
    openingLogsSnap,
    closingLogsSnap,
    fridgesSnap,
    fridgeLogsSnap,
    deliveryLogsSnap,
    deliveryStatusSnap,
    cookingSnap,
  ] = await Promise.all([
    restaurantRef.get(),
    restaurantRef.collection('openinglist').get(),
    restaurantRef.collection('closinglist').get(),
    restaurantRef.collection('openingChecklistLogs')
      .where('date', '>=', previousWeekKeys[0])
      .where('date', '<=', weekKeys[6])
      .get(),
    restaurantRef.collection('closingChecklistLogs')
      .where('date', '>=', previousWeekKeys[0])
      .where('date', '<=', weekKeys[6])
      .get(),
    restaurantRef.collection('fridges').get(),
    restaurantRef.collection('fridgelogs')
      .where('createdAt', '>=', rangeStart)
      .where('createdAt', '<=', rangeEnd)
      .get(),
    restaurantRef.collection('deliverylogs')
      .where('createdAt', '>=', rangeStart)
      .where('createdAt', '<=', rangeEnd)
      .get(),
    restaurantRef.collection(DELIVERY_DAY_STATUS_COLLECTION)
      .where(FieldPath.documentId(), 'in', rangeKeys)
      .get(),
    restaurantRef.collection('coolingreheating')
      .where('createdAt', '>=', rangeStart)
      .where('createdAt', '<=', rangeEnd)
      .get(),
  ]);

  if (!restaurantSnap.exists) return null;

  const restaurantData = restaurantSnap.data() || {};
  return {
    restaurantId,
    restaurantName: restaurantDisplayName(restaurantData, restaurantId),
    reportInput: {
      openingTaskIds: new Set(openingSnap.docs.map((docSnap) => docSnap.id)),
      closingTaskIds: new Set(closingSnap.docs.map((docSnap) => docSnap.id)),
      openingLogsByDate: logsByDateFromSnap(openingLogsSnap),
      closingLogsByDate: logsByDateFromSnap(closingLogsSnap),
      masterFridges: masterFridgesFromSnapshot(fridgesSnap),
      fridgelogDocs: fridgeLogsSnap.docs,
      deliveryLogDocs: deliveryLogsSnap.docs,
      noDeliveryByDateKey: buildNoDeliveryByDateKeyFromDocs(deliveryStatusSnap.docs),
      coolingReheatingDocs: cookingSnap.docs,
    },
  };
}

async function buildRestaurantWeeklyReport(db, restaurantId, weekMonday, now = new Date()) {
  const loaded = await loadRestaurantWeekInput(db, restaurantId, weekMonday);
  if (!loaded) return null;
  const previousMonday = addDays(weekMonday, -7);
  const report = buildWeeklyComplianceReport({
    weekMonday,
    now,
    ...loaded.reportInput,
  });
  const previousReport = buildWeeklyComplianceReport({
    weekMonday: previousMonday,
    now,
    ...loaded.reportInput,
  });
  return {
    restaurantId,
    restaurantName: loaded.restaurantName,
    report,
    previousReport,
    scoreDelta: compareWeeklyScores(report.scorePercent, previousReport.scorePercent),
  };
}

function overallSummary(restaurantReports) {
  let completedCount = 0;
  let dueCount = 0;
  let overdueCount = 0;
  let attentionCount = 0;
  restaurantReports.forEach((item) => {
    completedCount += item.report.completedCount;
    dueCount += item.report.dueCount;
    overdueCount += item.report.overdueCount;
    if (item.report.overdueCount > 0) attentionCount += 1;
  });
  const scorePercent = dueCount > 0 ? (completedCount / dueCount) * 100 : null;
  return {completedCount, dueCount, overdueCount, attentionCount, scorePercent};
}

function buildConsolidatedEmail({fullName, weekMonday, restaurantReports}) {
  const weekLabel = formatWeekRangeLabel(weekMonday);
  const summary = overallSummary(restaurantReports);
  const greeting = fullName ? `Hello ${fullName},` : 'Hello,';
  const attentionRestaurants = restaurantReports
    .filter((item) => item.report.overdueCount > 0)
    .sort((a, b) => b.report.overdueCount - a.report.overdueCount);

  const restaurantRows = restaurantReports.map((item) => `
    <tr>
      <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;">${escapeHtml(item.restaurantName)}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;">${formatScore(item.report.scorePercent)}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;">${item.report.overdueCount}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;">${escapeHtml(trendText(item.scoreDelta))}</td>
    </tr>
  `).join('');

  const attentionHtml = attentionRestaurants.length === 0
    ? '<p>No restaurant has overdue checks for this week.</p>'
    : attentionRestaurants.map((item) => {
      const missed = item.report.overdueItems
        .map((entry) => `${escapeHtml(entry.shortLabel)}: ${escapeHtml(entry.label)}`)
        .join('<br>');
      return `
        <div style="margin:0 0 16px 0;padding:12px 14px;background:#FFFBEB;border:1px solid #FDE68A;border-radius:10px;">
          <strong>${escapeHtml(item.restaurantName)}</strong>
          <div style="margin-top:6px;color:#374151;">${item.report.overdueCount} overdue check${item.report.overdueCount === 1 ? '' : 's'}</div>
          <div style="margin-top:8px;color:#374151;">${missed}</div>
        </div>
      `;
    }).join('');

  const html = `
    <div style="font-family:Arial,sans-serif;color:#1F2937;line-height:1.5;max-width:680px;">
      <p>${escapeHtml(greeting)}</p>
      <p>Here is the Chefflow compliance report for <strong>${escapeHtml(weekLabel)}</strong>.</p>
      <div style="padding:16px;background:#EFF6FF;border:1px solid #BFDBFE;border-radius:12px;margin:16px 0;">
        <div style="font-size:13px;color:#2563EB;">Overall compliance</div>
        <div style="font-size:32px;font-weight:700;">${formatScore(summary.scorePercent)}</div>
        <div>${summary.completedCount} of ${summary.dueCount} due checks completed</div>
        <div>${summary.overdueCount} overdue check${summary.overdueCount === 1 ? '' : 's'} across ${restaurantReports.length} restaurant${restaurantReports.length === 1 ? '' : 's'}</div>
        <div>${summary.attentionCount} restaurant${summary.attentionCount === 1 ? '' : 's'} need attention</div>
      </div>
      <h2 style="font-size:18px;">Restaurants</h2>
      <table style="width:100%;border-collapse:collapse;margin-bottom:20px;">
        <thead>
          <tr>
            <th align="left" style="padding:8px 10px;border-bottom:2px solid #E5E7EB;">Restaurant</th>
            <th align="left" style="padding:8px 10px;border-bottom:2px solid #E5E7EB;">Score</th>
            <th align="left" style="padding:8px 10px;border-bottom:2px solid #E5E7EB;">Overdue</th>
            <th align="left" style="padding:8px 10px;border-bottom:2px solid #E5E7EB;">Trend</th>
          </tr>
        </thead>
        <tbody>${restaurantRows}</tbody>
      </table>
      <h2 style="font-size:18px;">Needs attention</h2>
      ${attentionHtml}
      <p style="color:#6B7280;font-size:13px;">This report includes only restaurants currently assigned to your Chefflow account.</p>
    </div>
  `;

  const textLines = [
    greeting,
    `Chefflow compliance report for ${weekLabel}`,
    `Overall: ${formatScore(summary.scorePercent)} (${summary.completedCount} of ${summary.dueCount} due checks completed)`,
    `${summary.overdueCount} overdue checks, ${summary.attentionCount} restaurants need attention`,
    '',
    ...restaurantReports.map((item) =>
      `${item.restaurantName}: ${formatScore(item.report.scorePercent)}, ${item.report.overdueCount} overdue, ${trendText(item.scoreDelta)}`
    ),
  ];

  return {
    subject: `Chefflow weekly compliance report · ${weekLabel}`,
    html,
    text: textLines.join('\n'),
  };
}

function createTransport(smtp) {
  return nodemailer.createTransport({
    host: smtp.host,
    port: Number(smtp.port || 587),
    secure: Number(smtp.port) === 465,
    auth: {
      user: smtp.user,
      pass: smtp.pass,
    },
  });
}

async function loadAuthUser(uid) {
  try {
    return await getAuth().getUser(uid);
  } catch (error) {
    if (error && error.code === 'auth/user-not-found') return null;
    throw error;
  }
}

async function verifyRecipientNow(db, uid) {
  const [userSnap, authUser, membershipSnap] = await Promise.all([
    db.collection('users').doc(uid).get(),
    loadAuthUser(uid),
    db.collection('users').doc(uid).collection('memberships').get(),
  ]);
  return evaluateReportRecipient({
    userDocExists: userSnap.exists,
    userData: userSnap.exists ? userSnap.data() : null,
    authUser,
    memberships: membershipSnap.docs.map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data(),
    })),
  });
}

async function sendWeeklyReportsToManagers(db, {smtp, now = new Date()} = {}) {
  const smtpConfig = {
    host: String(smtp && smtp.host || '').trim(),
    port: smtp && smtp.port ? smtp.port : 587,
    user: String(smtp && smtp.user || '').trim(),
    pass: String(smtp && smtp.pass || '').trim(),
    from: smtp && smtp.from,
  };
  if (!smtpConfig.host || !smtpConfig.user || !smtpConfig.pass) {
    throw new Error('SMTP settings are missing. Set SMTP_HOST, SMTP_USER and SMTP_PASS.');
  }

  const currentMonday = getMondayOfWeek(now);
  const weekMonday = addDays(currentMonday, -7);
  const usersSnap = await db.collection('users').get();
  const transporter = createTransport(smtpConfig);
  const from = smtp.from || DEFAULT_FROM;
  const results = [];
  const restaurantReportCache = new Map();

  async function loadRestaurantReport(restaurantId) {
    if (!restaurantReportCache.has(restaurantId)) {
      restaurantReportCache.set(
        restaurantId,
        await buildRestaurantWeeklyReport(db, restaurantId, weekMonday, now),
      );
    }
    return restaurantReportCache.get(restaurantId);
  }

  for (const userDoc of usersSnap.docs) {
    const uid = userDoc.id;
    const recipient = await verifyRecipientNow(db, uid);
    if (!recipient.eligible) {
      results.push({uid, sent: false, reason: recipient.reason});
      continue;
    }

    const restaurantReports = [];
    for (const restaurantId of recipient.restaurantIds) {
      const restaurantReport = await loadRestaurantReport(restaurantId);
      if (restaurantReport) restaurantReports.push(restaurantReport);
    }

    const confirmed = await verifyRecipientNow(db, uid);
    if (!confirmed.eligible) {
      results.push({uid, sent: false, reason: confirmed.reason});
      continue;
    }

    const allowed = new Set(confirmed.restaurantIds);
    const scopedReports = restaurantReports.filter((item) => allowed.has(item.restaurantId));
    if (scopedReports.length === 0) {
      results.push({uid, sent: false, reason: 'no-restaurant-assignment'});
      continue;
    }

    const email = buildConsolidatedEmail({
      fullName: confirmed.fullName,
      weekMonday,
      restaurantReports: scopedReports,
    });

    await transporter.sendMail({
      from,
      replyTo: REPLY_TO,
      to: confirmed.email,
      subject: email.subject,
      html: email.html,
      text: email.text,
    });

    results.push({
      uid,
      sent: true,
      email: confirmed.email,
      restaurantCount: scopedReports.length,
    });
  }

  return {
    weekMonday: formatWeekRangeLabel(weekMonday),
    results,
  };
}

module.exports = {
  sendWeeklyReportsToManagers,
};
