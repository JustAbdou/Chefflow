/**
 * SFBB probe checks for caterers:
 * iced water −1°C to +1°C, boiling water 99°C to 101°C.
 * Both readings must pass for the calibration check to pass.
 */
import { doc, getDoc, getDocs, query, updateDoc, where, Timestamp } from "firebase/firestore";
import { auth, db } from "../../firebase";
import { getRestaurantCollection, getRestaurantDoc } from "./firestoreHelpers";

export const ICED_WATER_MIN = -1;
export const ICED_WATER_MAX = 1;
export const BOILING_WATER_MIN = 99;
export const BOILING_WATER_MAX = 101;

export const FAILED_CALIBRATION_ADVICE =
  "Remove this thermometer from use and arrange replacement or recalibration.";

export function parseTemperature(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : parseFloat(String(value).trim());
  return Number.isFinite(parsed) ? parsed : null;
}

export function isIcedWaterPass(value) {
  const temp = parseTemperature(value);
  return temp !== null && temp >= ICED_WATER_MIN && temp <= ICED_WATER_MAX;
}

export function isBoilingWaterPass(value) {
  const temp = parseTemperature(value);
  return temp !== null && temp >= BOILING_WATER_MIN && temp <= BOILING_WATER_MAX;
}

export function evaluateCalibration(icedWaterTemp, boilingWaterTemp) {
  const iced = parseTemperature(icedWaterTemp);
  const boiling = parseTemperature(boilingWaterTemp);
  const icedPass = iced === null ? null : isIcedWaterPass(iced);
  const boilingPass = boiling === null ? null : isBoilingWaterPass(boiling);
  const ready = iced !== null && boiling !== null;

  return {
    ready,
    icedPass,
    boilingPass,
    passed: ready ? icedPass && boilingPass : null,
  };
}

export function isLegacyCalibrationLog(log) {
  if (!log) return false;
  return log.icedWaterTemp == null && log.boilingWaterTemp == null;
}

export function calibrationResultLabel(log) {
  if (!log) return "";
  if (isLegacyCalibrationLog(log)) return "Legacy record";
  if (log.passed === true || log.result === "pass") return "Pass";
  if (log.passed === false || log.result === "fail") return "Fail";
  const evaluation = evaluateCalibration(log.icedWaterTemp, log.boilingWaterTemp);
  if (!evaluation.ready) return "";
  return evaluation.passed ? "Pass" : "Fail";
}

export function hasRecordedCorrectiveAction(log) {
  return Boolean(String(log?.correctiveAction || "").trim());
}

export function calibrationCardStatusLabel(log) {
  if (!log) return "";
  if (isLegacyCalibrationLog(log)) return "Legacy";
  const result = calibrationResultLabel(log);
  if (result === "Fail" && hasRecordedCorrectiveAction(log)) return "";
  return result;
}

export function staffNameFromLog(log) {
  const createdBy = log?.createdBy;
  if (!createdBy) return "";
  if (typeof createdBy === "string") return createdBy;
  return createdBy.name || createdBy.email || "";
}

export function timestampForSelectedDate(selectedDate) {
  const now = new Date();
  const stamp = new Date(selectedDate);
  stamp.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
  return stamp;
}

export function normalizeRole(role) {
  return String(role || "").trim().toLowerCase();
}

export function isManagerRole(role) {
  const normalized = normalizeRole(role);
  return normalized === "manager" || normalized === "admin";
}

export async function fetchCurrentUserCalibrationProfile() {
  const user = auth.currentUser;
  if (!user) {
    return { name: "", email: "", role: "", isManager: false };
  }

  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    const data = snap.exists() ? snap.data() : {};
    const name =
      data.fullName ||
      data.name ||
      user.displayName ||
      user.email?.split("@")[0] ||
      "";
    const role = data.role || "";
    return {
      name,
      email: user.email || data.email || "",
      role,
      isManager: isManagerRole(role),
    };
  } catch (error) {
    console.warn("Could not load calibration user profile:", error?.message || error);
    return {
      name: user.displayName || user.email?.split("@")[0] || "",
      email: user.email || "",
      role: "",
      isManager: false,
    };
  }
}

