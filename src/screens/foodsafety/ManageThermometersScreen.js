import React, { useCallback, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { addDoc, getDocs, query, orderBy, updateDoc, Timestamp } from "firebase/firestore";
import { useFocusEffect } from "@react-navigation/native";
import { Colors } from "../../constants/Colors";
import { Typography } from "../../constants/Typography";
import { Spacing } from "../../constants/Spacing";
import useNavigationBar from "../../hooks/useNavigationBar";
import { getAndroidTitleMargin } from "../../utils/responsive";
import { useRestaurant } from "../../contexts/RestaurantContext";
import { getRestaurantCollection, getRestaurantDoc } from "../../utils/firestoreHelpers";
import { auth } from "../../../firebase";
import {
  calibrationStatusFromLog,
  fetchCalibrationLogsForThermometer,
  fetchCurrentUserCalibrationProfile,
  thermometerCalibrationStatusLabel,
} from "../../utils/thermometerCalibrationHelpers";

export default function ManageThermometersScreen({ navigation }) {
  const { restaurantId } = useRestaurant();
  const [thermometers, setThermometers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [isManager, setIsManager] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingThermometer, setEditingThermometer] = useState(null);
  const [thermometerId, setThermometerId] = useState("");
  const [saving, setSaving] = useState(false);

  const navigationBar = useNavigationBar();
  navigationBar.useHidden();

  const loadThermometers = useCallback(async () => {
    if (!restaurantId) {
      setThermometers([]);
      return;
    }

    const snap = await getDocs(
      query(getRestaurantCollection(restaurantId, "thermometers"), orderBy("thermometerId"))
    );
    const registered = snap.docs.map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data(),
    }));
    const withStatus = await Promise.all(
      registered.map(async (thermometer) => {
        const logs = await fetchCalibrationLogsForThermometer(restaurantId, {
          thermometerDocId: thermometer.id,
          thermometerId: thermometer.thermometerId,
          previousIds: thermometer.previousIds || [],
        });
        const status = calibrationStatusFromLog(logs[0] || null);
        return {
          ...thermometer,
          lastCalibrationResult: status.result,
          lastCalibrationPassed: status.passed,
        };
      })
    );
    setThermometers(withStatus);
  }, [restaurantId]);

  const loadScreen = useCallback(async () => {
    if (!restaurantId) {
      setThermometers([]);
      setIsManager(false);
      setLoading(false);
      return;
    }

    try {
      const [profile] = await Promise.all([
        fetchCurrentUserCalibrationProfile(),
        loadThermometers(),
      ]);
      setIsManager(profile.isManager);
    } catch (error) {
      console.warn("Manage thermometers load error:", error);
      setThermometers([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [restaurantId, loadThermometers]);

  useFocusEffect(
    useCallback(() => {
      setLoading(true);
      loadScreen();
    }, [loadScreen])
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadScreen();
  }, [loadScreen]);

  const openAddModal = () => {
    setEditingThermometer(null);
    setThermometerId("");
    setModalVisible(true);
  };

  const openEditModal = (thermometer) => {
    setEditingThermometer(thermometer);
    setThermometerId(thermometer.thermometerId || "");
    setModalVisible(true);
  };

  const closeModal = () => {
    setModalVisible(false);
    setEditingThermometer(null);
    setThermometerId("");
    setSaving(false);
  };

  const handleSave = async () => {
    if (!restaurantId || !auth.currentUser || !isManager) return;
    const nextId = thermometerId.trim();
    if (!nextId) return;

    const duplicate = thermometers.find(
      (item) =>
        item.id !== editingThermometer?.id &&
        String(item.thermometerId || "").trim().toLowerCase() === nextId.toLowerCase()
    );
    if (duplicate) {
      Alert.alert("Already registered", "A thermometer with this ID already exists.");
      return;
    }

    setSaving(true);
    try {
      if (editingThermometer?.id) {
        const previousId = String(editingThermometer.thermometerId || "").trim();
        const previousIds = Array.isArray(editingThermometer.previousIds)
          ? [...editingThermometer.previousIds]
          : [];
        if (previousId && previousId !== nextId && !previousIds.includes(previousId)) {
          previousIds.push(previousId);
        }
        await updateDoc(getRestaurantDoc(restaurantId, "thermometers", editingThermometer.id), {
          thermometerId: nextId,
          previousIds,
          updatedAt: Timestamp.now(),
        });
      } else {
        await addDoc(getRestaurantCollection(restaurantId, "thermometers"), {
          thermometerId: nextId,
          previousIds: [],
          active: true,
          createdAt: Timestamp.now(),
          createdBy: {
            userId: auth.currentUser.uid,
            email: auth.currentUser.email || null,
          },
        });
      }
      closeModal();
      await loadThermometers();
    } catch (error) {
      console.error("Could not save thermometer:", error);
      Alert.alert("Error", "Could not save thermometer.");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = (thermometer) => {
    if (!isManager) return;
    const nextActive = thermometer.active === false;
    Alert.alert(
      nextActive ? "Return thermometer to use" : "Remove thermometer from use",
      nextActive
        ? `Make ${thermometer.thermometerId} available for calibration checks again?`
        : `Stop using ${thermometer.thermometerId} for new checks? Existing calibration history will be kept.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: nextActive ? "Return to use" : "Remove from use",
          style: nextActive ? "default" : "destructive",
          onPress: async () => {
            try {
              await updateDoc(getRestaurantDoc(restaurantId, "thermometers", thermometer.id), {
                active: nextActive,
                updatedAt: Timestamp.now(),
              });
              await loadThermometers();
            } catch (error) {
              Alert.alert("Error", "Could not update thermometer.");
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
          <Text style={styles.title}>Manage Thermometers</Text>
          <Text style={styles.sub}>Registered probes for this restaurant</Text>
        </View>
      </View>

      {isManager ? (
        <TouchableOpacity style={styles.addBtn} onPress={openAddModal} activeOpacity={0.85}>
          <Ionicons name="add-circle-outline" size={22} color="#fff" />
          <Text style={styles.addBtnText}>Add thermometer</Text>
        </TouchableOpacity>
      ) : (
        <Text style={styles.permissionNote}>Only managers can register or update thermometers.</Text>
      )}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ paddingBottom: 48 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }
      >
        {loading ? (
          <ActivityIndicator size="large" color={Colors.primary} style={{ marginTop: 40 }} />
        ) : thermometers.length === 0 ? (
          <View style={styles.empty}>
            <Ionicons name="thermometer-outline" size={44} color={Colors.gray400} />
            <Text style={styles.emptyTitle}>No thermometers yet</Text>
            <Text style={styles.emptySub}>
              Register each probe with a unique ID so calibration checks can be recorded against it.
            </Text>
          </View>
        ) : (
          thermometers.map((thermometer) => {
            const inactive = thermometer.active === false;
            return (
              <View key={thermometer.id} style={styles.card}>
                <TouchableOpacity
                  style={styles.cardMain}
                  onPress={() =>
                    navigation.navigate("ThermometerCalibrationHistory", {
                      thermometerDocId: thermometer.id,
                      thermometerId: thermometer.thermometerId,
                      previousIds: thermometer.previousIds || [],
                    })
                  }
                  activeOpacity={0.75}
                >
                  <View style={styles.cardIcon}>
                    <Ionicons name="thermometer-outline" size={22} color={Colors.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.cardTitle}>{thermometer.thermometerId}</Text>
                    <Text style={styles.cardSub}>
                      {inactive ? "Out of use" : "In use"} · Last check:{" "}
                      {thermometerCalibrationStatusLabel(thermometer)}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color={Colors.gray400} />
                </TouchableOpacity>
                {isManager ? (
                  <View style={styles.cardActions}>
                    <TouchableOpacity onPress={() => openEditModal(thermometer)} hitSlop={8}>
                      <Text style={styles.actionText}>Edit ID</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => handleToggleActive(thermometer)} hitSlop={8}>
                      <Text style={[styles.actionText, inactive ? styles.restoreText : styles.removeText]}>
                        {inactive ? "Return to use" : "Remove from use"}
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </ScrollView>

      <Modal visible={modalVisible} transparent animationType="slide" onRequestClose={closeModal}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
          <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={closeModal} />
          <View style={styles.modal}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>
                  {editingThermometer ? "Edit thermometer" : "Add thermometer"}
                </Text>
                <Text style={styles.modalSub}>Use the ID written on the probe</Text>
              </View>
              <TouchableOpacity onPress={closeModal} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
                <Ionicons name="close" size={28} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>
            <Text style={styles.label}>Thermometer ID</Text>
            <TextInput
              style={styles.input}
              value={thermometerId}
              onChangeText={setThermometerId}
              placeholder="e.g. Probe 1"
              placeholderTextColor={Colors.gray400}
              autoFocus
            />
            <TouchableOpacity
              style={[styles.saveButton, (!thermometerId.trim() || saving) && styles.saveButtonDisabled]}
              onPress={handleSave}
              disabled={!thermometerId.trim() || saving}
            >
              <Text style={styles.saveButtonText}>
                {saving ? "Saving…" : editingThermometer ? "Save changes" : "Add thermometer"}
              </Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>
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
  addBtn: {
    marginHorizontal: Spacing.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: Colors.primary,
    paddingVertical: 14,
    borderRadius: 14,
    marginBottom: Spacing.lg,
  },
  addBtnText: { color: "#fff", fontFamily: Typography.fontBold, fontSize: 16 },
  permissionNote: {
    marginHorizontal: Spacing.lg,
    marginBottom: Spacing.lg,
    color: Colors.textSecondary,
    fontFamily: Typography.fontRegular,
    fontSize: 14,
  },
  scroll: { flex: 1, paddingHorizontal: Spacing.lg },
  empty: { alignItems: "center", paddingVertical: 48 },
  emptyTitle: { marginTop: 12, fontFamily: Typography.fontBold, fontSize: 17, color: Colors.textPrimary },
  emptySub: { marginTop: 8, fontSize: 14, color: Colors.textSecondary, textAlign: "center" },
  card: {
    backgroundColor: "#F9FAFB",
    borderRadius: 16,
    padding: Spacing.md,
    marginBottom: Spacing.md,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  cardMain: { flexDirection: "row", alignItems: "center" },
  cardIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "#eff6ff",
    alignItems: "center",
    justifyContent: "center",
    marginRight: Spacing.md,
  },
  cardTitle: { fontFamily: Typography.fontBold, fontSize: 17, color: Colors.textPrimary },
  cardSub: { fontSize: 13, color: Colors.textSecondary, marginTop: 4 },
  cardActions: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: Spacing.md,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
  },
  actionText: { fontFamily: Typography.fontMedium, fontSize: 14, color: Colors.primary },
  removeText: { color: "#dc2626" },
  restoreText: { color: Colors.primary },
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)" },
  modal: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.xl,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: Spacing.md,
  },
  modalTitle: { fontSize: Typography.xl, fontFamily: Typography.fontBold, color: Colors.textPrimary },
  modalSub: { fontSize: Typography.sm, color: Colors.textSecondary, marginTop: 4 },
  label: { fontSize: Typography.base, color: Colors.textSecondary, marginBottom: Spacing.sm },
  input: {
    fontSize: Typography.lg,
    fontFamily: Typography.fontMedium,
    color: Colors.textPrimary,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 12,
    backgroundColor: "#f8fafc",
  },
  saveButton: {
    backgroundColor: Colors.primary,
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: "center",
    marginTop: Spacing.lg,
  },
  saveButtonDisabled: { opacity: 0.45 },
  saveButtonText: { color: "#fff", fontFamily: Typography.fontBold, fontSize: 18 },
});
