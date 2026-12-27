import type { AuthErrorLike } from '../types/auth';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as Haptics from 'expo-haptics';

import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { useAccountSwitcher } from '../hooks/useAccountSwitcher';
import GlassSurface from '../components/ui/GlassSurface';
import SemanticIcon from '../components/ui/SemanticIcon';
import { useSharedTypography } from '../components/ui/sharedTypography';
import { profileColors, profileType } from '../components/profile/profileDesign';

// 🔒 安全审计 #12：将 Supabase 原始错误映射为友好文案，避免泄露表名/约束名/SQL 细节
const mapAuthError = (error: AuthErrorLike | null, isLoginMode: boolean) => {
  const code = error?.code || '';
  const raw = (error?.message || '').toLowerCase();

  if (code === 'invalid_credentials' || raw.includes('invalid login credentials')) {
    return '登录失败，请检查账号密码';
  }
  if (code === 'email_not_confirmed' || raw.includes('email not confirmed')) {
    return '邮箱尚未验证，请先前往邮箱点击验证链接';
  }
  if (code === 'user_already_exists' || code === 'email_exists' || raw.includes('already registered')) {
    return '该邮箱已被注册，请直接登录';
  }
  if (code === 'weak_password' || raw.includes('password should be at least')) {
    return '密码强度不足，请设置至少 8 位密码';
  }
  if (code === 'over_email_send_rate_limit' || raw.includes('rate limit')) {
    return '操作过于频繁，请稍后再试';
  }
  if (raw.includes('network') || raw.includes('fetch')) {
    return '网络连接失败，请稍后重试';
  }
  return isLoginMode ? '登录失败，请检查账号密码' : '注册失败，请稍后重试';
};

