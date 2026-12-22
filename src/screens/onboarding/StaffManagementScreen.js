import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Alert, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { Colors, Spacing, Typography } from '../../constants';
import { getAndroidTitleMargin } from '../../utils/responsive';
import { db } from '../../../firebase';
import { useRestaurant } from '../../contexts/RestaurantContext';
import {
  inviteStaff,
  listRestaurantStaff,
  updateStaffMembership,
} from '../../services/cloudFunctions';
import { deleteStaffUserCompletely } from '../../services/deleteStaffUser';
import { isFunctionUnavailable, loadRestaurantTeam } from '../../services/restaurantTeam';

const StaffManagementScreen = () => {
  const navigation = useNavigation();
  const { restaurantId, restaurantDisplayName, user } = useRestaurant();
  const [staff, setStaff] = useState([]);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState('employee');
  const [loading, setLoading] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');

  const load = useCallback(async () => {
    if (!restaurantId) {
      setStaff([]);
      setListLoading(false);
      return;
    }
    setListLoading(true);
    setListError('');
    try {
      try {
        const result = await listRestaurantStaff({ restaurantId });
        if (Array.isArray(result.staff) && result.staff.length > 0) {
          setStaff(result.staff);
          return;
        }
      } catch (error) {
        if (!isFunctionUnavailable(error)) {
          console.warn('Staff function unavailable, loading existing team members:', error.message || error);
        }
      }
      const members = await loadRestaurantTeam(restaurantId);
      setStaff(members);
    } catch (error) {
      setStaff([]);
      setListError(error.message || 'Could not load team members.');
    } finally {
      setListLoading(false);
    }
  }, [restaurantId]);

  useFocusEffect(useCallback(() => {
    load();
  }, [load]));

  const handleInvite = async () => {
    setLoading(true);
    try {
      await inviteStaff({ restaurantId, email, fullName, role });
      setEmail('');
      setFullName('');
      Alert.alert('Invitation sent', 'The invitation expires in 7 days.');
    } catch (error) {
      Alert.alert('Could not send invitation', error.message || 'Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const updateExistingMemberRole = async (member, nextRole) => {
    if (member.restaurantUserId) {
      await updateDoc(doc(db, 'restaurants', restaurantId, 'users', member.restaurantUserId), {
        role: nextRole,
        updatedAt: new Date().toISOString(),
      });
    }
    if (member.uid) {
      const userRef = doc(db, 'users', member.uid);
      const userSnap = await getDoc(userRef);
      if (userSnap.exists() && userSnap.data().restaurantId === restaurantId) {
        await updateDoc(userRef, { role: nextRole });
      }
    }
  };

  const changeRole = async (member) => {
    const nextRole = member.role === 'manager' ? 'employee' : 'manager';
    try {
      if (member.uid) {
        try {
          await updateStaffMembership({ restaurantId, uid: member.uid, role: nextRole });
          await load();
          return;
        } catch (error) {
          if (!isFunctionUnavailable(error)) throw error;
        }
      }
      await updateExistingMemberRole(member, nextRole);
      await load();
    } catch (error) {
      Alert.alert('Could not update role', error.message || 'Please try again.');
    }
  };

  const removeMember = (member) => {
    const memberEmail = String(member.email || '').toLowerCase();
    const isSelf = (user?.uid && member.uid === user.uid)
      || (user?.email && memberEmail === String(user.email).toLowerCase());
    if (isSelf) {
      Alert.alert('Cannot delete user', 'You cannot delete your own account.');
      return;
    }
    if (memberEmail === 'massibouldjenet@gmail.com') {
      Alert.alert('Cannot delete user', 'The Super Admin account cannot be deleted.');
      return;
    }
    Alert.alert(
      'Delete user',
      `Delete ${member.fullName || member.email}? Their account and login will be permanently removed from the database.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteStaffUserCompletely({
                restaurantId,
                uid: member.uid,
                restaurantUserId: member.restaurantUserId,
                email: member.email,
              });
              await load();
            } catch (error) {
              Alert.alert('Could not delete user', error.message || 'Please try again.');
            }
          },
        },
      ],
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()} activeOpacity={0.7}>
              <Text style={styles.backArrow}>‹</Text>
            </TouchableOpacity>
            <Text style={styles.title}>Add Team Members</Text>
          </View>
          <Text style={styles.subtitle}>
            Invite people to {restaurantDisplayName || 'this restaurant'} and manage the current team.
          </Text>
        </View>
        <Input label="Full name" value={fullName} onChangeText={setFullName} />
        <Input label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
        <View style={styles.roleRow}>
          {['employee', 'manager'].map((item) => (
            <TouchableOpacity
              key={item}
              style={[styles.roleChip, role === item && styles.roleChipOn]}
              onPress={() => setRole(item)}
            >
              <Text style={[styles.roleChipText, role === item && styles.roleChipTextOn]}>{item}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <Button onPress={handleInvite} disabled={!email.trim()} loading={loading} fullWidth>Send invitation</Button>
        <Text style={styles.sectionTitle}>Current team</Text>
        {listLoading ? (
          <Text style={styles.empty}>Loading team members...</Text>
        ) : null}
        {listError ? (
          <Text style={styles.error}>{listError}</Text>
        ) : null}
        {!listLoading && !listError && staff.length === 0 ? (
          <Text style={styles.empty}>No team members are associated with this restaurant yet.</Text>
        ) : null}
        {staff.map((member) => (
          <View key={member.uid || member.restaurantUserId || member.email} style={styles.card}>
            <Text style={styles.cardTitle}>{member.fullName || member.email}</Text>
            <Text style={styles.cardMeta}>{member.email} · {member.role}</Text>
            <View style={styles.actions}>
              <TouchableOpacity onPress={() => changeRole(member)}>
                <Text style={styles.actionText}>Make {member.role === 'manager' ? 'employee' : 'manager'}</Text>
              </TouchableOpacity>
              {(user?.uid && member.uid === user.uid)
                || (user?.email && String(member.email || '').toLowerCase() === String(user.email).toLowerCase())
                || String(member.email || '').toLowerCase() === 'massibouldjenet@gmail.com'
                ? null : (
                <TouchableOpacity onPress={() => removeMember(member)}>
                  <Text style={styles.removeText}>Delete</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.backgroundSecondary },
  content: { paddingHorizontal: Spacing.lg, paddingBottom: 40, gap: 12 },
  header: {
    paddingTop: Spacing.lg + getAndroidTitleMargin(),
    paddingBottom: Spacing.sm,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  backButton: { padding: Spacing.xs, marginRight: Spacing.sm, justifyContent: 'center' },
  backArrow: { fontSize: 32, lineHeight: 32, color: Colors.textPrimary, fontWeight: '300', marginTop: -2 },
  title: { flex: 1, fontSize: 24, fontFamily: Typography.fontBold, color: Colors.textPrimary },
  subtitle: { color: Colors.textSecondary, marginTop: 4, marginLeft: 28, marginBottom: Spacing.sm, lineHeight: 22 },
  roleRow: { flexDirection: 'row', gap: 8 },
  roleChip: { borderWidth: 1, borderColor: Colors.border, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: Colors.white },
  roleChipOn: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  roleChipText: { color: Colors.textPrimary, textTransform: 'capitalize' },
  roleChipTextOn: { color: Colors.white },
  sectionTitle: { marginTop: Spacing.lg, fontFamily: Typography.fontBold, fontSize: Typography.lg, color: Colors.textPrimary },
  empty: { color: Colors.textSecondary },
  error: { color: Colors.danger },
  card: { backgroundColor: Colors.white, borderRadius: 12, padding: Spacing.md, borderWidth: 1, borderColor: Colors.border },
  cardTitle: { fontFamily: Typography.fontBold, color: Colors.textPrimary },
  cardMeta: { color: Colors.textSecondary, marginTop: 4 },
  actions: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 },
  actionText: { color: Colors.primary, fontFamily: Typography.fontMedium },
  removeText: { color: Colors.danger, fontFamily: Typography.fontMedium },
});

export default StaffManagementScreen;
