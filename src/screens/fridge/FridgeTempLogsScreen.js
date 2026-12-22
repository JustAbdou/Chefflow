import React, { useEffect, useState, useCallback, useRef, useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons, Feather } from "@expo/vector-icons";
import { getDocs, addDoc, query, where, serverTimestamp, doc, updateDoc, Timestamp } from "firebase/firestore";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useRestaurant } from "../../contexts/RestaurantContext";
import { getRestaurantCollection, getRestaurantDoc } from "../../utils/firestoreHelpers";
import { fetchFridgesFromFridgesCollection, fetchFridgeListFromFridgelogs } from "../../utils/fridgeHelpers";
import { auth } from "../../../firebase";
import DateTimePickerModal from "react-native-modal-datetime-picker";
import { 
  getCachedFridgeLogs, 
  cacheFridgeLogsOffline,
  addFridgeLogOffline,
  offlineCapableUpdate,
} from "../../utils/offlineSync";
import { addNetworkListener, getNetworkStatus } from '../../utils/networkMonitor';

import { Colors } from "../../constants/Colors";
import { Typography } from "../../constants/Typography";
import { Spacing } from "../../constants/Spacing";
import { getAndroidTitleMargin } from "../../utils/responsive";
import useNavigationBar from "../../hooks/useNavigationBar";
import { useFocusEffect } from "@react-navigation/native";
import ChecklistProgress from "../../components/checklist/ChecklistProgress";

function fridgeDayKey(date) {
  const day = date instanceof Date ? date : new Date(date);
  const month = String(day.getMonth() + 1).padStart(2, "0");
  const dateNum = String(day.getDate()).padStart(2, "0");
  return `${day.getFullYear()}-${month}-${dateNum}`;
}

function fridgeDayCacheKey(restaurantId, date) {
  return `fridge_day_${restaurantId}_${fridgeDayKey(date)}`;
}

function fridgeRosterCacheKey(restaurantId) {
  return `fridge_roster_${restaurantId}`;
}

function dayBounds(date) {
  const startOfDay = new Date(date);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(date);
  endOfDay.setHours(23, 59, 59, 999);
  return { startOfDay, endOfDay };
}

async function readFridgeDayCache(restaurantId, date) {
  try {
    const raw = await AsyncStorage.getItem(fridgeDayCacheKey(restaurantId, date));
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    console.warn("Fridge day cache read failed:", error);
    return null;
  }
}

async function writeFridgeDayCache(restaurantId, date, logs) {
  try {
    await AsyncStorage.setItem(fridgeDayCacheKey(restaurantId, date), JSON.stringify(logs));
  } catch (error) {
    console.warn("Fridge day cache write failed:", error);
  }
}

async function readFridgeRosterCache(restaurantId) {
  try {
    const raw = await AsyncStorage.getItem(fridgeRosterCacheKey(restaurantId));
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    console.warn("Fridge roster cache read failed:", error);
    return null;
  }
}

async function writeFridgeRosterCache(restaurantId, roster) {
  try {
    await AsyncStorage.setItem(fridgeRosterCacheKey(restaurantId), JSON.stringify(roster));
  } catch (error) {
    console.warn("Fridge roster cache write failed:", error);
  }
}

function toRosterEntry(fridge) {
  return {
    id: fridge.id,
    fridgeName: fridge.fridgeName,
    fridgeId: fridge.fridgeId || fridge.id,
    fridgeType: fridge.fridgeType || "fridge",
  };
}

function blankLogFromFridge(fridge) {
  return {
    id: fridge.id,
    fridgeName: fridge.fridgeName,
    fridgeId: fridge.fridgeId || fridge.id,
    fridgeType: fridge.fridgeType || "fridge",
    temperatureAM: "",
    temperaturePM: "",
    createdAt: null,
    done: false,
    isNew: true,
  };
}

