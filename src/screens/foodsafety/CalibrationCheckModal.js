import React, { useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Modal,
  KeyboardAvoidingView,
  Platform,
  Dimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Button from "../../components/ui/Button";
import { Colors } from "../../constants/Colors";
import { Typography } from "../../constants/Typography";
import { Spacing } from "../../constants/Spacing";
import {
  FAILED_CALIBRATION_ADVICE,
  evaluateCalibration,
  parseTemperature,
} from "../../utils/thermometerCalibrationHelpers";

const SCREEN_HEIGHT = Dimensions.get("window").height;

export default function CalibrationCheckModal({
  visible,
  editing,
  dateLabel,
  thermometers,
  selectedThermometer,
  onSelectThermometer,
  icedWaterTemp,
  onChangeIcedWaterTemp,
  boilingWaterTemp,
  onChangeBoilingWaterTemp,
  correctiveAction,
  onChangeCorrectiveAction,
  staffName,
  legacyTemperature,
  isManager,
  saving,
  canSave,
  onSave,
  onClose,
}) {
  const [scrollPosition, setScrollPosition] = useState(0);
  const [scrollContentHeight, setScrollContentHeight] = useState(0);
  const [scrollViewHeight, setScrollViewHeight] = useState(0);

  const evaluation = evaluateCalibration(icedWaterTemp, boilingWaterTemp);
  const failedCheck = evaluation.ready && evaluation.passed === false;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "overFullScreen" : undefined}
      onRequestClose={onClose}
    >
      <SafeAreaView style={styles.modalSafeArea} edges={["bottom"]}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={{ flex: 1 }}
          keyboardVerticalOffset={0}
        >
          <View style={styles.overlay}>
            <TouchableOpacity style={styles.backdrop} onPress={onClose} activeOpacity={1} />
            <View style={styles.modal}>
              <View style={styles.modalHeader}>
                <View style={styles.titleContainer}>
                  <Text style={styles.modalTitle}>
                    {editing ? "Edit Calibration Check" : "Add Calibration Check"}
                  </Text>
                  <Text style={styles.date}>{dateLabel}</Text>
                </View>
                <TouchableOpacity style={styles.closeButton} onPress={onClose} activeOpacity={0.7}>
                  <Text style={styles.closeText}>×</Text>
                </TouchableOpacity>
              </View>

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
                  <Text style={styles.label}>Thermometer ID *</Text>
                  {thermometers.length === 0 ? (
                    <Text style={styles.helperText}>
                      {isManager
                        ? "Register a thermometer before recording a check."
                        : "Ask a manager to register a thermometer before recording a check."}
                    </Text>
                  ) : (
                    <View style={styles.chipWrap}>
                      {thermometers.map((thermometer) => {
                        const selected =
                          selectedThermometer?.id === thermometer.id ||
                          (!selectedThermometer?.id &&
                            selectedThermometer?.thermometerId === thermometer.thermometerId);
                        return (
                          <TouchableOpacity
                            key={thermometer.id || thermometer.thermometerId}
                            style={[styles.chip, selected && styles.chipOn]}
                            onPress={() => onSelectThermometer(thermometer)}
                            activeOpacity={0.8}
                          >
                            <Text style={[styles.chipText, selected && styles.chipTextOn]}>
                              {thermometer.thermometerId}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  )}

                  {legacyTemperature != null ? (
                    <Text style={styles.legacyNote}>
                      This older record has a single reading of {legacyTemperature}°C. Enter the iced
                      water and boiling water readings to correct it.
                    </Text>
                  ) : null}

                  <Text style={[styles.label, { marginTop: Spacing.lg }]}>
                    Iced water temperature (°C) *
                  </Text>
                  <Text style={styles.helperText}>Acceptable range: −1°C to +1°C</Text>
                  <TextInput
                    style={styles.input}
                    value={icedWaterTemp}
                    onChangeText={onChangeIcedWaterTemp}
                    placeholder="Enter iced water reading"
                    placeholderTextColor={Colors.gray200}
                    keyboardType="decimal-pad"
                  />
                  {parseTemperature(icedWaterTemp) !== null ? (
                    <ResultRow passed={evaluation.icedPass} />
                  ) : null}

                  <Text style={[styles.label, { marginTop: Spacing.lg }]}>
                    Boiling water temperature (°C) *
                  </Text>
                  <Text style={styles.helperText}>Acceptable range: 99°C to 101°C</Text>
                  <TextInput
                    style={styles.input}
                    value={boilingWaterTemp}
                    onChangeText={onChangeBoilingWaterTemp}
                    placeholder="Enter boiling water reading"
                    placeholderTextColor={Colors.gray200}
                    keyboardType="decimal-pad"
                  />
                  {parseTemperature(boilingWaterTemp) !== null ? (
                    <ResultRow passed={evaluation.boilingPass} />
                  ) : null}

                  {evaluation.ready ? (
                    <View
                      style={[
                        styles.overallResult,
                        evaluation.passed ? styles.overallPass : styles.overallFail,
                      ]}
                    >
                      <Text style={styles.overallResultLabel}>Calibration result</Text>
                      <Text
                        style={[
                          styles.overallResultValue,
                          evaluation.passed ? styles.passText : styles.failText,
                        ]}
                      >
                        {evaluation.passed ? "Pass" : "Fail"}
                      </Text>
                    </View>
                  ) : null}

                  {failedCheck ? <Text style={styles.failAdvice}>{FAILED_CALIBRATION_ADVICE}</Text> : null}

                  <Text style={[styles.label, { marginTop: Spacing.lg }]}>
                    Corrective Action{failedCheck ? " *" : ""}
                  </Text>
                  <TextInput
                    style={[styles.input, styles.multilineInput]}
                    value={correctiveAction}
                    onChangeText={onChangeCorrectiveAction}
                    placeholder={
                      failedCheck
                        ? "Record what you did after the failed check"
                        : "Enter corrective action (optional)"
                    }
                    placeholderTextColor={Colors.gray200}
                    multiline
                    numberOfLines={4}
                    textAlignVertical="top"
                  />

                  <Text style={[styles.label, { marginTop: Spacing.lg }]}>Responsible staff member</Text>
                  <Text style={styles.staffValue}>{staffName || "Current user"}</Text>
                </ScrollView>
                {scrollContentHeight > scrollViewHeight && (
                  <View style={styles.scrollbarTrack} pointerEvents="none">
                    <View
                      style={[
                        styles.scrollbarThumb,
                        {
                          height: Math.max(
                            30,
                            (scrollViewHeight / scrollContentHeight) * scrollViewHeight
                          ),
                          top:
                            (scrollPosition / (scrollContentHeight - scrollViewHeight)) *
                              (scrollViewHeight -
                                Math.max(
                                  30,
                                  (scrollViewHeight / scrollContentHeight) * scrollViewHeight
                                )) || 0,
                        },
                      ]}
                    />
                  </View>
                )}
              </View>

              <View style={styles.modalFooter}>
                <Button onPress={onSave} disabled={!canSave} loading={saving} fullWidth size="lg">
                  {editing ? "Save Changes" : "Save Check"}
                </Button>
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

function ResultRow({ passed }) {
  return (
    <Text style={[styles.result, passed ? styles.passText : styles.failText]}>
      {passed ? "Pass" : "Fail"}
    </Text>
  );
}

const styles = StyleSheet.create({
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
  legacyNote: {
    marginTop: Spacing.md,
    fontSize: 13,
    fontFamily: Typography.fontRegular,
    color: Colors.textSecondary,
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
  result: {
    marginTop: Spacing.sm,
    fontFamily: Typography.fontSemiBold,
    fontSize: 14,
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
  passText: { color: "#15803d" },
  failText: { color: "#b91c1c" },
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
