import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useAccountSwitcher } from '../../hooks/useAccountSwitcher';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

/**
 * 添加本机账号页（抖音式无缝多账号）：
 * - 登录新账号时**不退出/不吊销**当前活跃账号的会话；
 * - 登录成功后两个账号都会保存在硬件加密保险箱中，后续可一键免密无缝互切且同时接收消息提醒；
 * - 点击返回取消添加时，原账号保持登录状态不受任何影响。
 */
export default function AddAccountScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user, signIn, signUp } = useAuth()!;
  const { accounts } = useAccountSwitcher();
  const params = useLocalSearchParams<{ hintName?: string; hintEmailMasked?: string }>();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const isRegister = mode === 'register';
  const atAccountCap = !params.hintName && accounts.length >= 5;

  const executeAuth = async (cleanEmail: string) => {
    setErrorMsg('');
    setLoading(true);
    try {
      const result = isRegister
        ? await signUp(cleanEmail, password)
        : await signIn(cleanEmail, password);
      if (result.error) {
        haptic.error();
        setErrorMsg(result.error.message || (isRegister ? '注册失败，请重试' : '登录失败，请检查账号密码'));
        return;
      }
      haptic.success();
      if (router.canDismiss()) router.dismissAll();
      router.replace('/(tabs)');
    } catch {
      haptic.error();
      setErrorMsg('网络连接失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async () => {
    const cleanEmail = email.trim();
    if (!cleanEmail.includes('@')) {
      haptic.error();
      setErrorMsg('请输入有效的邮箱地址');
      return;
    }
    if (!params.hintName && user?.email && cleanEmail.toLowerCase() === user.email.trim().toLowerCase()) {
      haptic.warning();
      setErrorMsg('该邮箱已是当前正在使用的账号，无需重复添加');
      return;
    }
    if (!password) {
      haptic.error();
      setErrorMsg('请输入密码');
      return;
    }
    if (isRegister) {
      if ([...password].length < 8 || !/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
        haptic.error();
        setErrorMsg('密码需至少 8 位且包含字母与数字');
        return;
      }
    }

    if (atAccountCap) {
      Alert.alert(
        '本机账号数已达上限',
        '本机最多保留 5 个免密切换账号。继续添加将自动移除最久未使用的非当前账号，确定继续吗？',
        [
          { text: '取消', style: 'cancel' },
          { text: '继续添加', onPress: () => void executeAuth(cleanEmail) },
        ],
      );
      return;
    }

    await executeAuth(cleanEmail);
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <SettingsPage
        title={params.hintName ? `验证「${params.hintName}」` : isRegister ? '注册新账号' : '添加本机账号'}
        footer="原账号会话将保留在本机硬件加密保险箱中，登录新账号后可在「切换账号」中一键免密无缝切换。"
      >
        {params.hintName ? (
          <Text style={[profileType.caption, font('400'), styles.hintBanner, { color: palette.secondaryText }]}>
            {`请输入「${params.hintName}」${params.hintEmailMasked ? `（${params.hintEmailMasked}）` : ''}的邮箱与密码，验证后即可恢复一键免密切换。`}
          </Text>
        ) : null}

        <GroupTitle style={styles.firstTitle}>
          {isRegister ? '注册并添加到本机' : '登录已有账号'}
        </GroupTitle>
        <Group>
          <View style={[styles.inputRow, { borderBottomColor: palette.separator }]}>
            <Text style={[profileType.rowTitle, font('500'), styles.inputLabel, { color: palette.primaryText }]}>
              邮箱
            </Text>
            <TextInput
              style={[styles.input, font('400'), { color: palette.primaryText }]}
              placeholder="输入账号邮箱"
              placeholderTextColor={palette.mutedText}
              value={email}
              onChangeText={(v) => {
                setEmail(v);
                if (errorMsg) setErrorMsg('');
              }}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
            />
          </View>

          <View style={styles.inputRowLast}>
            <Text style={[profileType.rowTitle, font('500'), styles.inputLabel, { color: palette.primaryText }]}>
              密码
            </Text>
            <TextInput
              style={[styles.input, font('400'), { color: palette.primaryText }]}
              placeholder={isRegister ? '设置至少 8 位字母+数字密码' : '输入登录密码'}
              placeholderTextColor={palette.mutedText}
              value={password}
              onChangeText={(v) => {
                setPassword(v);
                if (errorMsg) setErrorMsg('');
              }}
              secureTextEntry={!showPassword}
              returnKeyType="done"
              onSubmitEditing={() => {
                if (!loading) void handleSubmit();
              }}
            />
            <Pressable
              onPress={() => setShowPassword((v) => !v)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={showPassword ? '隐藏密码' : '显示密码'}
              style={styles.eyeBtn}
            >
              <Ionicons
                name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                size={20}
                color={palette.mutedText}
              />
            </Pressable>
          </View>
        </Group>

        {atAccountCap ? (
          <Text style={[profileType.caption, font('400'), styles.capHint, { color: palette.secondaryText }]}>
            提示：本机已保存 5 个账号，继续添加将自动移除最久未使用的非当前账号。
          </Text>
        ) : null}

        {errorMsg ? (
          <Text style={[styles.errorText, font('400'), { color: palette.danger }]}>{errorMsg}</Text>
        ) : null}

        <Pressable
          disabled={loading}
          onPress={() => {
            void handleSubmit();
          }}
          accessibilityRole="button"
          accessibilityLabel={isRegister ? '注册并切换' : '登录并切换'}
          style={({ pressed }) => [
            styles.submitBtn,
            { backgroundColor: palette.accent, opacity: loading ? 0.6 : pressed && Platform.OS === 'ios' ? 0.84 : 1 },
          ]}
        >
          {loading ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <Text style={[styles.submitText, font('600')]}>
              {isRegister ? '注册并无缝切入' : '登录并无缝切入'}
            </Text>
          )}
        </Pressable>

        {!params.hintName ? (
          <Pressable
            onPress={() => {
              haptic.light();
              setErrorMsg('');
              setMode((m) => (m === 'login' ? 'register' : 'login'));
            }}
            style={({ pressed }) => [styles.toggleBtn, pressed && { opacity: 0.65 }]}
          >
            <Text style={[styles.toggleText, font('500'), { color: palette.accent }]}>
              {isRegister ? '已有账号？直接登录' : '没有账号？注册一个新账号'}
            </Text>
          </Pressable>
        ) : null}
      </SettingsPage>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  firstTitle: { marginTop: 4 },
  hintBanner: {
    marginBottom: 12,
    lineHeight: 19,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    height: 54,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  inputRowLast: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    height: 54,
    gap: 12,
  },
  inputLabel: {
    width: 52,
  },
  input: {
    flex: 1,
    fontSize: 16,
    height: '100%',
  },
  eyeBtn: {
    paddingHorizontal: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  capHint: {
    marginTop: 10,
    paddingHorizontal: 4,
    lineHeight: 18,
  },
  errorText: {
    marginTop: 10,
    paddingHorizontal: 4,
    fontSize: 13,
    lineHeight: 18,
  },
  submitBtn: {
    marginTop: 22,
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitText: {
    color: '#FFFFFF',
    fontSize: 16,
  },
  toggleBtn: {
    marginTop: 16,
    alignItems: 'center',
    paddingVertical: 8,
  },
  toggleText: {
    fontSize: 14,
  },
});
