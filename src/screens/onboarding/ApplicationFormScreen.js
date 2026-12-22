import React, { useState } from 'react';
import { View, ScrollView, Text, StyleSheet, Alert, KeyboardAvoidingView, Platform, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { Colors, Spacing, Typography } from '../../constants';
import { getAndroidTitleMargin } from '../../utils/responsive';
import { auth } from '../../../firebase';
import { submitVenueApplication } from '../../services/venueApplications';
import { useRestaurant } from '../../contexts/RestaurantContext';

const ApplicationFormScreen = ({ navigation }) => {
  const { userProfile } = useRestaurant();
  const [form, setForm] = useState({
    restaurantName: '',
    addressLine: '',
    town: '',
    postcode: '',
    applicantName: userProfile?.fullName || '',
    phone: '',
    position: '',
    groupName: '',
    additionalInfo: '',
  });
  const [loading, setLoading] = useState(false);

  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const handleSubmit = async () => {
    setLoading(true);
    try {
      await submitVenueApplication(form);
      Alert.alert('Request submitted', 'You can track the status from Add a Venue.');
      navigation.goBack();
    } catch (error) {
      Alert.alert('Could not submit request', error.message || 'Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const requiredFilled = form.restaurantName && form.addressLine && form.town && form.postcode
    && form.applicantName && form.phone && form.position;

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.header}>
            <View style={styles.titleRow}>
              <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()} activeOpacity={0.7}>
                <Text style={styles.backArrow}>‹</Text>
              </TouchableOpacity>
              <Text style={styles.title}>Add a Venue</Text>
            </View>
            <Text style={styles.subtitle}>Submit the venue details for Super Admin review. Access is granted only after approval.</Text>
          </View>
          <Input label="Venue name" value={form.restaurantName} onChangeText={(value) => update('restaurantName', value)} />
          <Input label="Full venue address" value={form.addressLine} onChangeText={(value) => update('addressLine', value)} />
          <Input label="Town / city" value={form.town} onChangeText={(value) => update('town', value)} />
          <Input label="Postcode" value={form.postcode} onChangeText={(value) => update('postcode', value)} autoCapitalize="characters" />
          <Input label="Your full name" value={form.applicantName} onChangeText={(value) => update('applicantName', value)} />
          <Input label="Email" value={auth.currentUser?.email || ''} disabled />
          <Input label="Contact telephone number" value={form.phone} onChangeText={(value) => update('phone', value)} keyboardType="phone-pad" />
          <Input label="Position within the venue" value={form.position} onChangeText={(value) => update('position', value)} />
          <Input label="Venue group or company name (optional)" value={form.groupName} onChangeText={(value) => update('groupName', value)} />
          <Input
            label="Additional information (optional)"
            value={form.additionalInfo}
            onChangeText={(value) => update('additionalInfo', value)}
            multiline
          />
          <Button onPress={handleSubmit} disabled={!requiredFilled} loading={loading} fullWidth>
            Submit request
          </Button>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.white },
  content: { paddingHorizontal: Spacing.lg, paddingBottom: 48, gap: 12 },
  header: {
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
    paddingBottom: Spacing.sm,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  backButton: { padding: Spacing.xs, marginRight: Spacing.sm, justifyContent: 'center' },
  backArrow: { fontSize: 32, lineHeight: 32, color: Colors.textPrimary, fontWeight: '300', marginTop: -2 },
  title: { flex: 1, fontSize: 24, fontFamily: Typography.fontBold, color: Colors.textPrimary },
  subtitle: { fontSize: 16, fontFamily: Typography.fontRegular, color: Colors.textSecondary, marginTop: 4, marginLeft: 28, marginBottom: Spacing.md, lineHeight: 22 },
});

export default ApplicationFormScreen;
