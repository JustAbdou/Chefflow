/**
 * Server-side weekly compliance rules. Keep in sync with src/utils/reportingHelpers.js.
 * Calendar days use Europe/London so a scheduled Cloud Function matches UK restaurant days.
 */

const REPORT_TIME_ZONE = 'Europe/London';

const CHECK_STATUS = {
  COMPLETE: 'complete',
  OVERDUE: 'overdue',
  NOT_YET_DUE: 'not_yet_due',
  NOT_APPLICABLE: 'not_applicable',
};

const REPORT_CATEGORY_KEYS = [
  'opening',
  'closing',
  'fridge',
  'delivery',
  'cookingReheating',
];

const REPORT_TASK_LABELS = {
  opening: 'Opening checks',
  closing: 'Closing checks',
  fridge: 'Fridge temperature logs',
  delivery: 'Delivery Temps',
  cookingReheating: 'Cooking and Reheating',
};

function getLocalDateKey(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d instanceof Date ? d : new Date(d));
}

function londonWeekdayIndex(date = new Date()) {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: REPORT_TIME_ZONE,
    weekday: 'short',
  }).format(date);
  return {Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6}[weekday];
}

function addDaysToDateKey(dateKey, days) {
  const [y, m, day] = dateKey.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, day + days));
  const yyyy = utc.getUTCFullYear();
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(utc.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getMondayOfWeek(referenceDate = new Date()) {
  const todayKey = getLocalDateKey(referenceDate);
  const weekday = londonWeekdayIndex(referenceDate);
  const diff = weekday === 0 ? -6 : 1 - weekday;
  const mondayKey = addDaysToDateKey(todayKey, diff);
  return londonStartOfDay(mondayKey);
}

function londonStartOfDay(dateKey) {
  const utcGuess = new Date(`${dateKey}T00:00:00Z`);
  const londonAsUtc = new Date(utcGuess.toLocaleString('en-US', {timeZone: REPORT_TIME_ZONE}));
  const offsetMs = londonAsUtc.getTime() - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs);
}

function londonEndOfDay(dateKey) {
  const nextStart = londonStartOfDay(addDaysToDateKey(dateKey, 1));
  return new Date(nextStart.getTime() - 1);
}

function getWeekDateKeys(weekMonday) {
  const startKey = getLocalDateKey(weekMonday);
  const keys = [];
  for (let i = 0; i < 7; i++) keys.push(addDaysToDateKey(startKey, i));
  return keys;
}

function formatShortDayLabel(dateKey) {
  const [y, m, day] = dateKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, day, 12));
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatWeekRangeLabel(weekMonday) {
  const keys = getWeekDateKeys(weekMonday);
  return `${formatShortDayLabel(keys[0])} – ${formatShortDayLabel(keys[6])}`;
}

function addDays(date, days) {
  return londonStartOfDay(addDaysToDateKey(getLocalDateKey(date), days));
}

function isChecklistDayComplete(taskIds, logsByTaskId) {
  const ids = taskIds instanceof Set ? [...taskIds] : taskIds;
  if (!ids.length) return true;
  return ids.every((id) => logsByTaskId[id] === true);
}

function docData(docSnap) {
  return typeof docSnap.data === 'function' ? docSnap.data() : docSnap;
}

