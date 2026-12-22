/**
 * Weekly compliance reporting: opening, closing, fridge temps, delivery temps, cooking/reheating.
 * Checklist rules match DashboardScreen recountOpeningClosing (every definition task has completed === true for that date).
 * Fridge rules mirror FridgeTempLogsScreen.fetchLogs row shape; a fridge counts complete only when both AM and PM have non-empty saved values (same as both period badges showing "logged").
 * Delivery: at least one deliverylogs doc with createdAt on that local day, or deliverydaystatus/{dateKey}.noDelivery === true (DeliveryTempLogsScreen).
 * Cooking/Reheating: at least one active coolingreheating doc with createdAt on that local day (CoolingAndReheatingScreen). Deleted logs are ignored.
 *
 * A check is overdue only after its local calendar day has ended. Incomplete checks for today or a future day are not yet due.
 * This module has no React Native imports so the same rules can later run in a scheduled email job.
 */
import { getLocalDateKey } from "./cleaningHelpers";

/** Number of daily compliance categories counted toward the weekly score. */
export const REPORT_DAILY_CATEGORY_COUNT = 5;

export const CHECK_STATUS = {
  COMPLETE: "complete",
  OVERDUE: "overdue",
  NOT_YET_DUE: "not_yet_due",
  NOT_APPLICABLE: "not_applicable",
};

export const REPORT_CATEGORY_KEYS = [
  "opening",
  "closing",
  "fridge",
  "delivery",
  "cookingReheating",
];

export const REPORT_TASK_LABELS = {
  opening: "Opening checks",
  closing: "Closing checks",
  fridge: "Fridge temperature logs",
  delivery: "Delivery Temps",
  cookingReheating: "Cooking and Reheating",
};

