import React from "react"
import { View, Text, StyleSheet, TouchableOpacity } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { Colors } from "../../constants/Colors"
import { Typography } from "../../constants/Typography"
import { Spacing } from "../../constants/Spacing"

export default function ChecklistTaskRow({ title, completed, onPress }) {
  return (
    <TouchableOpacity style={styles.taskCard} onPress={onPress} activeOpacity={0.75}>
      <View style={styles.taskLeft}>
        {completed ? (
          <Ionicons name="checkmark-circle" size={26} color={Colors.success} style={styles.check} />
        ) : (
          <Ionicons name="ellipse-outline" size={26} color="#94a3b8" style={styles.check} />
        )}
        <Text style={[styles.taskName, completed && styles.taskNameDone]} numberOfLines={2}>
          {title}
        </Text>
      </View>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  taskCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F9FAFB",
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: Spacing.md,
  },
  taskLeft: { flexDirection: "row", alignItems: "center", flex: 1 },
  check: { marginRight: 12 },
  taskName: { fontFamily: Typography.fontBold, fontSize: 17, color: Colors.textPrimary, flex: 1 },
  taskNameDone: { textDecorationLine: "line-through", opacity: 0.65 },
})
