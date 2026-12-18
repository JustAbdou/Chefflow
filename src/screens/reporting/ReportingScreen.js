import React, { useEffect, useMemo, useState, useCallback, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { onSnapshot, query, where, documentId, Timestamp } from "firebase/firestore";
import { useIsFocused } from "@react-navigation/native";
import { useRestaurant } from "../../contexts/RestaurantContext";
import { getRestaurantCollection } from "../../utils/firestoreHelpers";
import {
  buildNoDeliveryByDateKeyFromDocs,
  buildWeeklyComplianceReport,
  formatWeekRangeLabel,
  getMondayOfWeek,
  getWeekDateKeys,
} from "../../utils/reportingHelpers";
import { DELIVERY_DAY_STATUS_COLLECTION } from "../../utils/deliveryDayStatus";
import { Colors, Spacing, Typography } from "../../constants";
import { getAndroidTitleMargin } from "../../utils/responsive";
import useNavigationBar from "../../hooks/useNavigationBar";

function masterFridgesFromSnapshot(snap) {
  const byKey = new Map();
  snap.forEach((docSnap) => {
    if (docSnap.id === "fridges") {
      const data = docSnap.data();
      const arr = data.array || data.names || [];
      arr.forEach((item, index) => {
        const name = typeof item === "string" ? item : (item?.fridgeName || item?.name || "");
        const fridgeType = typeof item === "object" && item ? (item.fridgeType || "fridge") : "fridge";
        if (!name) return;
        const key = name.toLowerCase();
        if (!byKey.has(key)) byKey.set(key, { id: `fridges-${index}`, fridgeName: name, fridgeType });
      });
      return;
    }
    const data = docSnap.data();
    const name = data.fridgeName || data.name || docSnap.id;
    const key = String(name || "").toLowerCase();
    if (name && !byKey.has(key)) {
      byKey.set(key, { id: docSnap.id, fridgeName: name, fridgeType: data.fridgeType || "fridge" });
    }
  });
  return Array.from(byKey.values());
}

function weekBounds(weekMonday) {
  const start = new Date(weekMonday);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

export default function ReportingScreen() {
  const { restaurantId } = useRestaurant();
  const isFocused = useIsFocused();
  const navigationBar = useNavigationBar();
  navigationBar.useHidden();

  const [weekMonday, setWeekMonday] = useState(() => getMondayOfWeek(new Date()));
  const [refreshing, setRefreshing] = useState(false);
  const [loadingReport, setLoadingReport] = useState(true);

  const [openingTaskIds, setOpeningTaskIds] = useState(() => new Set());
  const [closingTaskIds, setClosingTaskIds] = useState(() => new Set());
  const [openingLogsByDate, setOpeningLogsByDate] = useState({});
  const [closingLogsByDate, setClosingLogsByDate] = useState({});
  const [fridgeLogDocs, setFridgeLogDocs] = useState([]);
  const [masterFridges, setMasterFridges] = useState([]);
  const [deliveryLogDocs, setDeliveryLogDocs] = useState([]);
  const [deliveryStatusDocs, setDeliveryStatusDocs] = useState([]);
  const [coolingReheatingDocs, setCoolingReheatingDocs] = useState([]);

  const todayMonday = getMondayOfWeek(new Date());
  const canGoNextWeek = weekMonday.getTime() < todayMonday.getTime();

  const weekKeys = useMemo(() => getWeekDateKeys(weekMonday), [weekMonday]);
  const weekStartKey = weekKeys[0];
  const weekEndKey = weekKeys[6];
  const seenRestaurantRef = useRef(null);
  const seenWeekRef = useRef(weekStartKey);
  const reportUnsubRef = useRef(() => {});
  const reportKeyRef = useRef("");

  if (seenRestaurantRef.current !== restaurantId) {
    const previousRestaurantId = seenRestaurantRef.current;
    seenRestaurantRef.current = restaurantId;
    if (previousRestaurantId) {
      setOpeningTaskIds(new Set());
      setClosingTaskIds(new Set());
      setOpeningLogsByDate({});
      setClosingLogsByDate({});
      setFridgeLogDocs([]);
      setMasterFridges([]);
      setDeliveryLogDocs([]);
      setDeliveryStatusDocs([]);
      setCoolingReheatingDocs([]);
      setLoadingReport(true);
    }
  }

  if (seenWeekRef.current !== weekStartKey) {
    seenWeekRef.current = weekStartKey;
    setLoadingReport(true);
  }

  useEffect(() => {
    return () => {
      reportUnsubRef.current();
      reportUnsubRef.current = () => {};
      reportKeyRef.current = "";
    };
  }, [restaurantId, weekStartKey]);

  useEffect(() => {
    if (!isFocused || !restaurantId) return undefined;
    const key = `${restaurantId}|${weekStartKey}`;
    if (reportKeyRef.current === key) return undefined;
    reportUnsubRef.current();

    let alive = true;
    const pending = new Set([
      "opening",
      "closing",
      "openingLogs",
      "closingLogs",
      "fridges",
      "fridgeLogs",
      "delivery",
      "cooling",
      "deliveryStatus",
    ]);
    setLoadingReport(true);
    const markReady = (key) => {
      if (!alive) return;
      pending.delete(key);
      if (pending.size === 0) setLoadingReport(false);
    };
    const { start, end } = weekBounds(weekMonday);
    const startStamp = Timestamp.fromDate(start);
    const endStamp = Timestamp.fromDate(end);
    const logsInWeek = (collectionName) => query(
      getRestaurantCollection(restaurantId, collectionName),
      where("createdAt", ">=", startStamp),
      where("createdAt", "<=", endStamp)
    );

    const unsubscribers = [
      onSnapshot(
        getRestaurantCollection(restaurantId, "openinglist"),
        (snap) => {
          if (!alive) return;
          setOpeningTaskIds(new Set(snap.docs.map((docSnap) => docSnap.id)));
          markReady("opening");
        },
        () => {
          if (!alive) return;
          setOpeningTaskIds(new Set());
          markReady("opening");
        }
      ),
      onSnapshot(
        getRestaurantCollection(restaurantId, "closinglist"),
        (snap) => {
          if (!alive) return;
          setClosingTaskIds(new Set(snap.docs.map((docSnap) => docSnap.id)));
          markReady("closing");
        },
        () => {
          if (!alive) return;
          setClosingTaskIds(new Set());
          markReady("closing");
        }
      ),
      onSnapshot(
        query(
          getRestaurantCollection(restaurantId, "openingChecklistLogs"),
          where("date", ">=", weekStartKey),
          where("date", "<=", weekEndKey)
        ),
        (snap) => {
          if (!alive) return;
          const byDate = {};
          snap.forEach((docSnap) => {
            const data = docSnap.data();
            if (!data.date || !data.taskId) return;
            if (!byDate[data.date]) byDate[data.date] = {};
            byDate[data.date][data.taskId] = data.completed === true;
          });
          setOpeningLogsByDate(byDate);
          markReady("openingLogs");
        },
        () => {
          if (!alive) return;
          setOpeningLogsByDate({});
          markReady("openingLogs");
        }
      ),
      onSnapshot(
        query(
          getRestaurantCollection(restaurantId, "closingChecklistLogs"),
          where("date", ">=", weekStartKey),
          where("date", "<=", weekEndKey)
        ),
        (snap) => {
          if (!alive) return;
          const byDate = {};
          snap.forEach((docSnap) => {
            const data = docSnap.data();
            if (!data.date || !data.taskId) return;
            if (!byDate[data.date]) byDate[data.date] = {};
            byDate[data.date][data.taskId] = data.completed === true;
          });
          setClosingLogsByDate(byDate);
          markReady("closingLogs");
        },
        () => {
          if (!alive) return;
          setClosingLogsByDate({});
          markReady("closingLogs");
        }
      ),
      onSnapshot(
        getRestaurantCollection(restaurantId, "fridges"),
        (snap) => {
          if (!alive) return;
          setMasterFridges(masterFridgesFromSnapshot(snap));
          markReady("fridges");
        },
        () => {
          if (!alive) return;
          setMasterFridges([]);
          markReady("fridges");
        }
      ),
      onSnapshot(
        logsInWeek("fridgelogs"),
        (snap) => {
          if (!alive) return;
          setFridgeLogDocs(snap.docs);
          markReady("fridgeLogs");
        },
        () => {
          if (!alive) return;
          setFridgeLogDocs([]);
          markReady("fridgeLogs");
        }
      ),
      onSnapshot(
        logsInWeek("deliverylogs"),
        (snap) => {
          if (!alive) return;
          setDeliveryLogDocs(snap.docs);
          markReady("delivery");
        },
        () => {
          if (!alive) return;
          setDeliveryLogDocs([]);
          markReady("delivery");
        }
      ),
      onSnapshot(
        logsInWeek("coolingreheating"),
        (snap) => {
          if (!alive) return;
          setCoolingReheatingDocs(snap.docs);
          markReady("cooling");
        },
        () => {
          if (!alive) return;
          setCoolingReheatingDocs([]);
          markReady("cooling");
        }
      ),
      onSnapshot(
        query(
          getRestaurantCollection(restaurantId, DELIVERY_DAY_STATUS_COLLECTION),
          where(documentId(), "in", weekKeys)
        ),
        (snap) => {
          if (!alive) return;
          setDeliveryStatusDocs(snap.docs);
          markReady("deliveryStatus");
        },
        () => {
          if (!alive) return;
          setDeliveryStatusDocs([]);
          markReady("deliveryStatus");
        }
      ),
    ];

    reportKeyRef.current = key;
    reportUnsubRef.current = () => {
      alive = false;
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
    return undefined;
  }, [isFocused, restaurantId, weekMonday, weekStartKey, weekEndKey, weekKeys]);

  const noDeliveryByDateKey = useMemo(
    () => buildNoDeliveryByDateKeyFromDocs(deliveryStatusDocs),
    [deliveryStatusDocs]
  );

  const report = useMemo(
    () =>
      buildWeeklyComplianceReport({
        weekMonday,
        openingTaskIds,
        closingTaskIds,
        openingLogsByDate,
        closingLogsByDate,
        masterFridges,
        fridgelogDocs: fridgeLogDocs,
        deliveryLogDocs,
        noDeliveryByDateKey,
        coolingReheatingDocs,
      }),
    [
      weekMonday,
      openingTaskIds,
      closingTaskIds,
      openingLogsByDate,
      closingLogsByDate,
      masterFridges,
      fridgeLogDocs,
      deliveryLogDocs,
      noDeliveryByDateKey,
      coolingReheatingDocs,
    ]
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 400);
  }, []);

  const goPrevWeek = () => {
    const d = new Date(weekMonday);
    d.setDate(d.getDate() - 7);
    setWeekMonday(d);
  };

  const goNextWeek = () => {
    if (!canGoNextWeek) return;
    const d = new Date(weekMonday);
    d.setDate(d.getDate() + 7);
    const nextMonday = getMondayOfWeek(d);
    if (nextMonday.getTime() > getMondayOfWeek(new Date()).getTime()) return;
    setWeekMonday(nextMonday);
  };

  const scoreRounded = Math.round(report.scorePercent);
  const missedCount = report.totalUnits - report.completedUnits;

  if (!restaurantId) {
    return (
      <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
        <View style={styles.centered}>
          <Text style={styles.muted}>Select a restaurant to view reporting.</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }
      >
        <View style={styles.weekNav}>
          <TouchableOpacity style={styles.weekNavBtn} onPress={goPrevWeek} activeOpacity={0.7}>
            <Ionicons name="chevron-back" size={22} color={Colors.primary} />
          </TouchableOpacity>
          <View style={styles.weekNavCenter}>
            <Text style={styles.weekNavLabel}>Week of</Text>
            <Text style={styles.weekNavRange}>{formatWeekRangeLabel(weekMonday)}</Text>
          </View>
          <TouchableOpacity
            style={[styles.weekNavBtn, !canGoNextWeek && styles.weekNavBtnDisabled]}
            onPress={goNextWeek}
            disabled={!canGoNextWeek}
            activeOpacity={0.7}
          >
            <Ionicons
              name="chevron-forward"
              size={22}
              color={canGoNextWeek ? Colors.primary : Colors.gray300}
            />
          </TouchableOpacity>
        </View>

        {loadingReport ? (
          <View style={styles.loadingBlock}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <Text style={styles.muted}>Loading this week's report</Text>
          </View>
        ) : (
        <>
        <View style={styles.scoreCard}>
          <Text style={styles.scoreCardLabel}>Weekly score</Text>
          <Text style={styles.scoreValue}>{scoreRounded}%</Text>
          <Text style={styles.scoreDetail}>
            {report.completedUnits} of {report.totalUnits} tasks completed
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Summary</Text>
          <View style={styles.summaryCard}>
            <View style={styles.summaryRow}>
              <Ionicons name="checkmark-circle" size={20} color={Colors.success} />
              <Text style={styles.summaryText}>
                {report.completedUnits} completed task{report.completedUnits === 1 ? "" : "s"} this week
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Ionicons name="alert-circle-outline" size={20} color={Colors.warning} />
              <Text style={styles.summaryText}>
                {missedCount} missed task{missedCount === 1 ? "" : "s"} this week
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>This week overview</Text>
          {report.days.map((day) => (
            <View key={day.dateKey} style={styles.dayRow}>
              <View style={styles.dayRowLeft}>
                <Text
                  style={styles.dayWeekday}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                >
                  {day.weekday}
                </Text>
                <Text style={styles.dayDate} numberOfLines={1}>
                  {day.shortLabel}
                </Text>
              </View>
              <View style={styles.pills}>
                <View style={[styles.pill, day.opening ? styles.pillOk : styles.pillMiss]}>
                  <Text
                    style={styles.pillText}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    Opening
                  </Text>
                </View>
                <View style={[styles.pill, day.closing ? styles.pillOk : styles.pillMiss]}>
                  <Text
                    style={styles.pillText}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    Closing
                  </Text>
                </View>
                <View style={[styles.pill, day.fridge ? styles.pillOk : styles.pillMiss]}>
                  <Text
                    style={styles.pillText}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    Fridge
                  </Text>
                </View>
                <View style={[styles.pill, day.delivery ? styles.pillOk : styles.pillMiss]}>
                  <Text
                    style={styles.pillText}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    Delivery
                  </Text>
                </View>
                <View style={[styles.pill, day.cookingReheating ? styles.pillOk : styles.pillMiss]}>
                  <Text
                    style={styles.pillText}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    C/R
                  </Text>
                </View>
              </View>
            </View>
          ))}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Missed tasks by day</Text>
          {report.missedSummaries.length === 0 ? (
            <View style={styles.emptyMissed}>
              <Ionicons name="ribbon-outline" size={40} color={Colors.gray300} />
              <Text style={styles.emptyMissedText}>Every day fully completed — great work.</Text>
            </View>
          ) : (
            report.missedSummaries.map((day) => (
              <View key={day.dateKey} style={styles.missedCard}>
                <Text style={styles.missedDayTitle}>
                  {day.weekday} · {day.shortLabel}
                </Text>
                <Text style={styles.missedList}>{day.missed.join(" · ")}</Text>
              </View>
            ))
          )}
        </View>

        <View style={{ height: 88 }} />
        </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.white,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: Spacing.lg,
  },
  loadingBlock: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: Spacing.xl * 2,
    gap: Spacing.md,
  },
  muted: {
    fontFamily: Typography.fontRegular,
    fontSize: Typography.base,
    color: Colors.textSecondary,
    textAlign: "center",
  },
  weekNav: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginHorizontal: Spacing.md,
    marginBottom: Spacing.md,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    backgroundColor: Colors.gray50,
    borderRadius: 16,
  },
  weekNavBtn: {
    padding: Spacing.sm,
  },
  weekNavBtnDisabled: {
    opacity: 0.4,
  },
  weekNavCenter: {
    flex: 1,
    alignItems: "center",
  },
  weekNavLabel: {
    fontSize: Typography.sm,
    fontFamily: Typography.fontMedium,
    color: Colors.textSecondary,
  },
  weekNavRange: {
    fontSize: Typography.base,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    marginTop: 2,
  },
  scoreCard: {
    marginHorizontal: Spacing.md,
    padding: Spacing.lg,
    backgroundColor: "#EFF6FF",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#BFDBFE",
    marginBottom: Spacing.lg,
  },
  scoreCardLabel: {
    fontSize: Typography.sm,
    fontFamily: Typography.fontMedium,
    color: Colors.activeBlue,
    marginBottom: Spacing.xs,
  },
  scoreValue: {
    fontSize: 40,
    fontFamily: Typography.fontBold,
    color: Colors.textPrimary,
  },
  scoreDetail: {
    fontSize: Typography.base,
    fontFamily: Typography.fontMedium,
    color: Colors.textPrimary,
    marginTop: Spacing.xs,
  },
  section: {
    paddingHorizontal: Spacing.md,
    marginBottom: Spacing.lg,
  },
  sectionTitle: {
    fontSize: Typography.lg,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    marginBottom: Spacing.md,
  },
  dayRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: Colors.gray50,
    borderRadius: 14,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    marginBottom: Spacing.sm,
    gap: Spacing.xs,
  },
  dayRowLeft: {
    width: 118,
    flexShrink: 0,
  },
  dayWeekday: {
    fontSize: Typography.base,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    width: "100%",
  },
  dayDate: {
    fontSize: Typography.sm,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  pills: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "nowrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
    minWidth: 0,
  },
  pill: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 3,
    paddingVertical: 5,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  pillOk: {
    backgroundColor: "#D1FAE5",
  },
  pillMiss: {
    backgroundColor: "#FEE2E2",
  },
  pillText: {
    fontSize: 9,
    fontFamily: Typography.fontMedium,
    color: Colors.gray700,
    textAlign: "center",
    width: "100%",
  },
  summaryCard: {
    backgroundColor: Colors.gray50,
    borderRadius: 16,
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.sm,
  },
  summaryText: {
    flex: 1,
    fontSize: Typography.base,
    fontFamily: Typography.fontRegular,
    color: Colors.textPrimary,
  },
  emptyMissed: {
    alignItems: "center",
    paddingVertical: Spacing.xl,
    paddingHorizontal: Spacing.md,
    backgroundColor: Colors.gray50,
    borderRadius: 16,
  },
  emptyMissedText: {
    marginTop: Spacing.sm,
    fontSize: Typography.base,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    textAlign: "center",
  },
  missedCard: {
    backgroundColor: "#FFFBEB",
    borderRadius: 14,
    padding: Spacing.md,
    marginBottom: Spacing.sm,
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  missedDayTitle: {
    fontSize: Typography.base,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
    marginBottom: 6,
  },
  missedList: {
    fontSize: Typography.sm,
    fontFamily: Typography.fontRegular,
    color: Colors.gray700,
    lineHeight: 20,
  },
});
