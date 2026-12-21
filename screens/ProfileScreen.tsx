// screens/ProfileScreen.tsx
import React, { useState, useEffect, useRef } from 'react';
import { View, TextInput, TouchableOpacity, ScrollView, StyleSheet, ActivityIndicator, Alert } from 'react-native'
import { Text } from '../components/Text';
import { updateProfile, updatePassword, EmailAuthProvider, reauthenticateWithCredential, signOut } from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import Icon from 'react-native-vector-icons/MaterialIcons';

import ScreenContainer from '../components/ScreenContainer';
import HeaderBar from '../components/HeaderBar';
import { auth, db } from '../firebase/firebaseconfig';
import { SHUTTLER_API_URL } from '../config';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useAuth } from '../src/auth/AuthProvider';
import { useOrg } from '../src/org/OrgContext';
import type { RootStackParamList } from '../navigation/StackNavigator';
import { useOrgTheme } from '../src/org/useOrgTheme';
import { showAlert } from '../src/utils/alerts';
import { validateUserText } from '../src/utils/profanity';
import { useProfileStatus } from '../src/hooks/useProfileStatus';
import { spacing, borderRadius } from '../src/styles/common';
import PhoneInput from '../src/components/PhoneInput';
import { passwordPolicyErrors } from '../src/utils/passwordPolicy';
import {
  PRIMARY_COLOR,
  DANGER_COLOR,
  WHITE,
  GRAY_50,
  GRAY_100,
  GRAY_200,
  GRAY_400,
  GRAY_500,
  GRAY_700,
  GRAY_900,
  DANGER_BG,
  DANGER_BORDER,
  SUCCESS_BG,
  WARNING_BG,
  WARNING_BG_STRONG,
  WARNING_BORDER,
  WARNING_DARK,
} from '../src/constants/theme';

function getInitials(name: string | null, email: string | null): string {
  if (name) {
    const parts = name.trim().split(/\s+/);
    return parts.length >= 2
      ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
      : name.slice(0, 2).toUpperCase();
  }
  if (email) return email[0].toUpperCase();
  return '?';
}

function formatPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 11 && digits[0] === '1') {
    return `+1 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  return raw;
}

export default function ProfileScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { user, displayName, role, orgId, phoneVerified } = useAuth();
  const { org, clearOrg } = useOrg();
  const { primaryColor } = useOrgTheme();

  const isOwner = !!user?.uid && org?.ownerUid === user.uid;
  const [deleting, setDeleting] = useState(false);

  const [name, setName] = useState(displayName ?? '');
  const [phone, setPhone] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [savingPhone, setSavingPhone] = useState(false);
  const [editingPhone, setEditingPhone] = useState(false);
  const verifiedPhoneSnapshot = useRef('');

  // Password change (email auth only)
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [changingPw, setChangingPw] = useState(false);
  const [showPwForm, setShowPwForm] = useState(false);

  const isEmailAuth = org?.authMethod === 'email' || org?.authMethod === 'email+google';
  const isSaml = org?.authMethod === 'saml';
  const email = user?.email ?? null;

  // Phone-auth users are verified by Firebase — auto-populate & mark verified once.
  useEffect(() => {
    const firebasePhone = user?.phoneNumber;
    if (!firebasePhone || !user?.uid || !orgId || phoneVerified) return;
    const updates: Record<string, string | boolean> = { phoneVerified: true };
    if (!phone) updates.phone = firebasePhone;
    setDoc(doc(db, 'orgs', orgId, 'users', user.uid), updates, { merge: true }).catch(() => {});
    if (!phone) setPhone(firebasePhone);
  }, [user?.phoneNumber, user?.uid, orgId, phoneVerified]);

  const profileStatus = useProfileStatus();
  const showBanner = !profileStatus.isComplete && !isSaml && profileStatus.missingFields.some((f) => f !== 'Child Profile');
  const nameIncomplete = !name.trim() || name.trim().split(/\s+/).filter(Boolean).length < 2;
  const phoneIncomplete = !phone.trim();

  // Load phone from Firestore
  useEffect(() => {
    if (!user?.uid || !orgId) return;
    getDoc(doc(db, 'orgs', orgId, 'users', user.uid)).then((snap) => {
      if (snap.exists()) {
        setPhone(snap.data()?.phone ?? '');
        setName(snap.data()?.displayName ?? displayName ?? '');
      }
    }).catch(() => {});
  }, [user?.uid, orgId]);

  const handleSaveName = async () => {
    const trimmed = name.trim();
    if (!trimmed || !user?.uid || !orgId) return;
    const nameError = validateUserText(trimmed, 'Display name');
    if (nameError) {
      showAlert(nameError, 'Invalid name', 'error');
      return;
    }
    setSavingName(true);
    try {
      if (auth.currentUser) {
        await updateProfile(auth.currentUser, { displayName: trimmed });
      }
      await setDoc(
        doc(db, 'orgs', orgId, 'users', user.uid),
        { displayName: trimmed },
        { merge: true },
      );
      // Keep the public profile in sync so other users (e.g. students tapping
      // a bus marker) see the updated name without requiring a driver re-login.
      await setDoc(
        doc(db, 'orgs', orgId, 'publicUsers', user.uid),
        { displayName: trimmed },
        { merge: true },
      );
      showAlert('Name updated', 'Saved', 'success');
    } catch {
      showAlert('Failed to update name. Please try again.', 'Error', 'error');
    } finally {
      setSavingName(false);
    }
  };

  const handleSavePhone = async () => {
    const trimmed = phone.trim();
    if (!user?.uid || !orgId) return;
    setSavingPhone(true);
    try {
      const numberChanged = trimmed !== verifiedPhoneSnapshot.current;
      await setDoc(
        doc(db, 'orgs', orgId, 'users', user.uid),
        { phone: trimmed, ...(numberChanged && phoneVerified ? { phoneVerified: false } : {}) },
        { merge: true },
      );
      setEditingPhone(false);
      showAlert('Phone number saved', 'Saved', 'success');
    } catch {
      showAlert('Failed to save phone number. Please try again.', 'Error', 'error');
    } finally {
      setSavingPhone(false);
    }
  };

  const handleChangePassword = async () => {
    if (newPw !== confirmPw) {
      showAlert('Passwords do not match.', 'Error', 'error');
      return;
    }
    const unmet = passwordPolicyErrors(newPw);
    if (unmet.length > 0) {
      showAlert(`Password must include: ${unmet.join(', ')}.`, 'Error', 'error');
      return;
    }
    if (!user?.email || !auth.currentUser) return;
    setChangingPw(true);
    try {
      const credential = EmailAuthProvider.credential(user.email, currentPw);
      await reauthenticateWithCredential(auth.currentUser, credential);
      await updatePassword(auth.currentUser, newPw);
      showAlert('Password updated successfully.', 'Saved', 'success');
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      setShowPwForm(false);
    } catch (e: any) {
      const msg = e?.code === 'auth/wrong-password' || e?.code === 'auth/invalid-credential'
        ? 'Current password is incorrect.'
        : 'Failed to change password. Please try again.';
      showAlert(msg, 'Error', 'error');
    } finally {
      setChangingPw(false);
    }
  };

  const confirmDeleteAccount = async () => {
    setDeleting(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('Not authenticated.');
      const res = await fetch(`${SHUTTLER_API_URL}/account`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orgId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? 'Failed to delete account.');
      // AuthProvider's onAuthStateChanged handler resets navigation to sign-in.
      await clearOrg();
      await signOut(auth);
    } catch (e: any) {
      showAlert(e?.message ?? 'Failed to delete your account. Please try again or contact support@shuttler.net.', 'Error', 'error');
      setDeleting(false);
    }
  };

  const handleDeleteAccount = () => {
    // Owners must wind down the org first — block here and point them to billing.
    if (isOwner) {
      Alert.alert(
        'Delete your organization first',
        'As the owner of this organization, cancel your subscription and delete the organization before your account can be removed.',
        [
          { text: 'Not now', style: 'cancel' },
          { text: 'Go to Billing', onPress: () => navigation.navigate('AdminOrgSetup', { initialTab: 'billing' }) },
        ],
      );
      return;
    }
    Alert.alert(
      'Delete Account?',
      'This permanently deletes your account and personal data. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: confirmDeleteAccount },
      ],
    );
  };

  const initials = getInitials(displayName, email);

  return (
    <ScreenContainer padded={false}>
      <HeaderBar title="My Profile" />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        {/* Avatar */}
        <View style={styles.avatarSection}>
          <View style={[styles.avatar, { backgroundColor: primaryColor }]}>
            <Text style={styles.avatarInitials}>{initials}</Text>
          </View>
          <Text style={styles.roleBadge}>{role ?? 'Member'}</Text>
        </View>

        {/* Completion banner */}
        {showBanner && (
          <View style={styles.completionBanner}>
            <Icon name="info-outline" size={16} color={WARNING_DARK} />
            <Text style={styles.completionBannerText}>
              Complete your profile — add your {profileStatus.missingFields.filter((f) => f !== 'Child Profile').join(' and ')}.
            </Text>
          </View>
        )}

        {/* Name */}
        <View style={[styles.card, nameIncomplete && !isSaml && styles.cardIncomplete]}>
          <Text style={styles.cardLabel}>Display Name</Text>
          <View style={styles.fieldRow}>
            <TextInput
              style={[styles.input, isSaml && styles.inputDisabled]}
              value={name}
              onChangeText={setName}
              placeholder="Your name"
              placeholderTextColor={GRAY_400}
              autoCapitalize="words"
              editable={!isSaml && !savingName}
            />
            {isSaml ? (
              <Icon name="lock" size={18} color={GRAY_400} style={{ marginLeft: 8 }} />
            ) : (
              <TouchableOpacity
                style={[styles.saveBtn, { backgroundColor: primaryColor }, savingName && styles.saveBtnDisabled]}
                onPress={handleSaveName}
                disabled={savingName || !name.trim()}
              >
                {savingName
                  ? <ActivityIndicator size="small" color={WHITE} />
                  : <Icon name="check" size={18} color={WHITE} />}
              </TouchableOpacity>
            )}
          </View>
          {isSaml && (
            <Text style={styles.fieldNote}>Managed by your organization's SSO — contact your IT admin to update.</Text>
          )}
        </View>

        {/* Email */}
        {email && (
          <View style={styles.card}>
            <Text style={styles.cardLabel}>Email Address</Text>
            <View style={styles.readonlyRow}>
              <Icon name="email" size={16} color={GRAY_400} />
              <Text style={styles.readonlyValue}>{email}</Text>
            </View>
            <Text style={styles.fieldNote}>Email is managed by your account and cannot be changed here.</Text>
          </View>
        )}

        {/* Phone */}
        <View style={[styles.card, phoneIncomplete && styles.cardIncomplete]}>
          <View style={styles.cardLabelRow}>
            <Text style={styles.cardLabel}>Phone Number</Text>
            {phoneVerified && !editingPhone ? (
              <View style={styles.verifiedChip}>
                <Icon name="verified" size={12} color={PRIMARY_COLOR} />
                <Text style={styles.verifiedChipText}>Verified</Text>
              </View>
            ) : !phoneVerified && phone.trim() && !editingPhone ? (
              <View style={styles.unverifiedChip}>
                <Icon name="info-outline" size={12} color={WARNING_DARK} />
                <Text style={styles.unverifiedChipText}>Not verified</Text>
              </View>
            ) : null}
          </View>

          {phoneVerified && !editingPhone ? (
            // Locked display
            <View style={styles.lockedPhoneRow}>
              <Text style={styles.lockedPhoneText}>{phone}</Text>
              <TouchableOpacity
                style={[styles.changePhoneBtn, { borderColor: primaryColor }]}
                onPress={() => {
                  verifiedPhoneSnapshot.current = phone;
                  setEditingPhone(true);
                }}
              >
                <Text style={[styles.changePhoneBtnText, { color: primaryColor }]}>Change</Text>
              </TouchableOpacity>
            </View>
          ) : (
            // Editable
            <>
              <View style={styles.fieldRow}>
                <PhoneInput
                  value={phone}
                  onChange={setPhone}
                  editable={!savingPhone}
                  style={styles.phoneInput}
                />
                <TouchableOpacity
                  style={[styles.saveBtn, { backgroundColor: primaryColor }, savingPhone && styles.saveBtnDisabled]}
                  onPress={handleSavePhone}
                  disabled={savingPhone}
                >
                  {savingPhone
                    ? <ActivityIndicator size="small" color={WHITE} />
                    : <Icon name="check" size={18} color={WHITE} />}
                </TouchableOpacity>
              </View>
              {editingPhone && (
                <>
                  <Text style={styles.changePhoneNote}>
                    Saving a different number will remove verification — you'll need to verify again.
                  </Text>
                  <TouchableOpacity
                    onPress={() => { setPhone(verifiedPhoneSnapshot.current); setEditingPhone(false); }}
                    style={styles.cancelEditPhone}
                  >
                    <Text style={styles.cancelEditPhoneText}>Cancel</Text>
                  </TouchableOpacity>
                </>
              )}
              {!phoneVerified && phone.trim() && !editingPhone ? (
                <TouchableOpacity
                  style={[styles.verifyBtn, { borderColor: primaryColor }]}
                  onPress={() => navigation.navigate('PhoneVerification', { phone: phone.trim() })}
                >
                  <Icon name="verified-user" size={15} color={primaryColor} />
                  <Text style={[styles.verifyBtnText, { color: primaryColor }]}>Verify this number →</Text>
                </TouchableOpacity>
              ) : null}
            </>
          )}

          <Text style={styles.fieldNote}>Used for notifications and driver contact. Not shared publicly.</Text>
        </View>

        {/* Change password */}
        {isEmailAuth && (
          <View style={styles.card}>
            <TouchableOpacity
              style={styles.changePasswordRow}
              onPress={() => setShowPwForm((v) => !v)}
            >
              <Icon name="lock" size={18} color={primaryColor} />
              <Text style={[styles.changePasswordLabel, { color: primaryColor }]}>Change Password</Text>
              <Icon name={showPwForm ? 'expand-less' : 'expand-more'} size={20} color={GRAY_400} />
            </TouchableOpacity>

            {showPwForm && (
              <View style={styles.pwForm}>
                <TextInput
                  style={styles.input}
                  value={currentPw}
                  onChangeText={setCurrentPw}
                  placeholder="Current password"
                  placeholderTextColor={GRAY_400}
                  secureTextEntry
                />
                <TextInput
                  style={styles.input}
                  value={newPw}
                  onChangeText={setNewPw}
                  placeholder="New password (8+ chars, upper/lower/number/symbol)"
                  placeholderTextColor={GRAY_400}
                  secureTextEntry
                />
                <TextInput
                  style={styles.input}
                  value={confirmPw}
                  onChangeText={setConfirmPw}
                  placeholder="Confirm new password"
                  placeholderTextColor={GRAY_400}
                  secureTextEntry
                />
                <TouchableOpacity
                  style={[
                    styles.fullBtn,
                    { backgroundColor: primaryColor },
                    (changingPw || !currentPw || !newPw || !confirmPw) && styles.saveBtnDisabled,
                  ]}
                  onPress={handleChangePassword}
                  disabled={changingPw || !currentPw || !newPw || !confirmPw}
                >
                  {changingPw
                    ? <ActivityIndicator size="small" color={WHITE} />
                    : <Text style={styles.fullBtnText}>Update Password</Text>}
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}

        {/* Danger zone — self-service account deletion (Apple requirement) */}
        <View style={[styles.card, styles.dangerCard]}>
          <Text style={styles.cardLabel}>Danger Zone</Text>
          <Text style={styles.dangerHint}>
            {isOwner
              ? 'You own this organization. Cancel your subscription and delete the organization before deleting your account.'
              : 'Permanently delete your account and personal data. This cannot be undone.'}
          </Text>
          <TouchableOpacity
            style={[styles.deleteBtn, deleting && styles.saveBtnDisabled]}
            onPress={handleDeleteAccount}
            disabled={deleting}
          >
            {deleting ? (
              <ActivityIndicator size="small" color={DANGER_COLOR} />
            ) : (
              <>
                <Icon name="delete-forever" size={18} color={DANGER_COLOR} />
                <Text style={styles.deleteBtnText}>Delete Account</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingHorizontal: spacing.screenPadding,
    paddingTop: spacing.section,
    paddingBottom: spacing.section * 2,
  },
  avatarSection: {
    alignItems: 'center',
    marginBottom: spacing.section * 1.5,
  },
  avatar: {
    width: 80,
    height: 80,
    borderRadius: 40,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 10,
  },
  avatarInitials: {
    fontSize: 30,
    fontWeight: '700',
    color: WHITE,
  },
  roleBadge: {
    fontSize: 12,
    fontWeight: '600',
    color: GRAY_500,
    textTransform: 'capitalize',
    backgroundColor: GRAY_100,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: borderRadius.md,
  },
  completionBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: WARNING_BG_STRONG,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: WARNING_BORDER,
    padding: 12,
    marginBottom: 14,
  },
  completionBannerText: {
    flex: 1,
    fontSize: 13,
    color: WARNING_DARK,
    lineHeight: 18,
  },
  card: {
    backgroundColor: WHITE,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: GRAY_200,
    padding: 16,
    marginBottom: 12,
    gap: 10,
  },
  cardIncomplete: {
    borderColor: WARNING_BORDER,
  },
  dangerCard: {
    borderColor: DANGER_BORDER,
    backgroundColor: DANGER_BG,
  },
  dangerHint: {
    fontSize: 13,
    color: GRAY_500,
    lineHeight: 18,
  },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1.5,
    borderColor: DANGER_COLOR,
    borderRadius: 10,
    paddingVertical: 12,
    backgroundColor: WHITE,
  },
  deleteBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: DANGER_COLOR,
  },
  cardLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: GRAY_400,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  verifiedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: SUCCESS_BG,
    borderRadius: borderRadius.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  verifiedChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: PRIMARY_COLOR,
  },
  unverifiedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: WARNING_BG_STRONG,
    borderRadius: borderRadius.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  unverifiedChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: WARNING_DARK,
  },
  verifyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 14,
    alignSelf: 'flex-start',
  },
  verifyBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  phoneInput: {
    flex: 1,
  },
  input: {
    flex: 1,
    backgroundColor: GRAY_50,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: GRAY_200,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    color: GRAY_900,
  },
  inputDisabled: {
    color: GRAY_400,
    backgroundColor: GRAY_100,
  },
  saveBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
  },
  saveBtnDisabled: { opacity: 0.45 },
  readonlyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  readonlyValue: {
    fontSize: 15,
    color: GRAY_700,
  },
  fieldNote: {
    fontSize: 12,
    color: GRAY_400,
    lineHeight: 17,
  },
  lockedPhoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
    marginBottom: 4,
  },
  lockedPhoneText: {
    fontSize: 16,
    fontWeight: '500',
    color: GRAY_900,
    flex: 1,
  },
  changePhoneBtn: {
    borderWidth: 1.5,
    borderRadius: borderRadius.sm,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  changePhoneBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  changePhoneNote: {
    fontSize: 12,
    color: WARNING_DARK,
    backgroundColor: WARNING_BG,
    borderRadius: borderRadius.sm,
    padding: 10,
    lineHeight: 17,
    marginBottom: 6,
  },
  cancelEditPhone: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
    marginBottom: 4,
  },
  cancelEditPhoneText: {
    fontSize: 13,
    color: GRAY_400,
    fontWeight: '500',
  },
  changePasswordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  changePasswordLabel: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
  },
  pwForm: {
    gap: 10,
    paddingTop: 4,
  },
  fullBtn: {
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
  },
  fullBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: WHITE,
  },
});
