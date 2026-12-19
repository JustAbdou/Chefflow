import React, { useState, useEffect, useMemo, useCallback, useRef } from "react"
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  Alert,
} from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { Ionicons } from "@expo/vector-icons"
import DateTimePickerModal from "react-native-modal-datetime-picker"
import { onSnapshot, query, where } from "firebase/firestore"
import { Colors } from "../../constants/Colors"
import { Typography } from "../../constants/Typography"
import { Spacing } from "../../constants/Spacing"
import useNavigationBar from "../../hooks/useNavigationBar"
import { getAndroidTitleMargin } from "../../utils/responsive"
import { useRestaurant } from "../../contexts/RestaurantContext"
import { getRestaurantCollection } from "../../utils/firestoreHelpers"
import {
  CLEANING_FREQUENCIES,
  addPeriod,
  buildCleaningRows,
  completionCaption,
  formatPeriodLabel,
  frequencyLabel,
  isCurrentPeriod,
  mapCleaningLog,
  nextPeriodAllowed,
  periodQuery,
  tasksDueForPeriod,
} from "../../utils/cleaningHelpers"
import { reconcileCleaningPeriod, setCleaningCompleted } from "../../utils/cleaningSync"

export default function CleaningChecklistScreen({ navigation }) {
  const { restaurantId } = useRestaurant()
  const [taskDefs, setTaskDefs] = useState([])
  const [logs, setLogs] = useState([])
  const [logsReady, setLogsReady] = useState(false)
  const [readyToken, setReadyToken] = useState("")
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [frequency, setFrequency] = useState("daily")
  const [selectedDate, setSelectedDate] = useState(() => new Date())
  const [showDatePicker, setShowDatePicker] = useState(false)
  const seenRestaurantRef = useRef(null)
  const tasksRef = useRef([])
  const pendingRef = useRef(new Set())

  const navigationBar = useNavigationBar()
  navigationBar.useHidden()

  if (seenRestaurantRef.current !== restaurantId) {
    const previous = seenRestaurantRef.current
    seenRestaurantRef.current = restaurantId
    if (previous) {
      setTaskDefs([])
      setLogs([])
      setLogsReady(false)
      setReadyToken("")
      setLoading(true)
    }
  }

  tasksRef.current = taskDefs

  const period = useMemo(
    () => buildCleaningRows({ frequency, date: selectedDate, tasks: taskDefs, logs }),
    [frequency, selectedDate, taskDefs, logs]
  )
  const canGoForward = nextPeriodAllowed(frequency, selectedDate)
  const progress = period.total === 0 ? 0 : Math.round((period.done / period.total) * 100)

  useEffect(() => {
    if (!restaurantId) {
      setTaskDefs([])
      setLoading(false)
      return undefined
    }
    const unsub = onSnapshot(
      getRestaurantCollection(restaurantId, "cleaningTasks"),
      (snap) => {
        setTaskDefs(snap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() })))
        setLoading(false)
        setRefreshing(false)
      },
      () => {
        setTaskDefs([])
        setLoading(false)
      }
    )
    return () => unsub()
  }, [restaurantId])

  useEffect(() => {
    if (!restaurantId) {
      setLogs([])
      setLogsReady(false)
      return undefined
    }
    let active = true
    const { field, value } = periodQuery(frequency, selectedDate)
    const token = `${restaurantId}|${frequency}|${value}`
    setLogs([])
    setLogsReady(false)
    setReadyToken("")
    const unsub = onSnapshot(
      query(getRestaurantCollection(restaurantId, "cleaningTaskLogs"), where(field, "==", value)),
      (snap) => {
        if (!active) return
        setLogs(snap.docs.map(mapCleaningLog))
        setLogsReady(true)
        setReadyToken(token)
      },
      () => {
        if (!active) return
        setLogs([])
        setLogsReady(true)
        setReadyToken(token)
      }
    )
    return () => {
      active = false
      unsub()
    }
  }, [restaurantId, frequency, selectedDate])

  useEffect(() => {
    const token = `${restaurantId}|${frequency}|${periodQuery(frequency, selectedDate).value}`
    if (!restaurantId || !logsReady || readyToken !== token || !isCurrentPeriod(frequency, selectedDate)) return undefined
    const dueTasks = tasksDueForPeriod(tasksRef.current, frequency, selectedDate)
    reconcileCleaningPeriod({
      restaurantId,
      frequency,
      date: selectedDate,
      dueTasks,
      logs,
    }).catch((error) => {
      console.warn("Cleaning roster sync failed:", error?.message || error)
    })
    return undefined
  }, [restaurantId, frequency, selectedDate, logs, logsReady, readyToken, taskDefs])

  const onRefresh = useCallback(() => {
    setRefreshing(true)
    setTimeout(() => setRefreshing(false), 400)
  }, [])

  const shiftPeriod = (delta) => {
    if (delta > 0 && !canGoForward) return
    setSelectedDate((current) => addPeriod(frequency, current, delta))
  }

  const toggleComplete = async (row) => {
    if (!restaurantId || pendingRef.current.has(row.id)) return
    pendingRef.current.add(row.id)
    try {
      await setCleaningCompleted({
        restaurantId,
        task: row.task,
        frequency,
        date: selectedDate,
        completed: !row.completed,
        roster: period.current,
      })
    } catch (error) {
      console.warn("Cleaning completion failed:", error?.message || error)
      Alert.alert("Could not update", "The task was not saved. Try again.")
    } finally {
      pendingRef.current.delete(row.id)
    }
  }

  const progressText = period.total === 0
    ? "Nothing scheduled"
    : `${period.done} of ${period.total} complete${period.overdue ? ` · ${period.overdue} overdue` : ""}`

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 100 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} tintColor={Colors.primary} />
        }
      >
        <View style={styles.header}>
          <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()} activeOpacity={0.7}>
            <Text style={styles.backArrow}>‹</Text>
          </TouchableOpacity>
          <View style={styles.headerContent}>
            <Text style={styles.title}>Cleaning Checklist</Text>
            <Text style={styles.subtitle}>Daily, weekly and monthly</Text>
          </View>
        </View>

        <View style={styles.segment}>
          {CLEANING_FREQUENCIES.map((item) => {
            const selected = item === frequency
            return (
              <TouchableOpacity
                key={item}
                style={[styles.segmentBtn, selected && styles.segmentBtnOn]}
                onPress={() => setFrequency(item)}
                activeOpacity={0.85}
              >
                <Text style={[styles.segmentText, selected && styles.segmentTextOn]}>{frequencyLabel(item)}</Text>
              </TouchableOpacity>
            )
          })}
        </View>

        <View style={styles.progressBlock}>
          <Text style={styles.progressText}>{progressText}</Text>
          {period.total > 0 ? (
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${progress}%` }]} />
            </View>
          ) : null}
        </View>

        <View style={styles.periodNav}>
          <TouchableOpacity style={styles.navBtn} onPress={() => shiftPeriod(-1)} activeOpacity={0.7}>
            <Ionicons name="chevron-back" size={22} color={Colors.primary} />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.periodCenter}
            onPress={() => {
              if (frequency === "daily") setShowDatePicker(true)
            }}
            activeOpacity={frequency === "daily" ? 0.85 : 1}
          >
            <Text style={styles.periodLabel}>{period.current ? "Current" : "Earlier"}</Text>
            <Text style={styles.periodValue}>{formatPeriodLabel(frequency, selectedDate)}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.navBtn}
            onPress={() => shiftPeriod(1)}
            disabled={!canGoForward}
            activeOpacity={0.7}
          >
            <Ionicons name="chevron-forward" size={22} color={canGoForward ? Colors.primary : Colors.gray300} />
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          style={styles.manageBtn}
          onPress={() => navigation.navigate("CleaningManageTasks")}
          activeOpacity={0.85}
        >
          <Ionicons name="settings-outline" size={22} color={Colors.primary} />
          <Text style={styles.manageBtnText}>Manage tasks</Text>
          <Ionicons name="chevron-forward" size={20} color={Colors.gray400} style={{ marginLeft: "auto" }} />
        </TouchableOpacity>

        <View style={styles.section}>
          {loading ? (
            <ActivityIndicator size="large" style={{ marginTop: 32 }} color={Colors.primary} />
          ) : period.rows.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons name="sparkles-outline" size={40} color={Colors.gray400} />
              <Text style={styles.emptyTitle}>No {frequencyLabel(frequency).toLowerCase()} tasks</Text>
              <Text style={styles.emptySub}>
                Use Manage tasks to add a {frequencyLabel(frequency).toLowerCase()} task.
              </Text>
            </View>
          ) : (
            <View style={styles.tasksContainer}>
              {period.rows.map((row) => {
                const caption = completionCaption(row)
                return (
                  <TouchableOpacity
                    key={row.id}
                    style={[styles.taskCard, row.overdue && styles.taskCardOverdue]}
                    onPress={() => toggleComplete(row)}
                    activeOpacity={0.75}
                  >
                    <View style={styles.taskLeft}>
                      {row.completed ? (
                        <Ionicons name="checkmark-circle" size={26} color={Colors.success} style={styles.check} />
                      ) : (
                        <Ionicons
                          name={row.overdue ? "alert-circle-outline" : "ellipse-outline"}
                          size={26}
                          color={row.overdue ? Colors.warning : "#94a3b8"}
                          style={styles.check}
                        />
                      )}
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.taskName, row.completed && styles.taskNameDone]} numberOfLines={2}>
                          {row.taskName}
                        </Text>
                        {caption ? (
                          <Text style={[styles.taskMeta, row.overdue && styles.taskMetaOverdue]} numberOfLines={1}>
                            {caption}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  </TouchableOpacity>
                )
              })}
            </View>
          )}
        </View>
      </ScrollView>

      <DateTimePickerModal
        isVisible={showDatePicker}
        mode="date"
        date={selectedDate}
        onConfirm={(date) => {
          setSelectedDate(date)
          setShowDatePicker(false)
        }}
        onCancel={() => setShowDatePicker(false)}
        maximumDate={new Date()}
        themeVariant="light"
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: "#fff" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
    paddingBottom: Spacing.sm,
  },
  backButton: { padding: Spacing.xs, marginRight: Spacing.sm },
  backArrow: { fontSize: 32, color: Colors.textPrimary, fontWeight: "300" },
  headerContent: { flex: 1 },
  title: { fontSize: 24, fontFamily: Typography.fontBold, color: Colors.textPrimary },
  subtitle: { fontSize: 15, fontFamily: Typography.fontRegular, color: Colors.textSecondary, marginTop: 4 },
  segment: {
    flexDirection: "row",
    marginHorizontal: Spacing.lg,
    marginTop: Spacing.md,
    backgroundColor: "#f1f5f9",
    borderRadius: 14,
    padding: 4,
  },
  segmentBtn: { flex: 1, alignItems: "center", paddingVertical: 10, borderRadius: 11 },
  segmentBtnOn: { backgroundColor: Colors.primary },
  segmentText: { fontFamily: Typography.fontMedium, fontSize: 14, color: Colors.textSecondary },
  segmentTextOn: { color: "#fff", fontFamily: Typography.fontBold },
  progressBlock: { marginHorizontal: Spacing.lg, marginTop: Spacing.md },
  progressText: { fontFamily: Typography.fontMedium, fontSize: 14, color: Colors.textSecondary, marginBottom: 8 },
  progressTrack: { height: 8, borderRadius: 8, backgroundColor: Colors.gray200, overflow: "hidden" },
  progressFill: { height: 8, borderRadius: 8, backgroundColor: Colors.primary },
  periodNav: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: Spacing.lg,
    marginTop: Spacing.md,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    backgroundColor: "#f8fafc",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  navBtn: { padding: Spacing.sm },
  periodCenter: { flex: 1, alignItems: "center" },
  periodLabel: { fontSize: 12, fontFamily: Typography.fontRegular, color: Colors.textSecondary },
  periodValue: { fontSize: 16, fontFamily: Typography.fontSemiBold, color: Colors.textPrimary, marginTop: 2, textAlign: "center" },
  manageBtn: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: Spacing.lg,
    marginTop: Spacing.md,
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
  section: { paddingHorizontal: Spacing.lg },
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
  tasksContainer: { gap: Spacing.md },
  taskCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F9FAFB",
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: Spacing.md,
  },
  taskCardOverdue: { backgroundColor: "#FFF7ED", borderWidth: 1, borderColor: "#FDBA74" },
  taskLeft: { flexDirection: "row", alignItems: "center", flex: 1 },
  check: { marginRight: 12 },
  taskName: { fontFamily: Typography.fontBold, fontSize: 17, color: Colors.textPrimary },
  taskNameDone: { textDecorationLine: "line-through", opacity: 0.65 },
  taskMeta: { fontSize: 12, color: Colors.textSecondary, marginTop: 4 },
  taskMetaOverdue: { color: Colors.warning, fontFamily: Typography.fontMedium },
})
