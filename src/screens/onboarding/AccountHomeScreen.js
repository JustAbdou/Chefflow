import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, RefreshControl, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Button from '../../components/ui/Button';
import { Colors, Spacing, Typography } from '../../constants';
import { getAndroidTitleMargin } from '../../utils/responsive';
import { listMyVenueApplications } from '../../services/venueApplications';
import { useRestaurant } from '../../contexts/RestaurantContext';

const statusLabel = {
  pending: 'Pending review',
  approving: 'Approval in progress',
  approved: 'Approved',
  declined: 'Declined',
};

const AccountHomeScreen = ({ navigation }) => {
  const { allowedRestaurantIds } = useRestaurant();
  const [applications, setApplications] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const canGoBack = navigation.canGoBack();

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await listMyVenueApplications();
      setApplications(result.applications || []);
    } catch (error) {
      console.warn('Could not load applications:', error);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    load();
  }, [load]));

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}
      >
        <View style={styles.header}>
          <View style={styles.titleRow}>
            {canGoBack ? (
              <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()} activeOpacity={0.7}>
                <Text style={styles.backArrow}>‹</Text>
              </TouchableOpacity>
            ) : null}
            <Text style={styles.title}>Add a Venue</Text>
          </View>
          <Text style={[styles.subtitle, canGoBack && styles.subtitleWithBack]}>
            {allowedRestaurantIds?.length
              ? 'Request access to another venue from this account.'
              : 'Your account is ready. Submit a venue request to add a restaurant.'}
          </Text>
        </View>
        <Button onPress={() => navigation.navigate('ApplicationForm')} fullWidth>
          Add a Venue
        </Button>
        <Text style={styles.sectionTitle}>Your requests</Text>
        {applications.length === 0 ? (
          <Text style={styles.empty}>No venue requests yet.</Text>
        ) : applications.map((application) => (
          <View key={application.id} style={styles.card}>
            <Text style={styles.cardTitle}>{application.restaurantName}</Text>
            <Text style={styles.cardMeta}>{application.town} · {application.postcode}</Text>
            <Text style={styles.cardStatus}>{statusLabel[application.status] || application.status}</Text>
            {application.rejectionReason ? (
              <Text style={styles.reason}>Reason: {application.rejectionReason}</Text>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.backgroundSecondary },
  content: { paddingHorizontal: Spacing.lg, paddingBottom: 40 },
  header: {
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
    paddingBottom: Spacing.md,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  backButton: { padding: Spacing.xs, marginRight: Spacing.sm, justifyContent: 'center' },
  backArrow: { fontSize: 32, lineHeight: 32, color: Colors.textPrimary, fontWeight: '300', marginTop: -2 },
  title: { flex: 1, fontSize: 24, fontFamily: Typography.fontBold, color: Colors.textPrimary },
  subtitle: { fontSize: 16, fontFamily: Typography.fontRegular, color: Colors.textSecondary, marginTop: 4, lineHeight: 22 },
  subtitleWithBack: { marginLeft: 28 },
  sectionTitle: { marginTop: Spacing.xl, marginBottom: Spacing.sm, fontFamily: Typography.fontBold, fontSize: Typography.lg, color: Colors.textPrimary },
  empty: { color: Colors.textSecondary },
  card: { backgroundColor: Colors.white, borderRadius: 12, padding: Spacing.md, marginBottom: Spacing.sm, borderWidth: 1, borderColor: Colors.border },
  cardTitle: { fontFamily: Typography.fontBold, color: Colors.textPrimary, fontSize: Typography.base },
  cardMeta: { color: Colors.textSecondary, marginTop: 4 },
  cardStatus: { marginTop: 8, color: Colors.primary, fontFamily: Typography.fontMedium },
  reason: { marginTop: 6, color: Colors.danger },
});

export default AccountHomeScreen;
