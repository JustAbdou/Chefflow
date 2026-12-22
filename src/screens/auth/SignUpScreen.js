import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TouchableOpacity,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { createUserWithEmailAndPassword } from 'firebase/auth';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../../firebase';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { Colors, Spacing, Typography } from '../../constants';
import { auth } from '../../../firebase';
import { ensureAccountProfile } from '../../services/cloudFunctions';

const SignUpScreen = ({ navigation }) => {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSignUp = async () => {
    setError('');
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    setLoading(true);
    try {
      const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
      await setDoc(doc(db, 'users', credential.user.uid), {
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        role: 'employee',
        restaurantId: null,
        restaurantIds: [],
        createdAt: new Date().toISOString(),
      });
      try {
        await ensureAccountProfile({ fullName: fullName.trim() });
      } catch (profileError) {
        console.warn('Account profile function unavailable, local profile was saved.', profileError);
      }
    } catch (signUpError) {
      if (signUpError.code === 'auth/email-already-in-use') {
        setError('An account already exists for this email. Sign in instead.');
      } else {
        setError(signUpError.message || 'Could not create the account.');
      }
    } finally {
      setLoading(false);
    }
  };

  const isFormValid = fullName.trim() && email.trim() && password && confirmPassword;

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.flex}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>Create your account</Text>
          <Text style={styles.subtitle}>Register to apply for a restaurant or accept a staff invitation.</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Input label="Full name" placeholder="Enter your full name" value={fullName} onChangeText={setFullName} />
          <Input
            label="Email"
            placeholder="Enter your email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            keyboardType="email-address"
          />
          <Input label="Password" placeholder="Create a password" value={password} onChangeText={setPassword} secureTextEntry />
          <Input
            label="Confirm password"
            placeholder="Confirm your password"
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry
          />
          <Button onPress={handleSignUp} disabled={!isFormValid} loading={loading} fullWidth>
            Create account
          </Button>
          <TouchableOpacity onPress={() => navigation.navigate('Login')} style={styles.linkWrap}>
            <Text style={styles.link}>Already have an account? Sign in</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.white },
  flex: { flex: 1 },
  content: { padding: Spacing.xl, paddingBottom: 40 },
  title: { fontSize: Typography['2xl'], fontFamily: Typography.fontBold, color: Colors.textPrimary, marginBottom: Spacing.xs },
  subtitle: { fontSize: Typography.base, fontFamily: Typography.fontRegular, color: Colors.textSecondary, marginBottom: Spacing.lg },
  error: { color: Colors.danger, marginBottom: Spacing.md, fontFamily: Typography.fontMedium },
  linkWrap: { marginTop: Spacing.lg, alignItems: 'center' },
  link: { color: Colors.primary, fontFamily: Typography.fontMedium },
});

export default SignUpScreen;