export default function AuthScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const router = useRouter();
  const { signIn, signUp } = useAuth()!;
  const { rememberAccount } = useAccountSwitcher();

  const params = useLocalSearchParams();
  const presetEmail =
    typeof params.email === 'string' && params.email.includes('@') ? params.email : '';

  const [isLoginMode, setIsLoginMode] = useState(true);
  const [email, setEmail] = useState(presetEmail);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [shakeAnim] = useState(() => new Animated.Value(0));

  const triggerErrorShake = (msg: string) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setErrorMsg(msg);
    shakeAnim.setValue(0);
    Animated.sequence([
      Animated.timing(shakeAnim, { toValue: 10, duration: 50, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: -10, duration: 50, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: 10, duration: 50, useNativeDriver: true }),
      Animated.timing(shakeAnim, { toValue: 0, duration: 50, useNativeDriver: true }),
    ]).start();
  };

  // 🔒 安全审计 #11：密码强度校验（至少 8 位），返回 null 表示通过
  const validatePassword = (pwd: string) => {
    if (!pwd) return '请输入密码';
    if (pwd.length < 8) return '密码至少需要 8 位字符';
    if (!/[a-zA-Z]/.test(pwd)) return '密码需包含至少一个字母';
    if (!/\d/.test(pwd)) return '密码需包含至少一个数字';
    return null;
  };

  const toggleMode = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setIsLoginMode((prev) => !prev);
    setErrorMsg('');
  };

  const handleAuth = async () => {
    if (!email.includes('@')) {
      triggerErrorShake('请输入有效的邮箱地址');
      return;
    }

    if (!isLoginMode) {
      const pwdError = validatePassword(password);
      if (pwdError) {
        triggerErrorShake(pwdError);
        return;
      }
    } else if (!password) {
      triggerErrorShake('请输入密码');
      return;
    }

    setLoading(true);
    setErrorMsg('');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    try {
      const { data, error } = isLoginMode
        ? await signIn(email, password)
        : await signUp(email, password);

      if (error) {
        triggerErrorShake(mapAuthError(error, isLoginMode));
      } else if (!data?.user?.id) {
        triggerErrorShake('服务器未返回有效用户信息，请重试');
      } else {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

        if (data?.session) {
          await rememberAccount({
            id: data.user.id,
            email: data.user.email || email,
            nickname: (data.user.user_metadata?.nickname as string) || '',
            syncId: (data.user.user_metadata?.sync_id as string) || '',
          });
        }

        if (!isLoginMode && !data?.session) {
          Alert.alert('注册成功', '请前往邮箱点击验证链接激活账号。');
          toggleMode();
        } else {
          if (router.canGoBack()) router.back();
          else router.replace('/');
        }
      }
    } catch {
      triggerErrorShake('网络连接失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  const horizontalInset = Math.max(20, insets.left + 12, insets.right + 12);
  const headerTop = Math.max(insets.top + 8, 16);
  const canDismiss = router.canGoBack();

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[styles.content, { paddingHorizontal: horizontalInset, paddingTop: headerTop + 44 }]}
      >
        <Animated.View
          style={[
            styles.formCard,
            width >= 600 && styles.formCardTablet,
            { transform: [{ translateX: shakeAnim }] },
          ]}
        >
          <View style={styles.headerBox}>
            <View style={[styles.brandBadge, { backgroundColor: palette.avatarBg }]}>
              <Text style={[styles.brandLetter, font('700'), { color: palette.avatarText }]}>
                S
              </Text>
            </View>
            <Text style={[profileType.subPageTitle, font('700'), styles.title, { color: palette.primaryText }]}>
              {isLoginMode ? '连接 Sync' : '创建账号'}
            </Text>
            <Text style={[profileType.body, font('400'), { color: palette.secondaryText }]}>
              {isLoginMode ? '使用云端账号同步健康、影院与聊天' : '输入邮箱与密码完成注册'}
            </Text>
          </View>

          <View style={[styles.inputGroupCard, { backgroundColor: palette.cardBg }]}>
            <View style={[styles.inputRow, { borderBottomColor: palette.separator }]}>
              <TextInput
                style={[styles.input, font('400'), { color: palette.primaryText }]}
                placeholder="邮箱地址"
                placeholderTextColor={palette.mutedText}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                value={email}
                onChangeText={setEmail}
              />
            </View>

            <View style={styles.inputRowLast}>
              <TextInput
                style={[styles.input, font('400'), { color: palette.primaryText }]}
                placeholder={isLoginMode ? '密码' : '密码（至少 8 位，含字母与数字）'}
                placeholderTextColor={palette.mutedText}
                secureTextEntry
                value={password}
                onChangeText={setPassword}
                returnKeyType="done"
                onSubmitEditing={handleAuth}
              />
            </View>
          </View>

          {!isLoginMode && password.length > 0 && (
            <Text
              style={[
                styles.hintText,
                font('500'),
                { color: validatePassword(password) ? palette.danger : palette.success },
              ]}
            >
              {validatePassword(password) || '密码强度符合要求'}
            </Text>
          )}

          {errorMsg ? (
            <Text style={[styles.errorText, font('500'), { color: palette.danger }]}>
              {errorMsg}
            </Text>
          ) : null}

          <Pressable
            style={({ pressed }) => [
              styles.mainBtn,
              { backgroundColor: palette.accent, opacity: loading ? 0.65 : pressed && Platform.OS === 'ios' ? 0.85 : 1 },
            ]}
            onPress={handleAuth}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel={isLoginMode ? '登录' : '注册'}
          >
            {loading ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={[styles.mainBtnText, font('600')]}>
                {isLoginMode ? '登录' : '注册'}
              </Text>
            )}
          </Pressable>

          <Pressable
            style={({ pressed }) => [styles.switchBtn, pressed && styles.pressed]}
            onPress={toggleMode}
            accessibilityRole="button"
          >
            <Text style={[profileType.body, font('500'), { color: palette.accent }]}>
              {isLoginMode ? '尚未拥有账号？点此创建' : '已有账号？点此登录'}
            </Text>
          </Pressable>
        </Animated.View>
      </KeyboardAvoidingView>

      {canDismiss ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.topBar,
            {
              top: headerTop,
              paddingHorizontal: horizontalInset,
            },
          ]}
        >
          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="关闭"
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <GlassSurface dark={isDark} radius={22} style={styles.closeCircle}>
              <SemanticIcon name="close" size={18} color={palette.primaryText} />
            </GlassSurface>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, position: 'relative' },
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
  },
  closeCircle: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closePlaceholder: { width: 44, height: 44 },
  content: { flex: 1, justifyContent: 'center' },
  formCard: { width: '100%', paddingBottom: 60 },
  formCardTablet: { maxWidth: 440, alignSelf: 'center' },
  headerBox: { alignItems: 'center', marginBottom: 32 },
  brandBadge: {
    width: 68,
    height: 68,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  brandLetter: { fontSize: 30, lineHeight: 34 },
  title: { marginBottom: 8 },
  inputGroupCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
    marginBottom: 14,
  },
  inputRow: {
    height: 56,
    justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  inputRowLast: {
    height: 56,
    justifyContent: 'center',
  },
  input: { fontSize: 16, height: '100%' },
  hintText: { fontSize: 12, marginBottom: 12, paddingHorizontal: 8 },
  errorText: { fontSize: 13, textAlign: 'center', marginBottom: 14 },
  mainBtn: {
    height: 52,
    borderRadius: 26,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 8,
    marginBottom: 18,
  },
  mainBtnText: { color: '#ffffff', fontSize: 16 },
  switchBtn: { alignSelf: 'center', padding: 8 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