/** Monday 00:00:00 local for the calendar week containing `referenceDate`. */
export function getMondayOfWeek(referenceDate = new Date()) {
  const d = new Date(referenceDate);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

/** Seven local date keys Monday → Sunday for the week starting `weekMonday`. */
export function getWeekDateKeys(weekMonday) {
  const keys = [];
  const d = new Date(weekMonday);
  d.setHours(0, 0, 0, 0);
  for (let i = 0; i < 7; i++) {
    keys.push(getLocalDateKey(d));
    d.setDate(d.getDate() + 1);
  }
  return keys;
}

export function formatShortDayLabel(dateKey) {
  const [y, m, day] = dateKey.split("-").map(Number);
  const d = new Date(y, m - 1, day);
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export function formatWeekRangeLabel(weekMonday) {
  const keys = getWeekDateKeys(weekMonday);
  const start = formatShortDayLabel(keys[0]);
  const end = formatShortDayLabel(keys[6]);
  return `${start} – ${end}`;
}

export function addDays(date, days) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d;
}

/**
 * @param {Set<string>|string[]} taskIds
 * @param {Record<string, boolean>} logsByTaskId taskId -> completed
 */
export function isChecklistDayComplete(taskIds, logsByTaskId) {
  const ids = taskIds instanceof Set ? [...taskIds] : taskIds;
  if (!ids.length) return true;
  return ids.every((id) => logsByTaskId[id] === true);
}

function docData(docSnap) {
  return typeof docSnap.data === "function" ? docSnap.data() : docSnap;
}

/** @param {unknown} value Firestore Timestamp, Date, or serializable date */
function toJsDate(value) {
  if (value == null) return null;
  try {
    if (typeof value.toDate === "function") return value.toDate();
    if (value instanceof Date) return value;
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

/**
 * True if the stored timestamp falls on the same local calendar day as `localDate`.
 * Logs without a parseable createdAt do not match any day (avoids legacy delivery rows counting for every date).
 */
export function isFirestoreTimestampOnLocalDay(tsValue, localDate) {
  const dt = toJsDate(tsValue);
  if (!dt) return false;
  const start = new Date(localDate);
  start.setHours(0, 0, 0, 0);
  const end = new Date(localDate);
  end.setHours(23, 59, 59, 999);
  return dt >= start && dt <= end;
}

/**
 * @param {Record<string, boolean|undefined>} noDeliveryByDateKey dateKey -> explicit "No delivery" for that day
 * @param {Iterable<{ data: () => object }>} deliveryLogDocs deliverylogs collection docs
 */
export function isDeliveryTempsDayComplete(localDate, deliveryLogDocs, noDeliveryByDateKey) {
  const dateKey = getLocalDateKey(localDate);
  if (noDeliveryByDateKey && noDeliveryByDateKey[dateKey] === true) return true;

  for (const docSnap of deliveryLogDocs) {
    const data = docData(docSnap);
    if (isFirestoreTimestampOnLocalDay(data.createdAt, localDate)) return true;
  }
  return false;
}

/**
 * @param {Iterable<{ data: () => object }>} coolingReheatingDocs coolingreheating collection docs
 */
export function isCookingReheatingDayComplete(localDate, coolingReheatingDocs) {
  for (const docSnap of coolingReheatingDocs) {
    const data = docData(docSnap);
    if (data?.deleted === true) continue;
    if (isFirestoreTimestampOnLocalDay(data.createdAt, localDate)) return true;
  }
  return false;
}

/**
 * @param {Iterable<{ id: string, data: () => object }>} statusDocs deliverydaystatus docs for the week
 * @returns {Record<string, boolean>}
 */
export function buildNoDeliveryByDateKeyFromDocs(statusDocs) {
  const out = {};
  for (const docSnap of statusDocs) {
    const data = docData(docSnap);
    if (data && data.noDelivery === true) out[docSnap.id] = true;
  }
  return out;
}

/**
 * Same fridgelogs → rows logic as FridgeTempLogsScreen.fetchLogs for one day.
 * @param {Date} selectedDate
 * @param {Array<{ id: string, fridgeName: string, fridgeId?: string, fridgeType?: string }>} masterFridges from fetchFridgeListFromFridgelogs(restaurantId, null)
 * @param {Iterable<{ data: () => object }>} fridgelogDocs Firestore docs
 */
export function isFridgeTempsDayComplete(selectedDate, masterFridges, fridgelogDocs) {
  if (!masterFridges || masterFridges.length === 0) return true;

  const startOfDay = new Date(selectedDate);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(selectedDate);
  endOfDay.setHours(23, 59, 59, 999);

  const logsByFridgeName = new Map();
  for (const docSnap of fridgelogDocs) {
    const data = docData(docSnap);
    const logDate = data.createdAt;
    const fridgeName = data.fridgeName || data.name || "Unknown Fridge";
    const fridgeKey = fridgeName.toLowerCase();
    let include = false;
    if (!logDate) {
      include = true;
    } else {
      try {
        let logDateTime;
        if (typeof logDate.toDate === "function") logDateTime = logDate.toDate();
        else if (logDate instanceof Date) logDateTime = logDate;
        else logDateTime = new Date(logDate);
        include =
          !isNaN(logDateTime.getTime()) &&
          logDateTime >= startOfDay &&
          logDateTime <= endOfDay;
      } catch {
        include = true;
      }
    }
    if (include) {
      const hasData =
        (data.temperatureAM && String(data.temperatureAM).trim() !== "") ||
        (data.temperaturePM && String(data.temperaturePM).trim() !== "") ||
        data.done === true;
      const existing = logsByFridgeName.get(fridgeKey);
      if (!existing || (hasData && !existing.hasData)) {
        logsByFridgeName.set(fridgeKey, {
          temperatureAM: data.temperatureAM || "",
          temperaturePM: data.temperaturePM || "",
          hasData,
        });
      }
    }
  }

  return masterFridges.every((fridge) => {
    const key = (fridge.fridgeName || "").toLowerCase();
    const logForDate = logsByFridgeName.get(key);
    if (!logForDate) return false;
    const am = String(logForDate.temperatureAM || "").trim() !== "";
    const pm = String(logForDate.temperaturePM || "").trim() !== "";
    return am && pm;
  });
}

function localDateFromKey(dateKey) {
  const [y, m, day] = dateKey.split("-").map(Number);
  return new Date(y, m - 1, day);
}

function statusForCheck({ applicable, complete, dateKey, todayKey }) {
  if (!applicable) return CHECK_STATUS.NOT_APPLICABLE;
  if (complete) return CHECK_STATUS.COMPLETE;
  if (dateKey < todayKey) return CHECK_STATUS.OVERDUE;
  return CHECK_STATUS.NOT_YET_DUE;
}

function emptyCategoryTotals() {
  return {
    completed: 0,
    overdue: 0,
    notYetDue: 0,
    notApplicable: 0,
  };
}

function scoreFromCounts(completed, overdue) {
  const dueCount = completed + overdue;
  if (dueCount === 0) return null;
  return (completed / dueCount) * 100;
}

/**
 * @param {object} params
 * @param {Date} params.weekMonday
 * @param {Date} [params.now]
 * @param {Set<string>} params.openingTaskIds
 * @param {Set<string>} params.closingTaskIds
 * @param {Record<string, Record<string, boolean>>} params.openingLogsByDate dateKey -> taskId -> completed
 * @param {Record<string, Record<string, boolean>>} params.closingLogsByDate
 * @param {Array} params.masterFridges
 * @param {Iterable} params.fridgelogDocs
 * @param {Iterable} params.deliveryLogDocs
 * @param {Record<string, boolean>} params.noDeliveryByDateKey
 * @param {Iterable} params.coolingReheatingDocs
 */
export function buildWeeklyComplianceReport({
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
  const dueTodayItems = [];

  for (const dateKey of dateKeys) {
    const localDate = localDateFromKey(dateKey);
    const weekday = localDate.toLocaleDateString("en-US", { weekday: "long" });
    const shortLabel = formatShortDayLabel(dateKey);

    const openingComplete = isChecklistDayComplete(openingTaskIds, openingLogsByDate[dateKey] || {});
    const closingComplete = isChecklistDayComplete(closingTaskIds, closingLogsByDate[dateKey] || {});
    const fridgeComplete = isFridgeTempsDayComplete(localDate, masterFridges, fridgelogDocs);
    const deliveryNotApplicable = noDeliveryByDateKey && noDeliveryByDateKey[dateKey] === true;
    const deliveryComplete = isDeliveryTempsDayComplete(localDate, deliveryLogDocs, noDeliveryByDateKey);
    const cookingComplete = isCookingReheatingDayComplete(localDate, coolingReheatingDocs);

    const checks = {
      opening: statusForCheck({
        applicable: openingApplicable,
        complete: openingComplete,
        dateKey,
        todayKey,
      }),
      closing: statusForCheck({
        applicable: closingApplicable,
        complete: closingComplete,
        dateKey,
        todayKey,
      }),
      fridge: statusForCheck({
        applicable: fridgeApplicable,
        complete: fridgeComplete,
        dateKey,
        todayKey,
      }),
      delivery: statusForCheck({
        applicable: !deliveryNotApplicable,
        complete: deliveryComplete,
        dateKey,
        todayKey,
      }),
      cookingReheating: statusForCheck({
        applicable: true,
        complete: cookingComplete,
        dateKey,
        todayKey,
      }),
    };

    const overdue = [];
    const dueToday = [];

    REPORT_CATEGORY_KEYS.forEach((key) => {
      const status = checks[key];
      const totals = categoryTotals[key];
      if (status === CHECK_STATUS.COMPLETE) {
        totals.completed += 1;
        completedCount += 1;
      } else if (status === CHECK_STATUS.OVERDUE) {
        totals.overdue += 1;
        overdueCount += 1;
        overdue.push(REPORT_TASK_LABELS[key]);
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
        if (dateKey === todayKey) {
          dueToday.push(REPORT_TASK_LABELS[key]);
          dueTodayItems.push({
            dateKey,
            weekday,
            shortLabel,
            category: key,
            label: REPORT_TASK_LABELS[key],
          });
        }
      } else {
        totals.notApplicable += 1;
        notApplicableCount += 1;
      }
    });

    days.push({
      dateKey,
      weekday,
      shortLabel,
      checks,
      opening: checks.opening === CHECK_STATUS.COMPLETE,
      closing: checks.closing === CHECK_STATUS.COMPLETE,
      fridge: checks.fridge === CHECK_STATUS.COMPLETE,
      delivery: checks.delivery === CHECK_STATUS.COMPLETE,
      cookingReheating: checks.cookingReheating === CHECK_STATUS.COMPLETE,
      overdue,
      dueToday,
      missed: overdue,
      fullyComplete: overdue.length === 0 && dueToday.length === 0,
    });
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
    completedUnits: completedCount,
    totalUnits: dueCount,
    scorePercent,
    categories,
    overdueItems,
    dueTodayItems,
    missedSummaries: days.filter((d) => d.overdue.length > 0),
  };
}

export function compareWeeklyScores(currentScore, previousScore) {
  if (currentScore == null || previousScore == null) return null;
  return Math.round(currentScore) - Math.round(previousScore);
}