function toJsDate(value) {
  if (value == null) return null;
  try {
    if (typeof value.toDate === 'function') return value.toDate();
    if (value instanceof Date) return value;
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

function isFirestoreTimestampOnLocalDay(tsValue, localDate) {
  const dt = toJsDate(tsValue);
  if (!dt) return false;
  return getLocalDateKey(dt) === getLocalDateKey(localDate);
}

function isDeliveryTempsDayComplete(localDate, deliveryLogDocs, noDeliveryByDateKey) {
  const dateKey = getLocalDateKey(localDate);
  if (noDeliveryByDateKey && noDeliveryByDateKey[dateKey] === true) return true;
  for (const docSnap of deliveryLogDocs) {
    const data = docData(docSnap);
    if (isFirestoreTimestampOnLocalDay(data.createdAt, localDate)) return true;
  }
  return false;
}

function isCookingReheatingDayComplete(localDate, coolingReheatingDocs) {
  for (const docSnap of coolingReheatingDocs) {
    const data = docData(docSnap);
    if (data?.deleted === true) continue;
    if (isFirestoreTimestampOnLocalDay(data.createdAt, localDate)) return true;
  }
  return false;
}

function buildNoDeliveryByDateKeyFromDocs(statusDocs) {
  const out = {};
  for (const docSnap of statusDocs) {
    const data = docData(docSnap);
    if (data && data.noDelivery === true) out[docSnap.id] = true;
  }
  return out;
}

function isFridgeTempsDayComplete(selectedDate, masterFridges, fridgelogDocs) {
  if (!masterFridges || masterFridges.length === 0) return true;
  const selectedKey = getLocalDateKey(selectedDate);
  const logsByFridgeName = new Map();
  for (const docSnap of fridgelogDocs) {
    const data = docData(docSnap);
    const logDate = data.createdAt;
    const fridgeName = data.fridgeName || data.name || 'Unknown Fridge';
    const fridgeKey = fridgeName.toLowerCase();
    let include = false;
    if (!logDate) {
      include = true;
    } else {
      const logDateTime = toJsDate(logDate);
      include = Boolean(logDateTime && getLocalDateKey(logDateTime) === selectedKey);
      if (!logDateTime) include = true;
    }
    if (include) {
      const hasData =
        (data.temperatureAM && String(data.temperatureAM).trim() !== '') ||
        (data.temperaturePM && String(data.temperaturePM).trim() !== '') ||
        data.done === true;
      const existing = logsByFridgeName.get(fridgeKey);
      if (!existing || (hasData && !existing.hasData)) {
        logsByFridgeName.set(fridgeKey, {
          temperatureAM: data.temperatureAM || '',
          temperaturePM: data.temperaturePM || '',
          hasData,
        });
      }
    }
  }

  return masterFridges.every((fridge) => {
    const key = (fridge.fridgeName || '').toLowerCase();
    const logForDate = logsByFridgeName.get(key);
    if (!logForDate) return false;
    const am = String(logForDate.temperatureAM || '').trim() !== '';
    const pm = String(logForDate.temperaturePM || '').trim() !== '';
    return am && pm;
  });
}

function localDateFromKey(dateKey) {
  return londonStartOfDay(dateKey);
}

function statusForCheck({applicable, complete, dateKey, todayKey}) {
  if (!applicable) return CHECK_STATUS.NOT_APPLICABLE;
  if (complete) return CHECK_STATUS.COMPLETE;
  if (dateKey < todayKey) return CHECK_STATUS.OVERDUE;
  return CHECK_STATUS.NOT_YET_DUE;
}

function emptyCategoryTotals() {
  return {completed: 0, overdue: 0, notYetDue: 0, notApplicable: 0};
}

function scoreFromCounts(completed, overdue) {
  const dueCount = completed + overdue;
  if (dueCount === 0) return null;
  return (completed / dueCount) * 100;
}

function buildWeeklyComplianceReport({
  weekMonday,
  now = new Date(),
  openingTaskIds,
  closingTaskIds,
  openingLogsByDate,
  closingLogsByDate,
  masterFridges,
  fridgelogDocs,
  deliveryLogDocs = [],
  noDeliveryByDateKey = {},
  coolingReheatingDocs = [],
}) {
  const dateKeys = getWeekDateKeys(weekMonday);
  const todayKey = getLocalDateKey(now);
  const openingApplicable = openingTaskIds && (openingTaskIds.size ?? openingTaskIds.length) > 0;
  const closingApplicable = closingTaskIds && (closingTaskIds.size ?? closingTaskIds.length) > 0;
  const fridgeApplicable = Array.isArray(masterFridges) && masterFridges.length > 0;

  const days = [];
  const categoryTotals = {};
  REPORT_CATEGORY_KEYS.forEach((key) => {
    categoryTotals[key] = emptyCategoryTotals();
  });

  let completedCount = 0;
  let overdueCount = 0;
  let notYetDueCount = 0;
  let notApplicableCount = 0;
  const overdueItems = [];

  for (const dateKey of dateKeys) {
    const localDate = localDateFromKey(dateKey);
    const weekday = localDate.toLocaleDateString('en-GB', {weekday: 'long', timeZone: REPORT_TIME_ZONE});
    const shortLabel = formatShortDayLabel(dateKey);

    const openingComplete = isChecklistDayComplete(openingTaskIds, openingLogsByDate[dateKey] || {});
    const closingComplete = isChecklistDayComplete(closingTaskIds, closingLogsByDate[dateKey] || {});
    const fridgeComplete = isFridgeTempsDayComplete(localDate, masterFridges, fridgelogDocs);
    const deliveryNotApplicable = noDeliveryByDateKey && noDeliveryByDateKey[dateKey] === true;
    const deliveryComplete = isDeliveryTempsDayComplete(localDate, deliveryLogDocs, noDeliveryByDateKey);
    const cookingComplete = isCookingReheatingDayComplete(localDate, coolingReheatingDocs);

    const checks = {
      opening: statusForCheck({applicable: openingApplicable, complete: openingComplete, dateKey, todayKey}),
      closing: statusForCheck({applicable: closingApplicable, complete: closingComplete, dateKey, todayKey}),
      fridge: statusForCheck({applicable: fridgeApplicable, complete: fridgeComplete, dateKey, todayKey}),
      delivery: statusForCheck({applicable: !deliveryNotApplicable, complete: deliveryComplete, dateKey, todayKey}),
      cookingReheating: statusForCheck({applicable: true, complete: cookingComplete, dateKey, todayKey}),
    };

    REPORT_CATEGORY_KEYS.forEach((key) => {
      const status = checks[key];
      const totals = categoryTotals[key];
      if (status === CHECK_STATUS.COMPLETE) {
        totals.completed += 1;
        completedCount += 1;
      } else if (status === CHECK_STATUS.OVERDUE) {
        totals.overdue += 1;
        overdueCount += 1;
        overdueItems.push({
          dateKey,
          weekday,
          shortLabel,
          category: key,
          label: REPORT_TASK_LABELS[key],
        });
      } else if (status === CHECK_STATUS.NOT_YET_DUE) {
        totals.notYetDue += 1;
        notYetDueCount += 1;
      } else {
        totals.notApplicable += 1;
        notApplicableCount += 1;
      }
    });

    days.push({dateKey, weekday, shortLabel, checks});
  }

  const dueCount = completedCount + overdueCount;
  const scorePercent = scoreFromCounts(completedCount, overdueCount);
  const categories = REPORT_CATEGORY_KEYS.map((key) => ({
    key,
    label: REPORT_TASK_LABELS[key],
    ...categoryTotals[key],
    dueCount: categoryTotals[key].completed + categoryTotals[key].overdue,
    scorePercent: scoreFromCounts(categoryTotals[key].completed, categoryTotals[key].overdue),
  }));

  return {
    dateKeys,
    days,
    completedCount,
    overdueCount,
    notYetDueCount,
    notApplicableCount,
    dueCount,
    scorePercent,
    categories,
    overdueItems,
  };
}

function compareWeeklyScores(currentScore, previousScore) {
  if (currentScore == null || previousScore == null) return null;
  return Math.round(currentScore) - Math.round(previousScore);
}

function masterFridgesFromSnapshot(snap) {
  const byKey = new Map();
  snap.forEach((docSnap) => {
    if (docSnap.id === 'fridges') {
      const data = docSnap.data();
      const arr = data.array || data.names || [];
      arr.forEach((item, index) => {
        const name = typeof item === 'string' ? item : (item?.fridgeName || item?.name || '');
        const fridgeType = typeof item === 'object' && item ? (item.fridgeType || 'fridge') : 'fridge';
        if (!name) return;
        const key = name.toLowerCase();
        if (!byKey.has(key)) byKey.set(key, {id: `fridges-${index}`, fridgeName: name, fridgeType});
      });
      return;
    }
    const data = docSnap.data();
    const name = data.fridgeName || data.name || docSnap.id;
    const key = String(name || '').toLowerCase();
    if (name && !byKey.has(key)) {
      byKey.set(key, {id: docSnap.id, fridgeName: name, fridgeType: data.fridgeType || 'fridge'});
    }
  });
  return Array.from(byKey.values());
}

module.exports = {
  REPORT_TIME_ZONE,
  CHECK_STATUS,
  REPORT_CATEGORY_KEYS,
  REPORT_TASK_LABELS,
  getLocalDateKey,
  getMondayOfWeek,
  getWeekDateKeys,
  formatWeekRangeLabel,
  addDays,
  londonStartOfDay,
  londonEndOfDay,
  buildNoDeliveryByDateKeyFromDocs,
  buildWeeklyComplianceReport,
  compareWeeklyScores,
  masterFridgesFromSnapshot,
};
