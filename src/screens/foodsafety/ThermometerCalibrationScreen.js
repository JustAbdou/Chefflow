import React, { useCallback, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  Alert,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { getDocs, addDoc, updateDoc, deleteDoc, Timestamp, query, orderBy, where } from "firebase/firestore";
import DateTimePickerModal from "react-native-modal-datetime-picker";
import { useFocusEffect } from "@react-navigation/native";
import { useRestaurant } from "../../contexts/RestaurantContext";
import { getRestaurantCollection, getRestaurantDoc } from "../../utils/firestoreHelpers";
import { auth } from "../../../firebase";
import CalibrationCheckModal from "./CalibrationCheckModal";

import { Colors } from "../../constants/Colors";
import { Typography } from "../../constants/Typography";
import { Spacing } from "../../constants/Spacing";
import { getAndroidTitleMargin } from "../../utils/responsive";
import useNavigationBar from "../../hooks/useNavigationBar";
import {
  FAILED_CALIBRATION_ADVICE,
  calibrationCardStatusLabel,
  evaluateCalibration,
  fetchCurrentUserCalibrationProfile,
  findThermometerForLog,
  isLegacyCalibrationLog,
  parseTemperature,
  staffNameFromLog,
  syncThermometerCalibrationStatus,
  timestampForSelectedDate,
} from "../../utils/thermometerCalibrationHelpers";

export default function ThermometerCalibrationScreen({ navigation }) {
  const { restaurantId } = useRestaurant();
  const [logs, setLogs] = useState([]);
  const [thermometers, setThermometers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [profile, setProfile] = useState({ name: "", email: "", isManager: false });

  const [editingLog, setEditingLog] = useState(null);
  const [selectedThermometer, setSelectedThermometer] = useState(null);
  const [icedWaterTemp, setIcedWaterTemp] = useState("");
  const [boilingWaterTemp, setBoilingWaterTemp] = useState("");
  const [correctiveAction, setCorrectiveAction] = useState("");

  const navigationBar = useNavigationBar();
  navigationBar.useHidden();

  const activeThermometers = thermometers.filter((item) => item.active !== false);
  const formThermometers = (() => {
    if (!editingLog || !selectedThermometer) return activeThermometers;
    const alreadyListed = activeThermometers.some(
      (item) =>
        item.id === selectedThermometer.id ||
        item.thermometerId === selectedThermometer.thermometerId
    );
    return alreadyListed ? activeThermometers : [selectedThermometer, ...activeThermometers];
  })();
  const evaluation = evaluateCalibration(icedWaterTemp, boilingWaterTemp);
  const failedCheck = evaluation.ready && evaluation.passed === false;
  const canSave =
    !!selectedThermometer &&
    evaluation.ready &&
    (!failedCheck || correctiveAction.trim().length > 0) &&
    !saving;

  const fetchLogs = useCallback(async () => {
    if (!restaurantId) return;

    const startOfDay = new Date(selectedDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(selectedDate);
    endOfDay.setHours(23, 59, 59, 999);

    const logsSnapshot = await getDocs(
      query(
        getRestaurantCollection(restaurantId, "thermometerCalibrationLogs"),
        where("createdAt", ">=", Timestamp.fromDate(startOfDay)),
        where("createdAt", "<=", Timestamp.fromDate(endOfDay)),
        orderBy("createdAt", "desc")
      )
    );

    const allLogs = logsSnapshot.docs.map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data(),
    }));
    setLogs(allLogs);
  }, [restaurantId, selectedDate]);

  const fetchThermometers = useCallback(async () => {
    if (!restaurantId) return [];
    const snap = await getDocs(
      query(getRestaurantCollection(restaurantId, "thermometers"), orderBy("thermometerId"))
    );
    const nextThermometers = snap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
    setThermometers(nextThermometers);
    return nextThermometers;
  }, [restaurantId]);

  const loadScreen = useCallback(async () => {
    if (!restaurantId) {
      setLoading(false);
      setRefreshing(false);
      return;
    }
    try {
      const [userProfile] = await Promise.all([
        fetchCurrentUserCalibrationProfile(),
        fetchLogs(),
        fetchThermometers(),
      ]);
      setProfile(userProfile);
    } catch (error) {
      console.error("Error loading thermometer calibration:", error);
      Alert.alert("Error", "Failed to load calibration logs");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [restaurantId, fetchLogs, fetchThermometers]);

  useFocusEffect(
    useCallback(() => {
      loadScreen();
    }, [loadScreen])
  );

  const onRefresh = () => {
    setRefreshing(true);
    loadScreen();
  };

  const resetForm = () => {
    setEditingLog(null);
    setSelectedThermometer(null);
    setIcedWaterTemp("");
    setBoilingWaterTemp("");
    setCorrectiveAction("");
  };

  const closeModal = () => {
    setShowAddModal(false);
    resetForm();
  };

  const openAddModal = () => {
    resetForm();
    setShowAddModal(true);
  };

  const thermometerForLog = (log) => {
    const registered = findThermometerForLog(log, thermometers);
    if (registered) return registered;
    if (!log?.thermometerId) return null;
    return {
      id: log.thermometerDocId || null,
      thermometerId: log.thermometerId,
    };
  };

  const openEditModal = (log) => {
    const legacy = isLegacyCalibrationLog(log);
    setEditingLog(log);
    setSelectedThermometer(thermometerForLog(log));
    setIcedWaterTemp(legacy || log.icedWaterTemp == null ? "" : String(log.icedWaterTemp));
    setBoilingWaterTemp(legacy || log.boilingWaterTemp == null ? "" : String(log.boilingWaterTemp));
    setCorrectiveAction(log.correctiveAction || "");
    setShowAddModal(true);
  };

  const refreshAfterChange = async (logsToSync = []) => {
    const [, latestThermometers] = await Promise.all([fetchLogs(), fetchThermometers()]);
    const registered = latestThermometers || [];
    const uniqueThermometers = [];
    logsToSync.forEach((log) => {
      const thermometer = findThermometerForLog(log, registered);
      if (thermometer?.id && !uniqueThermometers.some((item) => item.id === thermometer.id)) {
        uniqueThermometers.push(thermometer);
      }
    });
    await Promise.all(
      uniqueThermometers.map((thermometer) =>
        syncThermometerCalibrationStatus(restaurantId, thermometer)
      )
    );
    await fetchThermometers();
  };

  const handleSaveLog = async () => {
    if (!restaurantId || !selectedThermometer || saving) return;

    const iced = parseTemperature(icedWaterTemp);
    const boiling = parseTemperature(boilingWaterTemp);
    if (iced === null) {
      Alert.alert("Error", "Please enter a valid iced water temperature");
      return;
    }
    if (boiling === null) {
      Alert.alert("Error", "Please enter a valid boiling water temperature");
      return;
    }

    const result = evaluateCalibration(iced, boiling);
    if (!result.passed && !correctiveAction.trim()) {
      Alert.alert(
        "Corrective action required",
        `${FAILED_CALIBRATION_ADVICE} Record the corrective action before saving.`
      );
      return;
    }

    const payload = {
      thermometerId: selectedThermometer.thermometerId,
      thermometerDocId: selectedThermometer.id || null,
      icedWaterTemp: iced,
      boilingWaterTemp: boiling,
      icedWaterPass: result.icedPass,
      boilingWaterPass: result.boilingPass,
      passed: result.passed,
      result: result.passed ? "pass" : "fail",
      correctiveAction: correctiveAction.trim() || null,
    };

    setSaving(true);
    try {
      if (editingLog?.id) {
        await updateDoc(
          getRestaurantDoc(restaurantId, "thermometerCalibrationLogs", editingLog.id),
          payload
        );
        const previousLog = editingLog;
        closeModal();
        await refreshAfterChange([previousLog, payload]);
      } else {
        const recordedAt = timestampForSelectedDate(selectedDate);
        await addDoc(getRestaurantCollection(restaurantId, "thermometerCalibrationLogs"), {
          ...payload,
          createdAt: Timestamp.fromDate(recordedAt),
          createdBy: {
            userId: auth.currentUser?.uid || null,
            email: auth.currentUser?.email || profile.email || null,
            name: profile.name || null,
          },
        });
        closeModal();
        await refreshAfterChange([payload]);
      }
    } catch (error) {
      console.error("Error saving thermometer calibration log:", error);
      Alert.alert(
        "Error",
        editingLog?.id
          ? `Failed to update calibration log: ${error.message}`
          : `Failed to save calibration log: ${error.message}`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLog = (log) => {
    if (!restaurantId || !log?.id) return;
    Alert.alert(
      "Delete calibration record",
      `Delete the calibration check for ${log.thermometerId || "this thermometer"}? This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              await deleteDoc(getRestaurantDoc(restaurantId, "thermometerCalibrationLogs", log.id));
              await refreshAfterChange([log]);
            } catch (error) {
              console.error("Error deleting thermometer calibration log:", error);
              Alert.alert("Error", "Failed to delete calibration log");
            }
          },
        },
      ]
    );
  };

  const compactReadings = (log, legacy) => {
    if (legacy) {
      return log.temperature != null ? `${log.temperature}°C` : "—";
    }
    return `Ice ${log.icedWaterTemp}°C · Boil ${log.boilingWaterTemp}°C`;
  };

  const formatSelectedDate = (date) => {
    const dayName = date.toLocaleDateString(undefined, { weekday: "long" });
    const monthName = date.toLocaleDateString(undefined, { month: "long" });
    const dayNum = date.getDate();
    return `${dayName}, ${monthName} ${dayNum}`;
  };

  const openHistory = (log) => {
    const registered = thermometers.find((item) => {
      if (log.thermometerDocId && item.id === log.thermometerDocId) return true;
      if (item.thermometerId && item.thermometerId === log.thermometerId) return true;
      return Array.isArray(item.previousIds) && item.previousIds.includes(log.thermometerId);
    });

    navigation.navigate("ThermometerCalibrationHistory", {
      thermometerDocId: log.thermometerDocId || registered?.id || null,
      thermometerId: registered?.thermometerId || log.thermometerId,
      previousIds: registered?.previousIds || [],
    });
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={Colors.primary} />
          <Text style={styles.loadingText}>Loading calibration logs...</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
          <Text style={styles.backArrow}>‹</Text>
        </TouchableOpacity>
        <View style={styles.headerContent}>
          <Text style={styles.title}>Thermometer Calibration</Text>
          <Text style={styles.subtitle}>Probe accuracy checks</Text>
        </View>
      </View>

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

      {profile.isManager ? (
        <TouchableOpacity
          style={styles.manageBtn}
          onPress={() => navigation.navigate("ManageThermometers")}
          activeOpacity={0.85}
        >
          <Ionicons name="settings-outline" size={22} color={Colors.primary} />
          <Text style={styles.manageBtnText}>Manage Thermometers</Text>
          <Ionicons name="chevron-forward" size={20} color={Colors.gray400} style={{ marginLeft: "auto" }} />
        </TouchableOpacity>
      ) : null}

      <ScrollView
        style={styles.scrollView}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.instructionsCard}>
          <Text style={styles.instructionsTitle}>How to check a probe</Text>
          <Text style={styles.instructionsText}>
            Check each probe regularly, for example once a month if the manufacturer does not say otherwise.
            Clean and disinfect the probe before and after each check.
          </Text>
          <Text style={styles.instructionsText}>
            Iced water: fill a clean container with ice and a little cold water, stir, insert the probe, and wait
            until the reading is stable. It should read between −1°C and +1°C.
          </Text>
          <Text style={styles.instructionsText}>
            Boiling water: use a pan of boiling water, not a kettle, and take care with steam. Insert the probe
            and wait until the reading is stable. It should read between 99°C and 101°C.
          </Text>
        </View>

        <View style={styles.addLogSection}>
          <TouchableOpacity style={styles.addLogCard} onPress={openAddModal}>
            <Ionicons name="add-circle" size={24} color={Colors.primary} />
            <Text style={styles.addLogText}>Add Calibration Check</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.logsSection}>
          <Text style={styles.sectionTitle}>Logs for Selected Date ({logs.length})</Text>

          {logs.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="thermometer-outline" size={48} color={Colors.textSecondary} />
              <Text style={styles.emptyText}>No calibration logs yet</Text>
              <Text style={styles.emptySubtext}>
                Tap "Add Calibration Check" to record iced water and boiling water readings
              </Text>
            </View>
          ) : (
            logs.map((log) => {
              const legacy = isLegacyCalibrationLog(log);
              const resultLabel = calibrationCardStatusLabel(log);
              const passed = resultLabel === "Pass";
              return (
                <TouchableOpacity
                  key={log.id}
                  style={styles.logCard}
                  onPress={() => openHistory(log)}
                  activeOpacity={0.8}
                >
                  <View style={styles.logHeader}>
                    <View style={styles.logInfo}>
                      <Text style={styles.logThermometerId} numberOfLines={1}>
                        {log.thermometerId}
                      </Text>
                      <Text style={styles.logMeta} numberOfLines={1}>
                        {compactReadings(log, legacy)}
                      </Text>
                    </View>
                    {resultLabel ? (
                      <View
                        style={[
                          styles.resultBadge,
                          legacy ? styles.legacyBadge : passed ? styles.passBadge : styles.failBadge,
                        ]}
                      >
                        <Text
                          style={[
                            styles.resultBadgeText,
                            legacy ? styles.legacyText : passed ? styles.passText : styles.failText,
                          ]}
                        >
                          {resultLabel}
                        </Text>
                      </View>
                    ) : null}
                    <View style={styles.logActions}>
                      <TouchableOpacity
                        style={styles.iconButton}
                        onPress={() => openEditModal(log)}
                        activeOpacity={0.7}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        accessibilityLabel="Edit calibration record"
                      >
                        <Ionicons name="pencil" size={18} color={Colors.primary} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.iconButton}
                        onPress={() => handleDeleteLog(log)}
                        activeOpacity={0.7}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        accessibilityLabel="Delete calibration record"
                      >
                        <Ionicons name="trash-outline" size={18} color="#dc2626" />
                      </TouchableOpacity>
                    </View>
                  </View>
                  {log.correctiveAction ? (
                    <Text style={styles.correctiveText} numberOfLines={1}>
                      {log.correctiveAction}
                    </Text>
                  ) : null}
                </TouchableOpacity>
              );
            })
          )}
        </View>
      </ScrollView>

      <CalibrationCheckModal
        visible={showAddModal}
        editing={!!editingLog}
        dateLabel={
          editingLog?.createdAt
            ? formatSelectedDate(editingLog.createdAt.toDate?.() || new Date(editingLog.createdAt))
            : formatSelectedDate(selectedDate)
        }
        thermometers={formThermometers}
        selectedThermometer={selectedThermometer}
        onSelectThermometer={setSelectedThermometer}
        icedWaterTemp={icedWaterTemp}
        onChangeIcedWaterTemp={setIcedWaterTemp}
        boilingWaterTemp={boilingWaterTemp}
        onChangeBoilingWaterTemp={setBoilingWaterTemp}
        correctiveAction={correctiveAction}
        onChangeCorrectiveAction={setCorrectiveAction}
        staffName={
          editingLog
            ? staffNameFromLog(editingLog) || profile.name || profile.email
            : profile.name || profile.email
        }
        legacyTemperature={
          editingLog && isLegacyCalibrationLog(editingLog) ? editingLog.temperature : null
        }
        isManager={profile.isManager}
        saving={saving}
        canSave={canSave}
        onSave={handleSaveLog}
        onClose={closeModal}
      />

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
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: {
    marginTop: Spacing.md,
    fontSize: 16,
    color: Colors.textSecondary,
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
  title: {
    fontSize: 24,
    fontFamily: Typography.fontBold,
    color: Colors.textPrimary,
    marginBottom: 2,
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
    marginVertical: Spacing.md,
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
  scrollView: {
    flex: 1,
  },
  instructionsCard: {
    marginHorizontal: Spacing.lg,
    marginBottom: Spacing.lg,
    padding: Spacing.md,
    backgroundColor: "#f8fafc",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  instructionsTitle: {
    fontSize: 16,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    marginBottom: Spacing.sm,
  },
  instructionsText: {
    fontSize: 13,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    lineHeight: 18,
    marginBottom: Spacing.sm,
  },
  addLogSection: {
    paddingHorizontal: Spacing.lg,
    marginBottom: Spacing.lg,
  },
  addLogCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#f8fafc",
    borderRadius: 12,
    borderWidth: 2,
    borderColor: "#e2e8f0",
    borderStyle: "dashed",
    paddingVertical: Spacing.xl,
    paddingHorizontal: Spacing.lg,
  },
  addLogText: {
    fontSize: 16,
    fontFamily: Typography.fontMedium,
    color: Colors.primary,
    marginLeft: Spacing.sm,
  },
  logsSection: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: 100,
  },
  sectionTitle: {
    fontSize: 18,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    marginBottom: Spacing.md,
  },
  logCard: {
    backgroundColor: "#fff",
    borderRadius: 12,
    marginBottom: Spacing.sm,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    paddingVertical: 12,
    paddingHorizontal: Spacing.md,
  },
  logHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  logActions: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: Spacing.sm,
    gap: 6,
  },
  iconButton: {
    padding: 6,
    backgroundColor: "#F4F7FF",
    borderRadius: 10,
  },
  logInfo: {
    flex: 1,
    paddingRight: Spacing.sm,
    minWidth: 0,
  },
  logThermometerId: {
    fontSize: 16,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
  },
  logMeta: {
    marginTop: 2,
    fontSize: 13,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
  },
  resultBadge: {
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  passBadge: { backgroundColor: "#f0fdf4" },
  failBadge: { backgroundColor: "#fef2f2" },
  legacyBadge: { backgroundColor: "#f8fafc" },
  resultBadgeText: { fontFamily: Typography.fontMedium, fontSize: 12 },
  passText: { color: "#15803d" },
  failText: { color: "#b91c1c" },
  legacyText: { color: Colors.textSecondary },
  correctiveText: {
    marginTop: 6,
    fontSize: 12,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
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
  modalSafeArea: {
    flex: 1,
    justifyContent: "flex-end",
  },
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
  modal: {
    backgroundColor: Colors.background,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    width: "100%",
    maxHeight: "85%",
    minHeight: 400,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: 0,
    flexDirection: "column",
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: Spacing.lg,
  },
  titleContainer: {
    flex: 1,
  },
  modalTitle: {
    fontSize: Typography.xl,
    fontWeight: "bold",
    color: Colors.textPrimary,
    marginBottom: Spacing.xs,
  },
  date: {
    fontSize: Typography.base,
    color: Colors.textSecondary,
  },
  closeButton: {
    padding: Spacing.xs,
  },
  closeText: {
    fontSize: 24,
    color: Colors.textSecondary,
    fontWeight: "300",
  },
  scrollContainer: {
    flex: 1,
    position: "relative",
  },
  modalScrollView: {
    flex: 1,
    minHeight: 200,
  },
  modalScrollContent: {
    paddingBottom: Spacing.lg,
  },
  scrollbarTrack: {
    position: "absolute",
    right: 4,
    top: 0,
    bottom: 0,
    width: 4,
    backgroundColor: "rgba(0, 0, 0, 0.1)",
    borderRadius: 2,
    zIndex: 10,
  },
  scrollbarThumb: {
    position: "absolute",
    right: 0,
    width: 4,
    backgroundColor: "rgba(0, 0, 0, 0.4)",
    borderRadius: 2,
    minHeight: 30,
  },
  label: {
    fontSize: Typography.base,
    color: Colors.textSecondary,
    marginBottom: Spacing.sm,
  },
  helperText: {
    fontSize: 13,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    marginBottom: Spacing.sm,
    lineHeight: 18,
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: "#f1f5f9",
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  chipOn: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  chipText: {
    fontFamily: Typography.fontMedium,
    color: Colors.textSecondary,
    fontSize: 15,
  },
  chipTextOn: {
    color: "#fff",
  },
  overallResult: {
    marginTop: Spacing.lg,
    padding: Spacing.md,
    borderRadius: 12,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  overallPass: { backgroundColor: "#f0fdf4" },
  overallFail: { backgroundColor: "#fef2f2" },
  overallResultLabel: {
    fontFamily: Typography.fontMedium,
    fontSize: 14,
    color: Colors.textPrimary,
  },
  overallResultValue: {
    fontFamily: Typography.fontBold,
    fontSize: 16,
  },
  failAdvice: {
    marginTop: Spacing.md,
    fontFamily: Typography.fontRegular,
    fontSize: 13,
    color: "#b91c1c",
    lineHeight: 18,
  },
  staffValue: {
    fontSize: Typography.lg,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    paddingVertical: Spacing.sm,
  },
  input: {
    fontSize: Typography.lg,
    fontWeight: "600",
    color: Colors.textPrimary,
    paddingVertical: Spacing.sm,
    paddingHorizontal: 0,
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  multilineInput: {
    minHeight: 100,
    paddingTop: Spacing.sm,
    borderWidth: 1,
    borderColor: Colors.borderLight,
    borderRadius: 8,
    paddingHorizontal: Spacing.sm,
  },
  modalFooter: {
    paddingTop: Spacing.md,
    paddingBottom: Spacing.xl,
    borderTopWidth: 1,
    borderTopColor: Colors.borderLight,
    backgroundColor: Colors.background,
  },
});
