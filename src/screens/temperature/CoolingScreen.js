import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  TextInput,
  Modal,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Dimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { getDocs, addDoc, updateDoc, query, where, Timestamp, orderBy } from "firebase/firestore";
import { useRestaurant } from "../../contexts/RestaurantContext";
import { getRestaurantCollection, getRestaurantDoc } from "../../utils/firestoreHelpers";
import { isActiveTemperatureLog, softDeleteTemperatureLog } from "../../utils/temperatureLogHelpers";
import DateTimePickerModal from "react-native-modal-datetime-picker";
import Button from "../../components/ui/Button";

import { Colors } from "../../constants/Colors";
import { Typography } from "../../constants/Typography";
import { Spacing } from "../../constants/Spacing";
import { getAndroidTitleMargin } from "../../utils/responsive";
import useNavigationBar from "../../hooks/useNavigationBar";

const SCREEN_HEIGHT = Dimensions.get('window').height;

export default function CoolingScreen({ navigation }) {
  const { restaurantId } = useRestaurant();
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingLog, setEditingLog] = useState(null);
  const [saving, setSaving] = useState(false);
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [expandedLogId, setExpandedLogId] = useState(null);

  // Form state
  const [foodItem, setFoodItem] = useState("");
  const [startTemp, setStartTemp] = useState("");
  const [coolingTime, setCoolingTime] = useState("");
  const [method, setMethod] = useState("");
  const [endTemp, setEndTemp] = useState("");
  
  // Scrollbar state
  const [scrollPosition, setScrollPosition] = useState(0);
  const [scrollContentHeight, setScrollContentHeight] = useState(0);
  const [scrollViewHeight, setScrollViewHeight] = useState(0);

  // Hide Android navigation bar
  const navigationBar = useNavigationBar();
  navigationBar.useHidden();

  // Fetch logs from cooling collection with date filter
  const fetchLogs = async () => {
    if (!restaurantId) return;

    try {
      console.log('🔍 Fetching cooling logs for restaurant:', restaurantId);

      // Create date range for the selected date (start and end of day)
      const startOfDay = new Date(selectedDate);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(selectedDate);
      endOfDay.setHours(23, 59, 59, 999);
      
      const startTimestamp = Timestamp.fromDate(startOfDay);
      const endTimestamp = Timestamp.fromDate(endOfDay);

      const coolingCollection = getRestaurantCollection(restaurantId, 'cooling');
      const q = query(
        coolingCollection,
        where("createdAt", ">=", startTimestamp),
        where("createdAt", "<=", endTimestamp),
        orderBy("createdAt", "desc")
      );
      const logsSnapshot = await getDocs(q);

      let allLogs = [];
      logsSnapshot.forEach(docSnap => {
        const data = docSnap.data();
        const log = {
          id: docSnap.id,
          ...data,
        };
        if (isActiveTemperatureLog(log)) {
          allLogs.push(log);
        }
      });

      // Sort by createdAt timestamp (newest first)
      allLogs.sort((a, b) => {
        const aTime = a.createdAt?.toDate?.() || new Date(0);
        const bTime = b.createdAt?.toDate?.() || new Date(0);
        return bTime - aTime;
      });

      console.log('📋 Fetched cooling logs:', allLogs.length);
      setLogs(allLogs);
    } catch (error) {
      console.error('❌ Error fetching cooling logs:', error);
      Alert.alert('Error', 'Failed to load cooling logs');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchLogs();
  }, [restaurantId, selectedDate]);

  const onRefresh = () => {
    setRefreshing(true);
    fetchLogs();
  };

  const resetForm = () => {
    setFoodItem("");
    setStartTemp("");
    setCoolingTime("");
    setMethod("");
    setEndTemp("");
    setEditingLog(null);
  };

  const closeModal = () => {
    setShowAddModal(false);
    resetForm();
  };

  const openAddModal = () => {
    resetForm();
    setShowAddModal(true);
  };

  const openEditModal = (log) => {
    setEditingLog(log);
    setFoodItem(log.item || "");
    setStartTemp(log.start_temp != null ? String(log.start_temp) : "");
    setCoolingTime(log.cooling_time != null ? String(log.cooling_time) : "");
    setMethod(log.method || "");
    setEndTemp(log.end_temp != null ? String(log.end_temp) : "");
    setShowAddModal(true);
  };

  const handleDeleteLog = (log) => {
    if (!restaurantId || !log?.id) return;
    Alert.alert(
      "Delete cooling log",
      `Delete the cooling log for ${log.item || "this item"}? It will be removed from active records.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              await softDeleteTemperatureLog(restaurantId, "cooling", log.id);
              setLogs((current) => current.filter((item) => item.id !== log.id));
              setExpandedLogId((current) => (current === log.id ? null : current));
              if (editingLog?.id === log.id) closeModal();
            } catch (error) {
              console.error("Error deleting cooling log:", error);
              Alert.alert("Error", "Failed to delete cooling log");
            }
          },
        },
      ]
    );
  };

  const coolingSummary = (log) => {
    const start = log.start_temp != null && String(log.start_temp).trim() !== "" ? `${log.start_temp}°C` : "—";
    const end = log.end_temp != null && String(log.end_temp).trim() !== "" ? `${log.end_temp}°C` : "—";
    const time = log.cooling_time != null && String(log.cooling_time).trim() !== "" ? String(log.cooling_time).trim() : "—";
    return `${start} → ${end} · ${time}`;
  };

  const handleSaveLog = async () => {
    if (!foodItem.trim()) {
      Alert.alert('Error', 'Please enter a food item name');
      return;
    }
    if (!startTemp.trim()) {
      Alert.alert('Error', 'Please enter a start temperature');
      return;
    }
    if (!coolingTime.trim()) {
      Alert.alert('Error', 'Please enter cooling time');
      return;
    }
    if (!endTemp.trim()) {
      Alert.alert('Error', 'Please enter an end temperature');
      return;
    }
    if (!restaurantId || saving) return;

    const nextItem = foodItem.trim();
    const nextStartTemp = startTemp.trim();
    const nextCoolingTime = coolingTime.trim();
    const nextMethod = method.trim();
    const nextEndTemp = endTemp.trim();

    setSaving(true);
    try {
      if (editingLog?.id) {
        await updateDoc(getRestaurantDoc(restaurantId, 'cooling', editingLog.id), {
          item: nextItem,
          start_temp: nextStartTemp,
          cooling_time: nextCoolingTime,
          method: nextMethod,
          end_temp: nextEndTemp,
        });
        setLogs((current) =>
          current.map((log) =>
            log.id === editingLog.id
              ? {
                  ...log,
                  item: nextItem,
                  start_temp: nextStartTemp,
                  cooling_time: nextCoolingTime,
                  method: nextMethod,
                  end_temp: nextEndTemp,
                }
              : log
          )
        );
      } else {
        const coolingCollection = getRestaurantCollection(restaurantId, 'cooling');
        await addDoc(coolingCollection, {
          item: nextItem,
          start_temp: nextStartTemp,
          cooling_time: nextCoolingTime,
          method: nextMethod,
          end_temp: nextEndTemp,
          createdAt: Timestamp.fromDate(selectedDate), // Use selected date as Timestamp
        });
      }

      console.log('✅ Cooling log saved successfully');
      closeModal();
      fetchLogs();
    } catch (error) {
      console.error('❌ Error saving cooling log:', error);
      Alert.alert('Error', editingLog?.id ? 'Failed to update cooling log' : 'Failed to save cooling log');
    } finally {
      setSaving(false);
    }
  };

  const formatDate = (timestamp) => {
    if (!timestamp) return '';
    const date = timestamp.toDate?.() || new Date(timestamp);
    return date.toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  const getSelectedDateLogs = () => {
    const selected = new Date(selectedDate);
    selected.setHours(0, 0, 0, 0);
    
    return logs.filter(log => {
      if (!log.createdAt) return false;
      const logDate = log.createdAt.toDate?.() || new Date(log.createdAt);
      logDate.setHours(0, 0, 0, 0);
      return logDate.getTime() === selected.getTime();
    });
  };

  const selectedDateLogs = getSelectedDateLogs();
  const modalDate = editingLog?.createdAt
    ? (editingLog.createdAt.toDate?.() || new Date(editingLog.createdAt))
    : selectedDate;

  // Format the selected date
  const formatSelectedDate = (date) => {
    const dayName = date.toLocaleDateString(undefined, { weekday: "long" });
    const monthName = date.toLocaleDateString(undefined, { month: "long" });
    const dayNum = date.getDate();
    return `${dayName}, ${monthName} ${dayNum}`;
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={Colors.primary} />
          <Text style={styles.loadingText}>Loading cooling logs...</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
          <Text style={styles.backArrow}>‹</Text>
        </TouchableOpacity>
        <View style={styles.headerContent}>
          <Text style={styles.title}>Cooling</Text>
          <Text style={styles.subtitle}>Temperature Logs</Text>
        </View>
      </View>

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

      <ScrollView
        style={styles.scrollView}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        showsVerticalScrollIndicator={false}
      >
        {/* Add New Log Section */}
        <View style={styles.addLogSection}>
          <TouchableOpacity style={styles.addLogCard} onPress={openAddModal}>
            <Ionicons name="add-circle" size={24} color={Colors.primary} />
            <Text style={styles.addLogText}>Add Cooling Log</Text>
          </TouchableOpacity>
        </View>

        {/* Today's Logs */}
        <View style={styles.logsSection}>
          <Text style={styles.sectionTitle}>Logs for Selected Date ({selectedDateLogs.length})</Text>
          
          {selectedDateLogs.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="snow-outline" size={48} color={Colors.textSecondary} />
              <Text style={styles.emptyText}>No cooling logs recorded for this date</Text>
              <Text style={styles.emptySubtext}>
                Tap "Add Cooling Log" to record temperature data
              </Text>
            </View>
          ) : (
            selectedDateLogs.map((log) => {
              const expanded = expandedLogId === log.id;
              return (
                <TouchableOpacity
                  key={log.id}
                  style={styles.logCard}
                  onPress={() => setExpandedLogId(expanded ? null : log.id)}
                  activeOpacity={0.85}
                  accessibilityLabel={expanded ? "Collapse cooling log" : "Expand cooling log"}
                >
                  <View style={styles.logHeader}>
                    <View style={styles.logInfo}>
                      <Text style={styles.logItemName} numberOfLines={1}>{log.item}</Text>
                      <Text style={styles.logMeta} numberOfLines={1}>{coolingSummary(log)}</Text>
                    </View>
                    <View style={styles.logActions}>
                      <TouchableOpacity
                        style={styles.editButton}
                        onPress={() => openEditModal(log)}
                        activeOpacity={0.7}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        accessibilityLabel="Edit log"
                      >
                        <Ionicons name="pencil" size={18} color={Colors.primary} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.editButton}
                        onPress={() => handleDeleteLog(log)}
                        activeOpacity={0.7}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        accessibilityLabel="Delete log"
                      >
                        <Ionicons name="trash-outline" size={18} color="#dc2626" />
                      </TouchableOpacity>
                    </View>
                  </View>
                  {expanded ? (
                    <View style={styles.expandedDetails}>
                      <Text style={styles.detailRow}>Start: <Text style={styles.temperatureValue}>{log.start_temp}°C</Text></Text>
                      <Text style={styles.detailRow}>Time: <Text style={styles.temperatureValue}>{log.cooling_time}</Text></Text>
                      <Text style={styles.detailRow}>Method: <Text style={styles.temperatureValue}>{log.method?.trim() ? log.method : "--"}</Text></Text>
                      <Text style={styles.detailRow}>End: <Text style={styles.temperatureValue}>{log.end_temp}°C</Text></Text>
                    </View>
                  ) : null}
                </TouchableOpacity>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* Add Log Modal */}
      <Modal
        visible={showAddModal}
        transparent
        animationType="slide"
        presentationStyle={Platform.OS === "ios" ? "overFullScreen" : undefined}
        onRequestClose={closeModal}
      >
        <SafeAreaView style={styles.modalSafeArea} edges={['bottom']}>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            style={{ flex: 1 }}
            keyboardVerticalOffset={Platform.OS === "ios" ? 0 : 0}
          >
            <View style={styles.overlay}>
              <TouchableOpacity style={styles.backdrop} onPress={closeModal} activeOpacity={1} />
              <View style={styles.modal}>
                {/* Header */}
                <View style={styles.modalHeader}>
                <View style={styles.titleContainer}>
                  <Text style={styles.modalTitle}>{editingLog ? "Edit Cooling Log" : "Add Cooling Log"}</Text>
                  <Text style={styles.date}>{formatSelectedDate(modalDate)}</Text>
                </View>
                <TouchableOpacity style={styles.closeButton} onPress={closeModal} activeOpacity={0.7}>
                  <Text style={styles.closeText}>×</Text>
                </TouchableOpacity>
                </View>

              {/* Form - Scrollable */}
              <View style={styles.scrollContainer}>
                <ScrollView
                  style={styles.modalScrollView}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={styles.modalScrollContent}
                  showsVerticalScrollIndicator={false}
                  onScroll={(event) => {
                    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
                    setScrollPosition(contentOffset.y);
                    setScrollContentHeight(contentSize.height);
                    setScrollViewHeight(layoutMeasurement.height);
                  }}
                  scrollEventThrottle={16}
                >
                <Text style={styles.label}>Food Item</Text>
                <TextInput
                  style={styles.input}
                  value={foodItem}
                  onChangeText={setFoodItem}
                  placeholder="Enter food item name"
                  placeholderTextColor={Colors.gray200}
                  autoFocus={!editingLog}
                />
                
                <Text style={[styles.label, { marginTop: Spacing.lg }]}>Start Temperature (°C)</Text>
                <TextInput
                  style={styles.input}
                  value={startTemp}
                  onChangeText={setStartTemp}
                  placeholder="Enter start temperature"
                  placeholderTextColor={Colors.gray200}
                  keyboardType="numeric"
                />
                
                <Text style={[styles.label, { marginTop: Spacing.lg }]}>Cooling Time</Text>
                <TextInput
                  style={styles.input}
                  value={coolingTime}
                  onChangeText={setCoolingTime}
                  placeholder="e.g., 2 hours"
                  placeholderTextColor={Colors.gray200}
                />
                
                <Text style={[styles.label, { marginTop: Spacing.lg }]}>Method</Text>
                <TextInput
                  style={styles.input}
                  value={method}
                  onChangeText={setMethod}
                  placeholder="e.g., blast chiller, ice bath"
                  placeholderTextColor={Colors.gray200}
                />
                
                <Text style={[styles.label, { marginTop: Spacing.lg }]}>End Temperature (°C)</Text>
                <TextInput
                  style={styles.input}
                  value={endTemp}
                  onChangeText={setEndTemp}
                  placeholder="Enter end temperature"
                  placeholderTextColor={Colors.gray200}
                    keyboardType="numeric"
                  />
                  </ScrollView>
                  {/* Custom Scrollbar */}
                  {scrollContentHeight > scrollViewHeight && (
                    <View style={styles.scrollbarTrack} pointerEvents="none">
                      <View 
                        style={[
                          styles.scrollbarThumb,
                          {
                            height: Math.max(30, (scrollViewHeight / scrollContentHeight) * scrollViewHeight),
                            top: (scrollPosition / (scrollContentHeight - scrollViewHeight)) * (scrollViewHeight - Math.max(30, (scrollViewHeight / scrollContentHeight) * scrollViewHeight)) || 0,
                          }
                        ]} 
                      />
                    </View>
                  )}
                </View>

              {/* Footer - Save Button */}
                <View style={styles.modalFooter}>
                <Button 
                  onPress={handleSaveLog} 
                  disabled={!foodItem.trim() || !startTemp.trim() || !coolingTime.trim() || !endTemp.trim() || saving} 
                  loading={saving}
                  fullWidth 
                  size="lg"
                >
                  {editingLog ? "Save Changes" : "Save Log"}
                </Button>
                </View>
              </View>
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>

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
  scrollView: {
    flex: 1,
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
    marginBottom: Spacing.md,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    padding: Spacing.md,
  },
  logHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  logInfo: {
    flex: 1,
  },
  logItemName: {
    fontSize: 16,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    marginBottom: 2,
  },
  logMeta: {
    marginTop: 2,
    fontSize: 13,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
  },
  logActions: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: Spacing.sm,
    gap: 6,
  },
  editButton: {
    padding: Spacing.xs,
    backgroundColor: "#F4F7FF",
    borderRadius: 10,
  },
  expandedDetails: {
    marginTop: Spacing.sm,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: "#e2e8f0",
    gap: 4,
  },
  detailRow: {
    fontSize: 13,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
  },
  temperatureValue: {
    fontSize: 13,
    fontFamily: Typography.fontBold,
    color: Colors.textPrimary,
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
    maxHeight: SCREEN_HEIGHT * 0.85,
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
  scrollFade: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    height: 40,
    backgroundColor: "rgba(255, 255, 255, 0.95)",
    borderTopWidth: 1,
    borderTopColor: "rgba(0, 0, 0, 0.15)",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 4,
    justifyContent: "center",
    alignItems: "center",
  },
  scrollIndicator: {
    marginTop: 4,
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
  input: {
    fontSize: Typography.lg,
    fontWeight: "600",
    color: Colors.textPrimary,
    paddingVertical: Spacing.sm,
    paddingHorizontal: 0,
    borderBottomWidth: 1,
    borderBottomColor: Colors.borderLight,
  },
  modalFooter: {
    paddingTop: Spacing.md,
    paddingBottom: Spacing.xl,
    borderTopWidth: 1,
    borderTopColor: Colors.borderLight,
    backgroundColor: Colors.background,
  },
});