function mergeRosterWithDayLogs(roster, dayDocs) {
  const logsByFridgeName = new Map();
  dayDocs.forEach((docSnap) => {
    const data = docSnap.data();
    const fridgeName = data.fridgeName || data.name || "Unknown Fridge";
    const fridgeKey = fridgeName.toLowerCase();
    const hasData =
      (data.temperatureAM && String(data.temperatureAM).trim() !== "") ||
      (data.temperaturePM && String(data.temperaturePM).trim() !== "") ||
      data.done === true;
    const existing = logsByFridgeName.get(fridgeKey);
    if (!existing || (hasData && !existing.hasData)) {
      logsByFridgeName.set(fridgeKey, {
        id: docSnap.id,
        fridgeName,
        fridgeId: data.fridgeId || docSnap.id,
        fridgeType: data.fridgeType || "fridge",
        temperatureAM: data.temperatureAM || "",
        temperaturePM: data.temperaturePM || "",
        createdAt: data.createdAt,
        done: data.done || false,
        isNew: false,
        hasData,
      });
    }
  });

  const rows = roster.map((fridge) => {
    const key = (fridge.fridgeName || "").toLowerCase();
    const logForDate = logsByFridgeName.get(key);
    if (logForDate) {
      logsByFridgeName.delete(key);
      const { hasData, ...log } = logForDate;
      return log;
    }
    return blankLogFromFridge(fridge);
  });

  logsByFridgeName.forEach((log) => {
    const { hasData, ...row } = log;
    rows.push(row);
  });

  rows.sort((a, b) => (a.fridgeName || "").toLowerCase().localeCompare((b.fridgeName || "").toLowerCase()));
  return rows;
}

async function queryFridgeLogsForDay(restaurantId, date) {
  const { startOfDay, endOfDay } = dayBounds(date);
  const logsQuery = query(
    getRestaurantCollection(restaurantId, "fridgelogs"),
    where("createdAt", ">=", Timestamp.fromDate(startOfDay)),
    where("createdAt", "<=", Timestamp.fromDate(endOfDay))
  );
  return getDocs(logsQuery);
}

