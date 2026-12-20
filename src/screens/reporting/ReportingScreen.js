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
  addDays,
  buildNoDeliveryByDateKeyFromDocs,
  buildWeeklyComplianceReport,
  CHECK_STATUS,
  compareWeeklyScores,
  formatWeekRangeLabel,
  getMondayOfWeek,
  getWeekDateKeys,
  REPORT_CATEGORY_KEYS,
} from "../../utils/reportingHelpers";
import { DELIVERY_DAY_STATUS_COLLECTION } from "../../utils/deliveryDayStatus";
import { Colors, Spacing, Typography } from "../../constants";
import { getAndroidTitleMargin } from "../../utils/responsive";
import useNavigationBar from "../../hooks/useNavigationBar";

const CATEGORY_SHORT_LABELS = {
  opening: "Opening",
  closing: "Closing",
  fridge: "Fridge",
  delivery: "Delivery",
  cookingReheating: "C/R",
};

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

function rangeBounds(startMonday, endSunday) {
  const start = new Date(startMonday);
  start.setHours(0, 0, 0, 0);
  const end = new Date(endSunday);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function statusPillStyle(status) {
  if (status === CHECK_STATUS.COMPLETE) return styles.pillOk;
  if (status === CHECK_STATUS.OVERDUE) return styles.pillMiss;
  if (status === CHECK_STATUS.NOT_APPLICABLE) return styles.pillNa;
  return styles.pillDue;
}

function formatScore(scorePercent) {
  if (scorePercent == null) return "—";
  return `${Math.round(scorePercent)}%`;
}

function trendLabel(delta) {
  if (delta == null) return "No previous week score to compare";
  if (delta > 0) return `Up ${delta} point${delta === 1 ? "" : "s"} from last week`;
  if (delta < 0) return `Down ${Math.abs(delta)} point${delta === -1 ? "" : "s"} from last week`;
  return "Same as last week";
}

export default function ReportingScreen() {
  const { restaurantId, restaurantDisplayName } = useRestaurant();
  const isFocused = useIsFocused();
  const navigationBar = useNavigationBar();
  navigationBar.useHidden();

  const [weekMonday, setWeekMonday] = useState(() => getMondayOfWeek(new Date()));
  const [refreshing, setRefreshing] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadingReport, setLoadingReport] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [showWeekDetail, setShowWeekDetail] = useState(false);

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
  const previousMonday = useMemo(() => addDays(weekMonday, -7), [weekMonday]);

  const weekKeys = useMemo(() => getWeekDateKeys(weekMonday), [weekMonday]);
  const previousWeekKeys = useMemo(() => getWeekDateKeys(previousMonday), [previousMonday]);
  const rangeKeys = useMemo(() => [...previousWeekKeys, ...weekKeys], [previousWeekKeys, weekKeys]);
  const weekStartKey = weekKeys[0];
  const weekEndKey = weekKeys[6];
  const rangeStartKey = previousWeekKeys[0];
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
      setLoadError(false);
      setShowWeekDetail(false);
      setLoadingReport(true);
    }
  }

  if (seenWeekRef.current !== weekStartKey) {
    seenWeekRef.current = weekStartKey;
    setShowWeekDetail(false);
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
    const key = `${restaurantId}|${weekStartKey}|${reloadNonce}`;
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
    setLoadError(false);
    const markReady = (readyKey) => {
      if (!alive) return;
      pending.delete(readyKey);
      if (pending.size === 0) {
        setLoadingReport(false);
        setRefreshing(false);
      }
    };
    const markFailed = (readyKey) => {
      if (!alive) return;
      setLoadError(true);
      markReady(readyKey);
    };
    const weekSunday = addDays(weekMonday, 6);
    const { start, end } = rangeBounds(previousMonday, weekSunday);
    const startStamp = Timestamp.fromDate(start);
    const endStamp = Timestamp.fromDate(end);
    const logsInRange = (collectionName) => query(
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
        () => markFailed("opening")
      ),
      onSnapshot(
        getRestaurantCollection(restaurantId, "closinglist"),
        (snap) => {
          if (!alive) return;
          setClosingTaskIds(new Set(snap.docs.map((docSnap) => docSnap.id)));
          markReady("closing");
        },
        () => markFailed("closing")
      ),
      onSnapshot(
        query(
          getRestaurantCollection(restaurantId, "openingChecklistLogs"),
          where("date", ">=", rangeStartKey),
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
        () => markFailed("openingLogs")
      ),
      onSnapshot(
        query(
          getRestaurantCollection(restaurantId, "closingChecklistLogs"),
          where("date", ">=", rangeStartKey),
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
        () => markFailed("closingLogs")
      ),
      onSnapshot(
        getRestaurantCollection(restaurantId, "fridges"),
        (snap) => {
          if (!alive) return;
          setMasterFridges(masterFridgesFromSnapshot(snap));
          markReady("fridges");
        },
        () => markFailed("fridges")
      ),
      onSnapshot(
        logsInRange("fridgelogs"),
        (snap) => {
          if (!alive) return;
          setFridgeLogDocs(snap.docs);
          markReady("fridgeLogs");
        },
        () => markFailed("fridgeLogs")
      ),
      onSnapshot(
        logsInRange("deliverylogs"),
        (snap) => {
          if (!alive) return;
          setDeliveryLogDocs(snap.docs);
          markReady("delivery");
        },
        () => markFailed("delivery")
      ),
      onSnapshot(
        logsInRange("coolingreheating"),
        (snap) => {
          if (!alive) return;
          setCoolingReheatingDocs(snap.docs);
          markReady("cooling");
        },
        () => markFailed("cooling")
      ),
      onSnapshot(
        query(
          getRestaurantCollection(restaurantId, DELIVERY_DAY_STATUS_COLLECTION),
          where(documentId(), "in", rangeKeys)
        ),
        (snap) => {
          if (!alive) return;
          setDeliveryStatusDocs(snap.docs);
          markReady("deliveryStatus");
        },
        () => markFailed("deliveryStatus")
      ),
    ];

    reportKeyRef.current = key;
    reportUnsubRef.current = () => {
      alive = false;
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
    return undefined;
  }, [
    isFocused,
    restaurantId,
    weekMonday,
    weekStartKey,
    weekEndKey,
    rangeStartKey,
    rangeKeys,
    previousMonday,
    reloadNonce,
  ]);

  const noDeliveryByDateKey = useMemo(
    () => buildNoDeliveryByDateKeyFromDocs(deliveryStatusDocs),
    [deliveryStatusDocs]
  );

  const reportInput = useMemo(
    () => ({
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

  const report = useMemo(
    () => buildWeeklyComplianceReport({ weekMonday, ...reportInput }),
    [weekMonday, reportInput]
  );

  const previousReport = useMemo(
    () => buildWeeklyComplianceReport({ weekMonday: previousMonday, ...reportInput }),
    [previousMonday, reportInput]
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    reportKeyRef.current = "";
    setReloadNonce((value) => value + 1);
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

  const scoreDelta = compareWeeklyScores(report.scorePercent, previousReport.scorePercent);
  const scoreRounded = report.scorePercent == null ? null : Math.round(report.scorePercent);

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
            <Text style={styles.weekNavLabel}>{restaurantDisplayName || "Reporting"}</Text>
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
        ) : loadError ? (
          <View style={styles.loadingBlock}>
            <Text style={styles.errorText}>Could not load this week's report.</Text>
            <Text style={styles.muted}>Pull down to try again.</Text>
          </View>
        ) : (
        <>
        <View style={styles.scoreCard}>
          <Text style={styles.scoreCardLabel}>Compliance so far</Text>
          <Text style={styles.scoreValue}>{formatScore(report.scorePercent)}</Text>
          <Text style={styles.scoreDetail}>
            {report.dueCount === 0
              ? "No checks are due yet this week"
              : `${report.completedCount} of ${report.dueCount} due checks completed`}
          </Text>
          <Text style={styles.trendText}>{trendLabel(scoreDelta)}</Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Needs attention</Text>
          {report.overdueItems.length === 0 ? (
            <View style={styles.emptyMissed}>
              <Ionicons name="checkmark-circle" size={28} color={Colors.success} />
              <Text style={styles.emptyMissedText}>No overdue checks this week.</Text>
            </View>
          ) : (
            report.overdueItems.map((item) => (
              <View key={`${item.dateKey}-${item.category}`} style={styles.missedCard}>
                <Text style={styles.missedDayTitle}>
                  {item.weekday} · {item.shortLabel}
                </Text>
                <Text style={styles.missedList}>{item.label}</Text>
              </View>
            ))
          )}
        </View>

        {report.dueTodayItems.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Still due today</Text>
            <View style={styles.summaryCard}>
              {report.dueTodayItems.map((item) => (
                <View key={`today-${item.category}`} style={styles.summaryRow}>
                  <Ionicons name="time-outline" size={20} color={Colors.activeBlue} />
                  <Text style={styles.summaryText}>{item.label}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>By category</Text>
          {report.categories.map((category) => (
            <View key={category.key} style={styles.categoryRow}>
              <View style={styles.categoryTextWrap}>
                <Text style={styles.categoryTitle}>{category.label}</Text>
                <Text style={styles.categoryMeta}>
                  {category.overdue > 0
                    ? `${category.overdue} overdue`
                    : category.notYetDue > 0
                      ? `${category.notYetDue} not yet due`
                      : category.notApplicable === 7
                        ? "Not applicable"
                        : "On track"}
                </Text>
              </View>
              <Text style={styles.categoryScore}>{formatScore(category.scorePercent)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.section}>
          <TouchableOpacity
            style={styles.detailToggle}
            onPress={() => setShowWeekDetail((value) => !value)}
            activeOpacity={0.7}
          >
            <Text style={styles.sectionTitleNoMargin}>Week detail</Text>
            <Ionicons
              name={showWeekDetail ? "chevron-up" : "chevron-down"}
              size={20}
              color={Colors.textSecondary}
            />
          </TouchableOpacity>
          {showWeekDetail ? (
            <>
              <View style={styles.legendRow}>
                <Text style={styles.legendItem}>Green complete</Text>
                <Text style={styles.legendItem}>Red overdue</Text>
                <Text style={styles.legendItem}>Blue not yet due</Text>
                <Text style={styles.legendItem}>Grey not applicable</Text>
              </View>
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
                    {REPORT_CATEGORY_KEYS.map((categoryKey) => (
                      <View
                        key={`${day.dateKey}-${categoryKey}`}
                        style={[styles.pill, statusPillStyle(day.checks[categoryKey])]}
                      >
                        <Text
                          style={styles.pillText}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.72}
                        >
                          {CATEGORY_SHORT_LABELS[categoryKey]}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ))}
            </>
          ) : (
            <Text style={styles.detailHint}>
              {scoreRounded == null
                ? "Open the week detail to see each day."
                : `${report.overdueCount} overdue · ${report.dueTodayItems.length} still due today`}
            </Text>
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
  errorText: {
    fontFamily: Typography.fontSemiBold,
    fontSize: Typography.base,
    color: Colors.danger,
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
  trendText: {
    fontSize: Typography.sm,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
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
  sectionTitleNoMargin: {
    fontSize: Typography.lg,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
  },
  detailToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: Spacing.md,
  },
  detailHint: {
    fontSize: Typography.sm,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
  },
  legendRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.sm,
    marginBottom: Spacing.md,
  },
  legendItem: {
    fontSize: Typography.xs,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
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
  pillDue: {
    backgroundColor: "#DBEAFE",
  },
  pillNa: {
    backgroundColor: Colors.gray200,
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
  categoryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: Colors.gray50,
    borderRadius: 14,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.md,
    marginBottom: Spacing.sm,
    gap: Spacing.md,
  },
  categoryTextWrap: {
    flex: 1,
  },
  categoryTitle: {
    fontSize: Typography.base,
    fontFamily: Typography.fontSemiBold,
    color: Colors.textPrimary,
  },
  categoryMeta: {
    fontSize: Typography.sm,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  categoryScore: {
    fontSize: Typography.lg,
    fontFamily: Typography.fontBold,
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
