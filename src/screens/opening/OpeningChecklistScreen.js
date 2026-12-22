import React, { useState, useEffect, useMemo, useRef } from "react";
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
import { Colors } from "../../constants/Colors";
import { Typography } from "../../constants/Typography";
import { Spacing } from "../../constants/Spacing";
import useNavigationBar from "../../hooks/useNavigationBar";
import { getAndroidTitleMargin } from "../../utils/responsive";
import {
  addDoc,
  serverTimestamp,
  onSnapshot,
  setDoc,
  query,
  where,
} from "firebase/firestore";
import { useRestaurant } from "../../contexts/RestaurantContext";
import { getRestaurantCollection, getRestaurantDoc } from "../../utils/firestoreHelpers";
import { auth } from "../../../firebase";
import { getFormattedTodayDate } from "../../utils/dateUtils";
import DateTimePickerModal from "react-native-modal-datetime-picker";
import { getLocalDateKey } from "../../utils/cleaningHelpers";
import ChecklistProgress from "../../components/checklist/ChecklistProgress";
import ChecklistTaskRow from "../../components/checklist/ChecklistTaskRow";

export default function OpeningChecklistScreen({ navigation }) {
  const { restaurantId } = useRestaurant();
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [currentDate, setCurrentDate] = useState("");
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [logsForDate, setLogsForDate] = useState({});
  const [modalVisible, setModalVisible] = useState(false);
  const [taskName, setTaskName] = useState("");
  const pendingRef = useRef(new Set());

  // Hide Android navigation bar
  const navigationBar = useNavigationBar();
  navigationBar.useHidden(); // Use hidden mode for complete immersion

  useEffect(() => {
    setCurrentDate(getFormattedTodayDate());
    console.log("🏪 Restaurant ID from context:", restaurantId);
    console.log("👤 Current user:", auth.currentUser?.uid);
  }, []);

  const dateKey = useMemo(() => getLocalDateKey(selectedDate), [selectedDate]);
  const completedCount = useMemo(
    () => tasks.filter((task) => logsForDate[task.id]?.completed === true).length,
    [tasks, logsForDate]
  );

  // Subscribe to opening tasks (definitions) in real time
  useEffect(() => {
    if (!restaurantId) {
      setTasks([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setLoading(true);
    const unsub = onSnapshot(
      getRestaurantCollection(restaurantId, "openinglist"),
      (snapshot) => {
        const fetched = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            title: data.name || "",
          };
        });
        setTasks(fetched);
        setLoading(false);
        setRefreshing(false);
      },
      () => {
        setTasks([]);
        setLoading(false);
        setRefreshing(false);
      }
    );
    return () => unsub();
  }, [restaurantId]);

  // Listen for daily completion logs for the selected date
  useEffect(() => {
    if (!restaurantId) {
      setLogsForDate({});
      return;
    }
    const logsQuery = query(
      getRestaurantCollection(restaurantId, "openingChecklistLogs"),
      where("date", "==", dateKey)
    );
    const unsub = onSnapshot(
      logsQuery,
      (snap) => {
        const byTaskId = {};
        snap.docs.forEach((d) => {
          const data = d.data();
          if (data.taskId) byTaskId[data.taskId] = data;
        });
        setLogsForDate(byTaskId);
      },
      () => setLogsForDate({})
    );
    return () => unsub();
  }, [restaurantId, dateKey]);

  // Pull to refresh handler
  const onRefresh = async () => {
    setRefreshing(true);
    // data will be refreshed automatically by onSnapshot; we just flip the spinner off shortly
    setTimeout(() => setRefreshing(false), 300);
  };

  const handleAddTask = async () => {
    if (!restaurantId || !auth.currentUser || !taskName.trim()) return;
    try {
      await addDoc(getRestaurantCollection(restaurantId, "openinglist"), {
        createdAt: serverTimestamp(),
        createdBy: auth.currentUser.uid,
        name: taskName.trim(),
        done: false,
        restaurantId,
        completedAt: null,
      });
      setTaskName("");
      setModalVisible(false);
      await fetchTasks();
    } catch (e) {
      console.error("Error adding opening task:", e);
    }
  };

  // Toggle completion for a task on the selected date
  const toggleTaskDone = async (task) => {
    if (!restaurantId || !auth.currentUser || pendingRef.current.has(task.id)) return;
    pendingRef.current.add(task.id);
    const existing = logsForDate[task.id];
    const nextCompleted = !(existing && existing.completed === true);
    try {
      const logRef = getRestaurantDoc(
        restaurantId,
        "openingChecklistLogs",
        `${dateKey}_${task.id}`
      );
      await setDoc(
        logRef,
        {
          taskId: task.id,
          taskName: task.title,
          date: dateKey,
          completed: nextCompleted,
          completedAt: nextCompleted ? serverTimestamp() : null,
          completedBy: nextCompleted ? auth.currentUser.uid : null,
        },
        { merge: true }
      );
    } catch (e) {
      console.error("Error updating opening task log:", e);
      Alert.alert("Could not update", "The task was not saved. Try again.");
    } finally {
      pendingRef.current.delete(task.id);
    }
  };

  const formatSelectedDate = (date) => {
    const dayName = date.toLocaleDateString("en-US", { weekday: "long" });
    const monthName = date.toLocaleDateString("en-US", { month: "long" });
    const dayNum = date.getDate();
    return `${dayName}, ${monthName} ${dayNum}`;
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 100 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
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
            <Text style={styles.title}>Opening Checklist</Text>
            <Text style={styles.subtitle}>{currentDate}</Text>
          </View>
        </View>

        {!loading ? (
          <ChecklistProgress
            done={completedCount}
            total={tasks.length}
            emptyText="No opening tasks"
          />
        ) : null}

        <TouchableOpacity
          style={styles.dateSelector}
          onPress={() => setShowDatePicker(true)}
          activeOpacity={0.85}
        >
          <View style={styles.dateLeft}>
            <Ionicons name="calendar-outline" size={24} color={Colors.primary} />
            <View style={styles.dateInfo}>
              <Text style={styles.dateLabel}>Selected date</Text>
              <Text style={styles.dateValue}>{formatSelectedDate(selectedDate)}</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={20} color="#6B7280" />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.manageBtn}
          onPress={() => navigation.navigate("OpeningChecklistManageTasks")}
          activeOpacity={0.85}
        >
          <Ionicons name="settings-outline" size={22} color={Colors.primary} />
          <Text style={styles.manageBtnText}>Manage tasks</Text>
          <Ionicons
            name="chevron-forward"
            size={20}
            color={Colors.gray400}
            style={{ marginLeft: "auto" }}
          />
        </TouchableOpacity>

        {/* Tasks List */}
        <View style={styles.section}>
          {loading ? (
            <ActivityIndicator size="large" style={{ marginTop: 32 }} color={Colors.primary} />
          ) : tasks.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons name="sunny-outline" size={40} color={Colors.gray400} />
              <Text style={styles.emptyTitle}>No opening tasks</Text>
              <Text style={styles.emptySub}>Use Manage tasks to add an opening task.</Text>
            </View>
          ) : (
            <View style={styles.tasksContainer}>
              {tasks.map((task) => (
                <ChecklistTaskRow
                  key={task.id}
                  title={task.title}
                  completed={logsForDate[task.id]?.completed === true}
                  onPress={() => toggleTaskDone(task)}
                />
              ))}
            </View>
          )}
        </View>
      </ScrollView>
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
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
    paddingBottom: Spacing.sm,
  },
  backButton: {
    padding: Spacing.xs,
    marginRight: Spacing.sm,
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
  },
  subtitle: {
    fontSize: 15,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    marginTop: 4,
  },
  section: {
    paddingHorizontal: Spacing.lg,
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
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  dateLeft: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
  dateInfo: {
    marginLeft: Spacing.md,
  },
  dateLabel: {
    fontSize: 13,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    marginBottom: 2,
  },
  dateValue: {
    fontSize: 16,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
  },
  emptyBox: {
    alignItems: "center",
    paddingVertical: Spacing.xl * 1.5,
    paddingHorizontal: Spacing.lg,
    backgroundColor: "#F9FAFB",
    borderRadius: 16,
  },
  emptyTitle: {
    marginTop: Spacing.md,
    fontFamily: Typography.fontBold,
    fontSize: 17,
    color: Colors.textPrimary,
    textAlign: "center",
  },
  emptySub: {
    marginTop: Spacing.sm,
    fontSize: 14,
    color: Colors.textSecondary,
    textAlign: "center",
    lineHeight: 20,
  },
  tasksContainer: {
    gap: Spacing.md,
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
    marginBottom: Spacing.lg,
    gap: 10,
  },
  manageBtnText: { fontFamily: Typography.fontBold, fontSize: 16, color: Colors.textPrimary },
});