export default function FridgeTempLogsScreen({ navigation }) {
  const { restaurantId } = useRestaurant();
  const { width: screenWidth } = useWindowDimensions();
  const compactRow = screenWidth < 360;
  const inputWidth = Math.round(Math.min(76, Math.max(64, screenWidth * 0.18)));
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tempInputs, setTempInputs] = useState({});
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [isLoadingFromCache, setIsLoadingFromCache] = useState(false);

  // Hide Android navigation bar
  const navigationBar = useNavigationBar();
  navigationBar.useHidden(); // Use hidden mode for complete immersion
  const [refreshing, setRefreshing] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);
  const isInitialFocus = useRef(true);
  const rosterRef = useRef(null);
  const rosterRestaurantRef = useRef(null);
  const rosterCompleteRef = useRef(false);
  const fetchGen = useRef(0);
  const logsRef = useRef([]);
  const inputsRef = useRef({});

  const publishRows = (rows, { preserveTyped = false } = {}) => {
    const previousByName = new Map();
    if (preserveTyped) {
      logsRef.current.forEach((row) => {
        previousByName.set((row.fridgeName || "").toLowerCase(), {
          am: inputsRef.current[`${row.id}_AM`],
          pm: inputsRef.current[`${row.id}_PM`],
        });
      });
    }
    const nextInputs = {};
    rows.forEach((log) => {
      const previous = previousByName.get((log.fridgeName || "").toLowerCase());
      nextInputs[`${log.id}_AM`] = previous && previous.am != null ? previous.am : (log.temperatureAM || "");
      nextInputs[`${log.id}_PM`] = previous && previous.pm != null ? previous.pm : (log.temperaturePM || "");
    });
    logsRef.current = rows;
    inputsRef.current = nextInputs;
    setLogs(rows);
    setTempInputs(nextInputs);
  };

  // Monitor network status
  useEffect(() => {
    if (!restaurantId) return;

    // Set initial network status
    setIsOffline(!getNetworkStatus());

    // Add network listener
    const removeNetworkListener = addNetworkListener((isOnline) => {
      setIsOffline(!isOnline);
      console.log(`🌐 Fridge logs network status updated: ${isOnline ? 'Online' : 'Offline'}`);
    });

    return removeNetworkListener;
  }, [restaurantId]);

  // Fridge names match Manage Fridges. Temperatures are loaded for the selected day only.
  const fetchLogs = async ({ refreshRoster = false } = {}) => {
    if (!restaurantId) return;
    const gen = ++fetchGen.current;
    const requestedDate = selectedDate;
    const requestedRestaurantId = restaurantId;

    try {
      const cachedLogs = await readFridgeDayCache(requestedRestaurantId, requestedDate);
      if (gen !== fetchGen.current) return;
      if (cachedLogs && cachedLogs.length > 0) {
        setIsLoadingFromCache(true);
        publishRows(cachedLogs);
        setLoading(false);
        setIsLoadingFromCache(false);
      }

      if (isOffline) {
        if (!cachedLogs || cachedLogs.length === 0) {
          const fallback = await getCachedFridgeLogs();
          if (gen !== fetchGen.current) return;
          if (fallback && fallback.length > 0) publishRows(fallback);
        }
        return;
      }

      let roster = null;
      let rosterIsComplete = false;
      if (rosterRef.current && rosterRestaurantRef.current === requestedRestaurantId && rosterCompleteRef.current) {
        roster = rosterRef.current;
        rosterIsComplete = true;
      } else {
        const cachedRoster = await readFridgeRosterCache(requestedRestaurantId);
        if (gen !== fetchGen.current) return;
        if (cachedRoster && cachedRoster.length > 0) {
          roster = cachedRoster;
          rosterRef.current = cachedRoster;
          rosterRestaurantRef.current = requestedRestaurantId;
          rosterCompleteRef.current = true;
          rosterIsComplete = true;
        }
      }

      if (!roster) {
        roster = await fetchFridgesFromFridgesCollection(requestedRestaurantId);
        if (gen !== fetchGen.current) return;
      }

      if ((!cachedLogs || cachedLogs.length === 0) && roster.length > 0) {
        publishRows(roster.map(blankLogFromFridge));
        setLoading(false);
      }

      const daySnapshot = await queryFridgeLogsForDay(requestedRestaurantId, requestedDate);
      if (gen !== fetchGen.current) return;

      const rows = mergeRosterWithDayLogs(roster, daySnapshot.docs);
      publishRows(rows);
      await writeFridgeDayCache(requestedRestaurantId, requestedDate, rows);
      await cacheFridgeLogsOffline(rows);

      if (!rosterIsComplete || refreshRoster) {
        const dayDocs = daySnapshot.docs;
        const scanGen = gen;
        void (async () => {
          try {
            const fullList = await fetchFridgeListFromFridgelogs(requestedRestaurantId, null);
            if (scanGen !== fetchGen.current) return;
            const normalized = fullList.map(toRosterEntry);
            rosterRef.current = normalized;
            rosterRestaurantRef.current = requestedRestaurantId;
            rosterCompleteRef.current = true;
            await writeFridgeRosterCache(requestedRestaurantId, normalized);
            const completed = mergeRosterWithDayLogs(normalized, dayDocs);
            publishRows(completed, { preserveTyped: true });
            await writeFridgeDayCache(requestedRestaurantId, requestedDate, completed);
            await cacheFridgeLogsOffline(completed);
          } catch (scanError) {
            console.warn("Fridge roster refresh failed:", scanError);
          }
        })();
      }
    } catch (error) {
      console.error("❌ Error fetching fridge logs:", error);
      if (gen !== fetchGen.current) return;
      const cachedLogs = await readFridgeDayCache(requestedRestaurantId, requestedDate);
      if (cachedLogs && cachedLogs.length > 0) {
        publishRows(cachedLogs);
      } else {
        const fallback = await getCachedFridgeLogs();
        if (fallback && fallback.length > 0) publishRows(fallback);
        else setLogs([]);
      }
    }
  };

  useEffect(() => {
    let active = true;
    isInitialFocus.current = true;
    const loadInitialData = async () => {
      const cachedLogs = await readFridgeDayCache(restaurantId, selectedDate);
      if (!active) return;
      if (!cachedLogs || cachedLogs.length === 0) {
        setLoading(true);
      }
      await fetchLogs();
      if (active) setLoading(false);
    };

    if (restaurantId) loadInitialData();
    return () => {
      active = false;
    };
  }, [restaurantId, selectedDate]);

  useFocusEffect(
    useCallback(() => {
      if (!restaurantId) return;
      if (isInitialFocus.current) {
        isInitialFocus.current = false;
        return;
      }
      fetchLogs({ refreshRoster: true });
    }, [restaurantId, selectedDate])
  );

  // Handle pull-to-refresh
  const handleRefresh = async () => {
    setRefreshing(true);
    rosterCompleteRef.current = false;
    await fetchLogs({ refreshRoster: true });
    setRefreshing(false);
  };

  // Helper to check if fridge has been logged
  const isLogged = (log) => {
    return (log.temperatureAM && log.temperatureAM.trim() !== '') || 
           (log.temperaturePM && log.temperaturePM.trim() !== '') ||
           log.done === true;
  };

  const getPeriodStatus = (log, period) => {
    const key = period === 'AM' ? 'temperatureAM' : 'temperaturePM';
    const savedValue = (log[key] || '').toString().trim();
    const inputValue = (tempInputs[`${log.id}_${period}`] || '').toString().trim();

    const hasSavedValue = savedValue !== '';
    const hasUnsavedInput = inputValue !== '' && inputValue !== savedValue;

    if (hasSavedValue) {
      return {
        text: `${period} logged`,
        color: '#059669',
        icon: 'checkmark-circle',
      };
    }

    if (hasUnsavedInput) {
      return {
        text: `${period} pending`,
        color: '#dc2626',
        icon: 'alert-circle',
      };
    }

    return {
      text: `${period} pending`,
      color: '#6b7280',
      icon: 'time-outline',
    };
  };

  // Handle temperature input change with automatic negative sign for freezers
  const handleTempInputChange = (logId, period, value) => {
    const key = `${logId}_${period}`;

    // Find the fridge type for this log
    const fridgeLog = logs.find(log => log.id === logId);
    const fridgeType = fridgeLog?.fridgeType || 'fridge';

    // Debug logging
    console.log(`🌡️ Temperature input for ${logId} (${period}): value="${value}", fridgeType="${fridgeType}"`);

    // Process the input value
    let processedValue = value;

    if (fridgeType === 'freezer') {
      // For freezers, ensure the value is always negative
      // Remove any existing negative signs first
      processedValue = value.replace(/^-+/, '');

      // Only add negative sign if there's actual numeric content
      if (processedValue && processedValue.trim() !== '' && !isNaN(parseFloat(processedValue))) {
        processedValue = '-' + processedValue;
        console.log(`❄️ Freezer temp processed: "${value}" → "${processedValue}"`);
      } else if (processedValue && processedValue.trim() !== '') {
        // If user is still typing (like just "." or partial number), add the negative sign
        processedValue = '-' + processedValue;
        console.log(`❄️ Freezer temp (partial): "${value}" → "${processedValue}"`);
      }
    }

    setTempInputs(prev => ({
      ...prev,
      [key]: processedValue
    }));
  };

  /** Calendar bounds for the selected logging day */
  const getSelectedDayBounds = () => {
    const startOfDay = new Date(selectedDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(selectedDate);
    endOfDay.setHours(23, 59, 59, 999);
    return { startOfDay, endOfDay };
  };

  /**
   * Find a fridgelogs document for the same fridge name on the selected calendar day.
   * Matches existing single-save behavior (same fridge + same day => update).
   */
  const findExistingLogForFridgeAndDate = (allDocs, fridgeName, startOfDay, endOfDay) => {
    for (const docSnap of allDocs) {
      const data = docSnap.data();
      const logDate = data.createdAt;
      if (data.fridgeName !== fridgeName || !logDate) continue;
      try {
        let logDateTime;
        if (typeof logDate.toDate === "function") logDateTime = logDate.toDate();
        else if (logDate instanceof Date) logDateTime = logDate;
        else if (logDate && typeof logDate.seconds === "number")
          logDateTime = new Date(logDate.seconds * 1000);
        else logDateTime = new Date(logDate);
        if (
          !isNaN(logDateTime.getTime()) &&
          logDateTime >= startOfDay &&
          logDateTime <= endOfDay
        ) {
          return { docSnap, data };
        }
      } catch (e) {
        console.warn("Error parsing date for existing log:", docSnap.id, e);
      }
    }
    return null;
  };

  /** Merge inputs with stored row values; skip row if nothing to persist */
  const mergeFridgeTemps = (fridgeDoc, amRaw, pmRaw) => {
    const existingAM = (fridgeDoc.temperatureAM || "").toString().trim();
    const existingPM = (fridgeDoc.temperaturePM || "").toString().trim();
    const am = (amRaw || "").toString().trim();
    const pm = (pmRaw || "").toString().trim();
    const finalAM = am !== "" ? am : existingAM;
    const finalPM = pm !== "" ? pm : existingPM;
    if (finalAM === "" && finalPM === "") return null;
    return { finalAM, finalPM, existingAM, existingPM };
  };

  const validateTempField = (label, value) => {
    if (!value || value.trim() === "") return null;
    const n = parseFloat(value);
    if (isNaN(n)) return `${label} (“${value}”) is not a valid number`;
    return null;
  };

  /** Build Firestore payload for one fridge (shared shape with previous saveCompleteLog) */
  const buildSavePayload = (fridgeDoc, finalAM, finalPM) => ({
    fridgeName: fridgeDoc.fridgeName,
    fridgeId: fridgeDoc.fridgeId,
    fridgeType: fridgeDoc.fridgeType || "fridge",
    done: true,
    createdAt: Timestamp.fromDate(selectedDate),
    temperatureAM: finalAM,
    temperaturePM: finalPM,
    loggedBy: {
      userId: auth.currentUser.uid,
      email: auth.currentUser.email,
    },
  });

  /**
   * Save all visible fridge rows in one action. Skips rows with no AM/PM to save.
   * Invalid numeric fields are reported without failing the whole batch for other fridges—
   * we collect errors and only persist valid rows; if any errors, user is alerted.
   */
  const saveAllFridgeLogs = async () => {
    if (!restaurantId || !auth.currentUser) {
      console.warn("Cannot save: missing restaurant or sign-in.");
      return;
    }
    if (filteredLogs.length === 0) return;

    const { startOfDay, endOfDay } = getSelectedDayBounds();
    const validationErrors = [];
    const pending = [];

    for (const fridgeDoc of filteredLogs) {
      const amRaw = tempInputs[`${fridgeDoc.id}_AM`];
      const pmRaw = tempInputs[`${fridgeDoc.id}_PM`];
      const merged = mergeFridgeTemps(fridgeDoc, amRaw, pmRaw);
      if (!merged) continue;

      const errAM = validateTempField(`${fridgeDoc.fridgeName} AM`, merged.finalAM);
      const errPM = validateTempField(`${fridgeDoc.fridgeName} PM`, merged.finalPM);
      if (errAM) validationErrors.push(errAM);
      if (errPM) validationErrors.push(errPM);
      if (errAM || errPM) continue;

      pending.push({
        fridgeDoc,
        finalAM: merged.finalAM,
        finalPM: merged.finalPM,
      });
    }

    if (validationErrors.length > 0) {
      console.warn("Save all: fix temperature values:", validationErrors);
      return;
    }

    if (pending.length === 0) {
      return;
    }

    setBulkSaving(true);
    try {
      if (isOffline) {
        const fridgeLogsCollection = getRestaurantCollection(restaurantId, "fridgelogs");
        let allDocs = [];
        try {
          const snap = await queryFridgeLogsForDay(restaurantId, selectedDate);
          allDocs = snap.docs;
        } catch (_) {
          allDocs = [];
        }

        const cachedAsDocs = (await getCachedFridgeLogs()).map((row) => ({
          id: row.id,
          data: () => row,
        }));

        const docList = allDocs.length ? allDocs : cachedAsDocs;
        let updatedLogs = logs.map((log) => ({ ...log }));

        for (const { fridgeDoc, finalAM, finalPM } of pending) {
          const base = buildSavePayload(fridgeDoc, finalAM, finalPM);
          const payload = { ...base, recordedAt: serverTimestamp() };
          const match = findExistingLogForFridgeAndDate(
            docList,
            fridgeDoc.fridgeName,
            startOfDay,
            endOfDay
          );

          if (match && !String(match.docSnap.id).startsWith("offline_")) {
            await offlineCapableUpdate(
              restaurantId,
              "fridgelogs",
              match.docSnap.id,
              payload,
              false
            );
          } else {
            await addFridgeLogOffline(restaurantId, payload);
          }

          const idx = updatedLogs.findIndex(
            (l) =>
              l.fridgeName === fridgeDoc.fridgeName ||
              l.id === fridgeDoc.id
          );
          if (idx >= 0) {
            updatedLogs[idx] = {
              ...updatedLogs[idx],
              temperatureAM: finalAM,
              temperaturePM: finalPM,
              done: true,
              isOffline: true,
            };
          }
        }

        setLogs(updatedLogs);
        await writeFridgeDayCache(restaurantId, selectedDate, updatedLogs);
        await cacheFridgeLogsOffline(updatedLogs);
      } else {
        const fridgeLogsCollection = getRestaurantCollection(restaurantId, "fridgelogs");
        const allLogsSnapshot = await queryFridgeLogsForDay(restaurantId, selectedDate);

        for (const { fridgeDoc, finalAM, finalPM } of pending) {
          const base = buildSavePayload(fridgeDoc, finalAM, finalPM);
          const match = findExistingLogForFridgeAndDate(
            allLogsSnapshot.docs,
            fridgeDoc.fridgeName,
            startOfDay,
            endOfDay
          );

          if (match) {
            await updateDoc(doc(fridgeLogsCollection, match.docSnap.id), {
              ...base,
              temperatureAM: finalAM,
              temperaturePM: finalPM,
              recordedAt: serverTimestamp(),
            });
          } else {
            await addDoc(fridgeLogsCollection, {
              ...base,
              recordedAt: serverTimestamp(),
            });
          }
        }
        await fetchLogs();
      }
    } catch (error) {
      console.error("❌ Bulk save error:", error);
    } finally {
      setBulkSaving(false);
    }
  };

  // Filter logs - show all logs for now
  const filteredLogs = logs;
  const fridgeProgress = useMemo(() => {
    const total = filteredLogs.length * 2;
    const done = filteredLogs.reduce((count, log) => {
      const amSaved = String(log.temperatureAM || "").trim() !== "";
      const pmSaved = String(log.temperaturePM || "").trim() !== "";
      return count + (amSaved ? 1 : 0) + (pmSaved ? 1 : 0);
    }, 0);
    return { done, total };
  }, [filteredLogs]);

  // Format the selected date
  const formatSelectedDate = (date) => {
    const dayName = date.toLocaleDateString(undefined, { weekday: "long" });
    const monthName = date.toLocaleDateString(undefined, { month: "long" });
    const dayNum = date.getDate();
    return `${dayName}, ${monthName} ${dayNum}`;
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
      <ScrollView 
        style={styles.flex}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }
      >


        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()} activeOpacity={0.7}>
            <Text style={styles.backArrow}>‹</Text>
          </TouchableOpacity>
          <View style={styles.headerContent}>
            <View style={styles.titleRow}>
              <Text style={styles.title}>Fridge Temperature</Text>
              {isOffline && (
                <View style={styles.offlineIndicator}>
                  <Ionicons name="cloud-offline-outline" size={16} color="#dc2626" />
                  <Text style={styles.offlineText}>Offline</Text>
                </View>
              )}
            </View>
            <Text style={styles.subtitle}>Daily Temperature Logs</Text>
          </View>
        </View>

        {!loading || filteredLogs.length > 0 ? (
          <ChecklistProgress
            done={fridgeProgress.done}
            total={fridgeProgress.total}
            emptyText="No fridges configured"
          />
        ) : null}

        {/* Date Selector */}
        <TouchableOpacity style={styles.dateSelector} onPress={() => setShowDatePicker(true)}>
          <View style={styles.dateLeft}>
            <Ionicons name="calendar-outline" size={24} color="#2563eb" />
            <View style={styles.dateInfo}>
              <Text style={styles.dateLabel}>Selected Date</Text>
              <Text style={styles.dateValue}>{formatSelectedDate(selectedDate)}</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={20} color="#6B7280" />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.manageBtn}
          onPress={() => navigation.navigate("ManageFridges")}
          activeOpacity={0.85}
        >
          <Ionicons name="settings-outline" size={22} color={Colors.primary} />
          <Text style={styles.manageBtnText}>Manage Fridges</Text>
          <Ionicons name="chevron-forward" size={20} color={Colors.gray400} style={{ marginLeft: "auto" }} />
        </TouchableOpacity>

        {/* Logs */}
        <View style={styles.logsContainer}>
          {loading ? (
            <ActivityIndicator size="large" style={{ marginTop: 40 }} />
          ) : (
            filteredLogs.length === 0 ? (
              <View style={styles.emptyState}>
                <Ionicons name="thermometer-outline" size={48} color="#CBD5E1" />
                <Text style={styles.emptyText}>No fridges configured</Text>
                <Text style={styles.emptySubtext}>Configure fridges in restaurant settings to start logging temperatures</Text>
              </View>
            ) : (
              filteredLogs.map((log) => (
                <View key={log.id} style={styles.logCard}>
                  {compactRow ? null : (
                    <View style={styles.logIcon}>
                      <Ionicons
                        name={log.fridgeType === "freezer" ? "snow" : "thermometer"}
                        size={16}
                        color={Colors.activeBlue}
                      />
                    </View>
                  )}
                  <Text style={styles.logName} numberOfLines={1}>
                    {log.fridgeName || log.id}
                  </Text>
                  <View style={styles.tempFields}>
                    {["AM", "PM"].map((period) => {
                      const inputKey = `${log.id}_${period}`;
                      const status = getPeriodStatus(log, period);
                      const saved = status.text.endsWith("logged");
                      const value = tempInputs[inputKey] || "";
                      return (
                        <View key={period} style={styles.tempSlot}>
                          <Text style={[styles.tempFieldLabel, saved && styles.tempFieldLabelSaved]}>
                            {period}
                          </Text>
                          <View
                            style={[
                              styles.tempField,
                              { width: inputWidth },
                              saved && styles.tempFieldSaved,
                              !saved && value.trim() !== "" && styles.tempFieldDraft,
                            ]}
                          >
                            <TextInput
                              style={styles.tempInput}
                              value={value}
                              onChangeText={(next) => handleTempInputChange(log.id, period, next)}
                              placeholder="--"
                              placeholderTextColor={Colors.gray400}
                              keyboardType="decimal-pad"
                              maxLength={6}
                              textAlignVertical="center"
                            />
                            <Text style={styles.tempUnit}>°</Text>
                          </View>
                        </View>
                      );
                    })}
                  </View>
                </View>
              ))
            )
          )}
        </View>
      </ScrollView>

      {!loading && filteredLogs.length > 0 && (
        <View style={styles.saveAllSection}>
          <TouchableOpacity
            style={[
              styles.saveAllButton,
              bulkSaving && styles.saveAllButtonDisabled,
            ]}
            onPress={saveAllFridgeLogs}
            disabled={bulkSaving}
            activeOpacity={0.85}
          >
            {bulkSaving ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <>
                <Ionicons name="save-outline" size={22} color="#fff" />
                <Text style={styles.saveAllButtonText}>Save all</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      )}
      </KeyboardAvoidingView>

      {/* Date Picker Modal */}
      <DateTimePickerModal
        isVisible={showDatePicker}
        mode="date"
        date={selectedDate}
        onConfirm={(date) => {
          setSelectedDate(date);
          setShowDatePicker(false);
        }}
        onCancel={() => setShowDatePicker(false)}
        maximumDate={new Date()}
        themeVariant="light"
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#fff",
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: Spacing.md,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
    paddingBottom: Spacing.md,
  },
  backButton: {
    padding: Spacing.xs,
    marginRight: Spacing.md,
  },
  backArrow: {
    fontSize: 32,
    color: Colors.textPrimary,
    fontWeight: "300",
  },
  headerContent: {
    flex: 1,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 2,
  },
  title: {
    fontSize: 24,
    fontFamily: Typography.fontBold,
    color: Colors.textPrimary,
    flex: 1,
  },
  offlineIndicator: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fef2f2",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#fca5a5",
  },
  offlineText: {
    fontSize: 12,
    fontFamily: Typography.fontMedium,
    color: "#dc2626",
    marginLeft: 4,
  },
  subtitle: {
    fontSize: 16,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
  },
  dateSelector: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginHorizontal: Spacing.lg,
    marginTop: Spacing.md,
    marginBottom: Spacing.md,
    padding: Spacing.md,
    backgroundColor: "#f8fafc",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  dateLeft: {
    flexDirection: "row",
    alignItems: "center",
  },
  dateInfo: {
    marginLeft: Spacing.md,
  },
  dateLabel: {
    fontSize: 14,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    marginBottom: 2,
  },
  dateValue: {
    fontSize: 16,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
  },
  manageBtn: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: Spacing.lg,
    paddingVertical: 14,
    paddingHorizontal: Spacing.md,
    backgroundColor: "#f8fafc",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    marginBottom: Spacing.md,
    gap: 10,
  },
  manageBtnText: { fontFamily: Typography.fontBold, fontSize: 16, color: Colors.textPrimary },
  logsContainer: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.sm,
  },
  logCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: Colors.white,
    borderRadius: 12,
    marginBottom: Spacing.sm,
    borderWidth: 1,
    borderColor: Colors.border,
    paddingVertical: 10,
    paddingHorizontal: 10,
    gap: 8,
  },
  logIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#eff6ff",
    alignItems: "center",
    justifyContent: "center",
  },
  logName: {
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
    fontSize: Typography.sm,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
  },
  tempFields: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    gap: 10,
  },
  tempSlot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  tempField: {
    height: 40,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: Colors.gray50,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.border,
    paddingLeft: 8,
    paddingRight: 6,
  },
  tempFieldSaved: {
    backgroundColor: "#f0fdf4",
    borderColor: "#86efac",
  },
  tempFieldDraft: {
    backgroundColor: "#eff6ff",
    borderColor: "#93c5fd",
  },
  tempFieldLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: Typography.fontSemiBold,
    color: Colors.gray500,
  },
  tempFieldLabelSaved: {
    color: "#059669",
  },
  tempInput: {
    flex: 1,
    height: 40,
    fontSize: 16,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    textAlign: "center",
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  tempUnit: {
    fontSize: 13,
    fontFamily: Typography.fontMedium,
    color: Colors.textSecondary,
    marginLeft: 1,
  },
  saveAllSection: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.md,
    paddingBottom: Spacing.xl,
    marginTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
    backgroundColor: "#f8fafc",
  },
  saveAllButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.primary,
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 20,
    minHeight: 52,
  },
  saveAllButtonDisabled: {
    opacity: 0.7,
  },
  saveAllButtonText: {
    fontSize: 17,
    fontFamily: Typography.fontSemiBold,
    color: "#fff",
    marginLeft: 10,
  },
  emptyState: {
    alignItems: "center",
    paddingVertical: 60,
  },
  emptyText: {
    fontSize: 18,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    marginTop: Spacing.md,
    marginBottom: Spacing.xs,
  },
  emptySubtext: {
    fontSize: 14,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    textAlign: "center",
    lineHeight: 20,
  },
});