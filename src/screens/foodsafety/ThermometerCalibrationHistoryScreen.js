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
import { deleteDoc, getDocs, orderBy, query, updateDoc } from "firebase/firestore";
import { useFocusEffect } from "@react-navigation/native";
import { Colors } from "../../constants/Colors";
import { Typography } from "../../constants/Typography";
import { Spacing } from "../../constants/Spacing";
import useNavigationBar from "../../hooks/useNavigationBar";
import { getAndroidTitleMargin } from "../../utils/responsive";
import { useRestaurant } from "../../contexts/RestaurantContext";
import { getRestaurantCollection, getRestaurantDoc } from "../../utils/firestoreHelpers";
import CalibrationCheckModal from "./CalibrationCheckModal";
import {
  FAILED_CALIBRATION_ADVICE,
  calibrationCardStatusLabel,
  evaluateCalibration,
  fetchCalibrationLogsForThermometer,
  fetchCurrentUserCalibrationProfile,
  findThermometerForLog,
  isLegacyCalibrationLog,
  parseTemperature,
  staffNameFromLog,
  syncThermometerCalibrationStatus,
} from "../../utils/thermometerCalibrationHelpers";

export default function ThermometerCalibrationHistoryScreen({ navigation, route }) {
  const { restaurantId } = useRestaurant();
  const thermometerDocId = route.params?.thermometerDocId || null;
  const thermometerId = route.params?.thermometerId || "";
  const previousIds = Array.isArray(route.params?.previousIds) ? route.params.previousIds : [];
  const [logs, setLogs] = useState([]);
  const [thermometers, setThermometers] = useState([]);
  const [profile, setProfile] = useState({ name: "", email: "", isManager: false });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingLog, setEditingLog] = useState(null);
  const [saving, setSaving] = useState(false);
  const [selectedThermometer, setSelectedThermometer] = useState(null);
  const [icedWaterTemp, setIcedWaterTemp] = useState("");
  const [boilingWaterTemp, setBoilingWaterTemp] = useState("");
  const [correctiveAction, setCorrectiveAction] = useState("");

  const navigationBar = useNavigationBar();
  navigationBar.useHidden();

  const loadHistory = useCallback(async () => {
    if (!restaurantId) {
      setLogs([]);
      setThermometers([]);
      return;
    }

    const [historyLogs, thermometerSnap, userProfile] = await Promise.all([
      fetchCalibrationLogsForThermometer(restaurantId, {
        thermometerDocId,
        thermometerId,
        previousIds,
      }),
      getDocs(query(getRestaurantCollection(restaurantId, "thermometers"), orderBy("thermometerId"))),
      fetchCurrentUserCalibrationProfile(),
    ]);

    setLogs(historyLogs);
    setThermometers(thermometerSnap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() })));
    setProfile(userProfile);
  }, [restaurantId, thermometerDocId, thermometerId, previousIds]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      const run = async () => {
        setLoading(true);
        try {
          await loadHistory();
        } catch (error) {
          console.error("Could not load thermometer history:", error);
          if (active) setLogs([]);
        } finally {
          if (active) {
            setLoading(false);
            setRefreshing(false);
          }
        }
      };
      run();
      return () => {
        active = false;
      };
    }, [loadHistory])
  );

  const formatDate = (timestamp) => {
    if (!timestamp) return "";
    const date = timestamp.toDate?.() || new Date(timestamp);
    return date.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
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

  const activeThermometers = thermometers.filter((item) => item.active !== false);
  const evaluation = evaluateCalibration(icedWaterTemp, boilingWaterTemp);
  const failedCheck = evaluation.ready && evaluation.passed === false;
  const canSave =
    !!selectedThermometer &&
    evaluation.ready &&
    (!failedCheck || correctiveAction.trim().length > 0) &&
    !saving;

  const thermometerForLog = (log) => {
    const registered = findThermometerForLog(log, thermometers);
    if (registered) return registered;
    if (!log?.thermometerId) return null;
    return {
      id: log.thermometerDocId || null,
      thermometerId: log.thermometerId,
    };
  };

  const formThermometers = (() => {
    if (!editingLog || !selectedThermometer) return activeThermometers;
    const alreadyListed = activeThermometers.some(
      (item) =>
        item.id === selectedThermometer.id ||
        item.thermometerId === selectedThermometer.thermometerId
    );
    return alreadyListed ? activeThermometers : [selectedThermometer, ...activeThermometers];
  })();

  const closeModal = () => {
    setShowEditModal(false);
    setEditingLog(null);
    setSelectedThermometer(null);
    setIcedWaterTemp("");
    setBoilingWaterTemp("");
    setCorrectiveAction("");
  };

  const openEditModal = (log) => {
    const legacy = isLegacyCalibrationLog(log);
    setEditingLog(log);
    setSelectedThermometer(thermometerForLog(log));
    setIcedWaterTemp(legacy || log.icedWaterTemp == null ? "" : String(log.icedWaterTemp));
    setBoilingWaterTemp(legacy || log.boilingWaterTemp == null ? "" : String(log.boilingWaterTemp));
    setCorrectiveAction(log.correctiveAction || "");
    setShowEditModal(true);
  };

  const syncAffectedThermometers = async (logsToSync) => {
    const uniqueThermometers = [];
    logsToSync.forEach((log) => {
      const thermometer = findThermometerForLog(log, thermometers);
      if (thermometer?.id && !uniqueThermometers.some((item) => item.id === thermometer.id)) {
        uniqueThermometers.push(thermometer);
      }
    });
    await Promise.all(
      uniqueThermometers.map((thermometer) =>
        syncThermometerCalibrationStatus(restaurantId, thermometer)
      )
    );
  };

  const handleSaveLog = async () => {
    if (!restaurantId || !editingLog?.id || !selectedThermometer || saving) return;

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
      await updateDoc(
        getRestaurantDoc(restaurantId, "thermometerCalibrationLogs", editingLog.id),
        payload
      );
      const previousLog = editingLog;
      closeModal();
      await syncAffectedThermometers([previousLog, payload]);
      await loadHistory();
    } catch (error) {
      console.error("Error updating thermometer calibration log:", error);
      Alert.alert("Error", `Failed to update calibration log: ${error.message}`);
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
              await syncAffectedThermometers([log]);
              await loadHistory();
            } catch (error) {
              console.error("Error deleting thermometer calibration log:", error);
              Alert.alert("Error", "Failed to delete calibration log");
            }
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()} activeOpacity={0.7}>
          <Text style={styles.backArrow}>‹</Text>
        </TouchableOpacity>
        <View style={styles.headerText}>
          <Text style={styles.title}>{thermometerId || "Thermometer"}</Text>
          <Text style={styles.sub}>Calibration history</Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              try {
                await loadHistory();
              } finally {
                setRefreshing(false);
              }
            }}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }
      >
        {loading ? (
          <ActivityIndicator size="large" color={Colors.primary} style={{ marginTop: 40 }} />
        ) : logs.length === 0 ? (
          <View style={styles.empty}>
            <Ionicons name="thermometer-outline" size={44} color={Colors.gray400} />
            <Text style={styles.emptyTitle}>No calibration history</Text>
            <Text style={styles.emptySub}>Checks recorded for this thermometer will appear here.</Text>
          </View>
        ) : (
          logs.map((log) => {
            const legacy = isLegacyCalibrationLog(log);
            const resultLabel = calibrationCardStatusLabel(log);
            const passed = resultLabel === "Pass";
            return (
              <View key={log.id} style={styles.card}>
                <View style={styles.cardHeader}>
                  <View style={styles.cardInfo}>
                    <Text style={styles.cardDate} numberOfLines={1}>
                      {formatDate(log.createdAt)}
                    </Text>
                    <Text style={styles.cardMeta} numberOfLines={1}>
                      {compactReadings(log, legacy)}
                    </Text>
                  </View>
                  {resultLabel ? (
                    <View
                      style={[
                        styles.badge,
                        legacy ? styles.legacyBadge : passed ? styles.passBadge : styles.failBadge,
                      ]}
                    >
                      <Text
                        style={[
                          styles.badgeText,
                          legacy ? styles.legacyText : passed ? styles.passText : styles.failText,
                        ]}
                      >
                        {resultLabel}
                      </Text>
                    </View>
                  ) : null}
                  <View style={styles.cardActions}>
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
              </View>
            );
          })
        )}
      </ScrollView>

      <CalibrationCheckModal
        visible={showEditModal}
        editing
        dateLabel={
          editingLog?.createdAt
            ? formatSelectedDate(editingLog.createdAt.toDate?.() || new Date(editingLog.createdAt))
            : ""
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
        staffName={staffNameFromLog(editingLog) || profile.name || profile.email}
        legacyTemperature={
          editingLog && isLegacyCalibrationLog(editingLog) ? editingLog.temperature : null
        }
        isManager={profile.isManager}
        saving={saving}
        canSave={canSave}
        onSave={handleSaveLog}
        onClose={closeModal}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#fff" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
    paddingBottom: Spacing.md,
  },
  backBtn: { padding: Spacing.xs, marginRight: Spacing.sm },
  backArrow: { fontSize: 32, color: Colors.textPrimary, fontWeight: "300" },
  headerText: { flex: 1 },
  title: { fontSize: 24, fontFamily: Typography.fontBold, color: Colors.textPrimary },
  sub: { fontSize: 15, color: Colors.textSecondary, marginTop: 4 },
  content: { paddingHorizontal: Spacing.lg, paddingBottom: 48 },
  empty: { alignItems: "center", paddingVertical: 48 },
  emptyTitle: { marginTop: 12, fontFamily: Typography.fontBold, fontSize: 17, color: Colors.textPrimary },
  emptySub: { marginTop: 8, fontSize: 14, color: Colors.textSecondary, textAlign: "center" },
  card: {
    backgroundColor: "#fff",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    paddingVertical: 12,
    paddingHorizontal: Spacing.md,
    marginBottom: Spacing.sm,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  cardInfo: {
    flex: 1,
    paddingRight: Spacing.sm,
    minWidth: 0,
  },
  cardActions: {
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
  cardDate: { fontFamily: Typography.fontSemiBold, fontSize: 14, color: Colors.textPrimary },
  cardMeta: {
    marginTop: 2,
    fontFamily: Typography.fontRegular,
    fontSize: 13,
    color: Colors.textSecondary,
  },
  badge: { borderRadius: 12, paddingHorizontal: 8, paddingVertical: 4 },
  passBadge: { backgroundColor: "#f0fdf4" },
  failBadge: { backgroundColor: "#fef2f2" },
  legacyBadge: { backgroundColor: "#f8fafc" },
  badgeText: { fontFamily: Typography.fontMedium, fontSize: 12 },
  passText: { color: "#15803d" },
  failText: { color: "#b91c1c" },
  legacyText: { color: Colors.textSecondary },
  correctiveText: {
    marginTop: 6,
    fontFamily: Typography.fontRegular,
    fontSize: 12,
    color: Colors.textSecondary,
  },
});
