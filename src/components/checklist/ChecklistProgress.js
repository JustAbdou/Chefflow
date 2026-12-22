import React from "react"
import { View, Text, StyleSheet } from "react-native"
import { Colors } from "../../constants/Colors"
import { Typography } from "../../constants/Typography"
import { Spacing } from "../../constants/Spacing"

export default function ChecklistProgress({
  done = 0,
  total = 0,
  emptyText = "Nothing scheduled",
  suffix = "",
}) {
  const progress = total === 0 ? 0 : Math.round((done / total) * 100)
  const progressText = total === 0 ? emptyText : `${done} of ${total} complete${suffix}`

  return (
    <View style={styles.progressBlock}>
      <Text style={styles.progressText}>{progressText}</Text>
      {total > 0 ? (
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progress}%` }]} />
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  progressBlock: { marginHorizontal: Spacing.lg, marginTop: Spacing.md },
  progressText: {
    fontFamily: Typography.fontMedium,
    fontSize: 14,
    color: Colors.textSecondary,
    marginBottom: 8,
  },
  progressTrack: {
    height: 8,
    borderRadius: 8,
    backgroundColor: Colors.gray200,
    overflow: "hidden",
  },
  progressFill: {
    height: 8,
    borderRadius: 8,
    backgroundColor: Colors.primary,
  },
})