export function sortLogsNewestFirst(logs) {
  return [...logs].sort((a, b) => {
    const aTime = a.createdAt?.toDate?.() || (a.createdAt instanceof Date ? a.createdAt : new Date(0));
    const bTime = b.createdAt?.toDate?.() || (b.createdAt instanceof Date ? b.createdAt : new Date(0));
    return bTime - aTime;
  });
}

export function findThermometerForLog(log, thermometers = []) {
  if (!log) return null;
  return (
    thermometers.find((item) => {
      if (log.thermometerDocId && item.id === log.thermometerDocId) return true;
      if (item.thermometerId && item.thermometerId === log.thermometerId) return true;
      return Array.isArray(item.previousIds) && item.previousIds.includes(log.thermometerId);
    }) || null
  );
}

export async function fetchCalibrationLogsForThermometer(
  restaurantId,
  { thermometerDocId = null, thermometerId = "", previousIds = [] } = {}
) {
  if (!restaurantId) return [];

  const collectionRef = getRestaurantCollection(restaurantId, "thermometerCalibrationLogs");
  const queries = [];
  if (thermometerDocId) {
    queries.push(getDocs(query(collectionRef, where("thermometerDocId", "==", thermometerDocId))));
  }

  const idsToMatch = [...new Set([thermometerId, ...previousIds].filter(Boolean))];
  idsToMatch.forEach((id) => {
    queries.push(getDocs(query(collectionRef, where("thermometerId", "==", id))));
  });

  if (queries.length === 0) return [];

  const snapshots = await Promise.all(queries);
  const byId = new Map();
  snapshots.forEach((snap) => {
    snap.docs.forEach((docSnap) => {
      byId.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
    });
  });
  return sortLogsNewestFirst([...byId.values()]);
}

export function calibrationStatusFromLog(log) {
  if (!log) {
    return { result: null, passed: null, label: "Not checked" };
  }
  if (isLegacyCalibrationLog(log)) {
    return { result: "legacy", passed: null, label: "Legacy record" };
  }

  const evaluation = evaluateCalibration(log.icedWaterTemp, log.boilingWaterTemp);
  const passed =
    evaluation.ready ? evaluation.passed : log.passed === true || log.result === "pass";
  return {
    result: passed ? "pass" : "fail",
    passed,
    label: passed ? "Pass" : "Fail",
  };
}

export function thermometerCalibrationStatusLabel(thermometer) {
  if (!thermometer) return "Not checked";
  if (thermometer.lastCalibrationResult === "pass") return "Pass";
  if (thermometer.lastCalibrationResult === "fail") return "Fail";
  if (thermometer.lastCalibrationResult === "legacy") return "Legacy record";
  return "Not checked";
}

export async function syncThermometerCalibrationStatus(restaurantId, thermometer) {
  if (!restaurantId || !thermometer?.id) return null;

  const logs = await fetchCalibrationLogsForThermometer(restaurantId, {
    thermometerDocId: thermometer.id,
    thermometerId: thermometer.thermometerId,
    previousIds: thermometer.previousIds || [],
  });
  const latest = logs[0] || null;
  const status = calibrationStatusFromLog(latest);

  await updateDoc(getRestaurantDoc(restaurantId, "thermometers", thermometer.id), {
    lastCalibrationAt: latest?.createdAt || null,
    lastCalibrationResult: status.result,
    lastCalibrationPassed: status.passed,
    lastCalibrationLogId: latest?.id || null,
    updatedAt: Timestamp.now(),
  });

  return status;
}

export async function syncCalibrationStatusForLog(restaurantId, log, thermometers = []) {
  const thermometer = findThermometerForLog(log, thermometers);
  if (!thermometer) return null;
  return syncThermometerCalibrationStatus(restaurantId, thermometer);
}
