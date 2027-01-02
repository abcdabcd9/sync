import type { AuthErrorLike } from '../types/auth';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import * as Haptics from 'expo-haptics';

import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { useAccountSwitcher } from '../hooks/useAccountSwitcher';
import { getCachedProfileSync, readProfileCache } from '../hooks/profile/useProfileCache';
import { useLocalAvatarUri } from '../services/avatarDiskCache';
import GlassSurface from '../components/ui/GlassSurface';
import SemanticIcon from '../components/ui/SemanticIcon';
import ActionSheetModal from '../components/ui/ActionSheetModal';
import { useSharedTypography } from '../components/ui/sharedTypography';
import { chatColors } from '../components/chat/chatDesign';

type AuthStep = 'welcome' | 'login' | 'relogin' | 'register';

// 🔒 安全审计 #12：将认证原始错误映射为友好中文文案，避免泄露底层细节；已本地化的中文文案直接透传
const mapAuthError = (error: AuthErrorLike | null, isLoginMode: boolean) => {
  const code = error?.code || '';
  const msg = (error?.message || '').trim();
  const raw = msg.toLowerCase();

  if (code === 'invalid_credentials' || raw.includes('invalid login credentials') || raw.includes('invalid_credentials')) {
    return '登录失败，请检查账号密码';
  }
  if (code === 'email_not_confirmed' || raw.includes('email not confirmed')) {
    return '邮箱尚未验证，请先前往邮箱点击验证链接';
  }
  if (code === 'user_already_exists' || code === 'email_exists' || raw.includes('already registered') || raw.includes('username_taken')) {
    return '该邮箱已被注册，请直接登录';
  }
  if (code === 'weak_password' || raw.includes('password should be at least') || raw.includes('password_too_short')) {
    if (msg && /[\u4e00-\u9fa5]/.test(msg) && msg.length <= 60) {
      return msg;
    }
    return '密码强度不足，请设置至少 8 位包含字母与数字的密码';
  }
  if (code === 'over_email_send_rate_limit' || raw.includes('rate limit') || raw.includes('rate_limited')) {
    return '操作过于频繁，请稍后再试';
  }
  if (raw.includes('network') || raw.includes('fetch')) {
    return '网络连接失败，请稍后重试';
  }
  // useAuth.tsx 已映射好的安全中文错误直接透传，避免吞掉如「邮箱格式错误」等明确提示
  if (msg && /[\u4e00-\u9fa5]/.test(msg) && msg.length <= 60) {
    return msg;
  }
  return isLoginMode ? '登录失败，请检查账号密码' : '注册失败，请稍后重试';
};

/**
 * 登录与注册页（对齐 Figma `01–05` 微信结构 5 态定稿）：
 * 1. 初始欢迎态（深邃夜空蓝色星球，无多余图标文字 + 底部双全弹丸按钮）
 * 2. 邮箱登录态（经典下划线表单 + 全弹丸主钮）
 * 3. 已有账号手动退出态（展示实时账号头像 + 密码输入 + 全弹丸登录）
 * 4. 注册状态（邮箱 + 密码 + 协议确认 + 全弹丸继续）
 * 5. 更多弹层（统一 ActionSheetModal）
 */
export default function AuthScreen() {
  const { isDark } = useAppTheme();
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const router = useRouter();
  const { signIn, signUp } = useAuth()!;
  const { accounts, rememberAccount } = useAccountSwitcher();

  const params = useLocalSearchParams();
  const presetEmail =
    typeof params.email === 'string' && params.email.includes('@') ? params.email : '';

  const lastAccount = accounts[0] ?? null;

  const [stepOverride, setStep] = useState<AuthStep | null>(() =>
    presetEmail ? 'login' : null
  );
  const step: AuthStep = stepOverride ?? (lastAccount ? 'relogin' : 'welcome');
  const [cachedAvatarUrl, setCachedAvatarUrl] = useState<string | null>(() =>
    lastAccount?.avatarUrl || getCachedProfileSync(lastAccount?.id)?.avatar_url || null,
  );
  const { uri: resolvedReloginAvatarUri, markBroken: markReloginAvatarBroken } = useLocalAvatarUri(
    lastAccount?.id ?? null,
    cachedAvatarUrl || lastAccount?.avatarUrl || null,
    'avatar',
  );
  const [failedReloginAvatarUri, setFailedReloginAvatarUri] = useState<string | null>(null);

  const [email, setEmail] = useState(presetEmail);
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);

  const [shakeAnim] = useState(() => new Animated.Value(0));

  // 加载上次记住账号的实时缓存头像（切换或清空时显式置 null）
  useEffect(() => {
    let cancelled = false;
    if (!lastAccount?.id) {
      setTimeout(() => {
        if (!cancelled) setCachedAvatarUrl(null);
      }, 0);
      return () => {
        cancelled = true;
      };
    }
    readProfileCache(lastAccount.id)
      .then((rec) => {
        if (!cancelled) {
          setCachedAvatarUrl(rec?.avatar_url || null);
        }
      })
      .catch(() => {
        if (!cancelled) setCachedAvatarUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [lastAccount?.id]);

  const pageBg = isDark ? '#202124' : '#F2F2F7';
  const primaryText = isDark ? '#F5F5F7' : '#17171A';
  const secondaryText = isDark ? '#A6A6AE' : '#6B6B73';
  const mutedText = isDark ? '#787880' : '#8E8E93';
  const hairline = isDark ? '#323338' : '#DCDCE2';
  const accent = isDark ? '#0A84FF' : '#007AFF';
  const danger = isDark ? '#FF453A' : '#FF3B30';
  const success = isDark ? '#30D158' : '#34C759';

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

  // 🔒 密码强度校验（与服务端 convex/auth.ts MIN_PASSWORD_LEN = 8 严格一致）
  const validatePassword = (pwd: string) => {
    if (!pwd) return '请输入密码';
    if (/^\s|\s$/.test(pwd)) return '密码首尾不能包含空格';
    if ([...pwd].length < 8) return '密码至少需要 8 位字符';
    if (!/[a-zA-Z]/.test(pwd)) return '密码需包含至少一个字母';
    if (!/\d/.test(pwd)) return '密码需包含至少一个数字';
    return null;
  };

  const isRegister = step === 'register';
  const isLoginLike = step === 'login' || step === 'relogin';

  const handleSubmit = async () => {
    const targetEmail = email.trim();
    if (!targetEmail.includes('@')) {
      triggerErrorShake('请输入有效的邮箱地址');
      return;
    }

    if (isRegister) {
      if (!agreed) {
        triggerErrorShake('请先阅读并同意隐私政策与服务协议');
        return;
      }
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
      const { data, error } = isLoginLike
        ? await signIn(targetEmail, password)
        : await signUp(targetEmail, password);

      if (error) {
        triggerErrorShake(mapAuthError(error, isLoginLike));
      } else if (!data?.user?.id) {
        triggerErrorShake('服务器未返回有效用户信息，请重试');
      } else {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

        if (data?.session) {
          await rememberAccount({
            id: data.user.id,
            email: data.user.email || targetEmail,
            nickname: (data.user.user_metadata?.nickname as string) || '',
            syncId: (data.user.user_metadata?.sync_id as string) || '',
          });
        }

        if (isRegister && !data?.session) {
          Alert.alert('注册成功', '请前往邮箱点击验证链接激活账号。');
          setStep('login');
          setPassword('');
        } else if (router.canGoBack()) {
          router.back();
        } else {
          router.replace('/');
        }
      }
    } catch {
      triggerErrorShake('网络连接失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  const handleOtpLogin = async () => {
    Alert.alert(
      '暂未开启邮箱验证码登录',
      '当前版本已升级至 Convex 极速直连认证，请直接使用邮箱与密码登录。',
    );
  };

  const handleResetPassword = async () => {
    Alert.alert(
      '找回密码',
      '当前版本暂未开通邮件重置通道，请使用原密码登录或注册新账号。',
    );
  };

  const handleClose = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (step === 'login' || step === 'register') {
      setErrorMsg('');
      setPassword('');
      setStep(lastAccount ? 'relogin' : 'welcome');
      return;
    }
    if (router.canGoBack()) router.back();
  };

  const headerTop = Math.max(insets.top + 10, 20);
  const canShowClose = step === 'login' || step === 'register' || router.canGoBack();

  // === 01 · 初始欢迎态：星空地球无字无图标 + 底部双全弹丸按钮 ===
  if (step === 'welcome') {
    const sphereSize = Math.min(width * 0.72, 320);
    return (
      <View style={styles.welcomeRoot}>
        <StatusBar style="light" />
        <LinearGradient
          colors={['#060B16', '#0B162C', '#070E1D']}
          locations={[0, 0.48, 1]}
          style={StyleSheet.absoluteFill}
        />

        {/* Smooth atmospheric sphere */}
        <View style={styles.sphereStage}>
          <View
            style={[
              styles.sphereGlow,
              {
                width: sphereSize * 1.18,
                height: sphereSize * 1.18,
                borderRadius: sphereSize * 0.59,
              },
            ]}
          />
          <LinearGradient
            colors={['#4F84C4', '#1B3F72', '#091529']}
            start={{ x: 0.2, y: 0.12 }}
            end={{ x: 0.85, y: 0.88 }}
            style={[
              styles.sphereCore,
              {
                width: sphereSize,
                height: sphereSize,
                borderRadius: sphereSize / 2,
              },
            ]}
          />
        </View>

        <View
          style={[
            styles.welcomeFooter,
            { paddingBottom: Math.max(insets.bottom + 24, 36) },
          ]}
        >
          <Pressable
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setErrorMsg('');
              setStep('login');
            }}
            accessibilityRole="button"
            accessibilityLabel="登录"
            style={({ pressed }) => [
              styles.welcomeBtnPrimary,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.welcomeBtnPrimaryText, font('600')]}>登录</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setErrorMsg('');
              setStep('register');
            }}
            accessibilityRole="button"
            accessibilityLabel="注册"
            style={({ pressed }) => [
              styles.welcomeBtnSecondary,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.welcomeBtnSecondaryText, font('600')]}>注册</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const reloginName =
    lastAccount?.nickname?.trim() || lastAccount?.emailMasked || 'Sync 用户';
  const reloginDisplay = lastAccount?.emailMasked || lastAccount?.nickname || '上次登录的账号';
  const avatarTone = (isDark ? chatColors.dark : chatColors.light).swatches[0] ?? {
    bg: isDark ? '#34475e' : '#e1e9f5',
    text: isDark ? '#b2c9ea' : '#365e91',
  };

  return (
    <View style={[styles.container, { backgroundColor: pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      {canShowClose ? (
        <View style={[styles.topBar, { top: headerTop, left: Math.max(18, insets.left + 12) }]}>
          <Pressable
            onPress={handleClose}
            accessibilityRole="button"
            accessibilityLabel="关闭"
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <GlassSurface dark={isDark} radius={22} style={styles.closeGlass}>
              <SemanticIcon name="close" size={18} color={primaryText} />
            </GlassSurface>
          </Pressable>
        </View>
      ) : null}

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            {
              paddingTop: headerTop + 68,
              paddingBottom: Math.max(insets.bottom + 24, 32),
            },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Animated.View
            style={[
              styles.formColumn,
              { transform: [{ translateX: shakeAnim }] },
            ]}
          >
            {step === 'relogin' ? (
              <View style={styles.reloginHeader}>
                <View style={[styles.reloginAvatar, { backgroundColor: avatarTone.bg }]}>
                  <Text
                    style={[
                      styles.reloginAvatarText,
                      font('600'),
                      { color: avatarTone.text },
                    ]}
                  >
                    {reloginName.slice(0, 1).toUpperCase()}
                  </Text>
                  {resolvedReloginAvatarUri && failedReloginAvatarUri !== resolvedReloginAvatarUri ? (
                    <Image
                      source={{ uri: resolvedReloginAvatarUri }}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      transition={0}
                      recyclingKey={lastAccount?.id || 'relogin-avatar'}
                      style={StyleSheet.absoluteFill}
                      onError={() => {
                        markReloginAvatarBroken(resolvedReloginAvatarUri);
                        setFailedReloginAvatarUri(resolvedReloginAvatarUri);
                      }}
                    />
                  ) : null}
                </View>
                <Text style={[styles.reloginTitle, font('600'), { color: primaryText }]}>
                  {reloginDisplay}
                </Text>
              </View>
            ) : (
              <Text style={[styles.pageHeading, font('700'), { color: primaryText }]}>
                {isRegister ? '用邮箱注册' : '邮箱登录'}
              </Text>
            )}

            {/* 微信结构下划线表单：灰线贯穿行底、间距克制 */}
            <View style={styles.formRows}>
              <View style={[styles.underlineRow, { borderBottomColor: hairline }]}>
                <Text style={[styles.fieldLabel, font('500'), { color: primaryText }]}>
                  邮箱
                </Text>
                <TextInput
                  style={[styles.fieldInput, font('400'), { color: primaryText }]}
                  placeholder={step === 'relogin' ? '请输入完整邮箱以验证' : '请填写邮箱地址'}
                  placeholderTextColor={mutedText}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={email}
                  onChangeText={setEmail}
                />
              </View>

              <View style={[styles.underlineRow, { borderBottomColor: hairline }]}>
                <Text style={[styles.fieldLabel, font('500'), { color: primaryText }]}>
                  密码
                </Text>
                <TextInput
                  style={[styles.fieldInput, font('400'), { color: primaryText }]}
                  placeholder={isRegister ? '请设置密码（至少 8 位）' : '请填写 Sync 密码'}
                  placeholderTextColor={mutedText}
                  secureTextEntry
                  value={password}
                  onChangeText={setPassword}
                  returnKeyType="done"
                  onSubmitEditing={() => {
                    void handleSubmit();
                  }}
                />
              </View>
            </View>

            <Text style={[styles.formSubHint, font('400'), { color: mutedText }]}>
              {isRegister
                ? '注册后自动登录，无需等待验证邮件'
                : '上述邮箱与密码仅用于 Sync 登录验证'}
            </Text>

            {isLoginLike ? (
              <Pressable
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  void handleOtpLogin();
                }}
                disabled={loading}
                style={({ pressed }) => [styles.otpLinkBtn, pressed && styles.pressed]}
              >
                <Text style={[styles.otpLinkText, font('500'), { color: accent }]}>
                  用邮箱验证码登录
                </Text>
              </Pressable>
            ) : null}

            {isRegister && password.length > 0 ? (
              <Text
                style={[
                  styles.statusHint,
                  font('500'),
                  { color: validatePassword(password) ? danger : success },
                ]}
              >
                {validatePassword(password) || '密码强度符合要求'}
              </Text>
            ) : null}

            {errorMsg ? (
              <Text style={[styles.statusHint, font('500'), { color: danger }]}>
                {errorMsg}
              </Text>
            ) : null}
          </Animated.View>

          {/* 底部主操作区：全弹丸主按钮 + 底部快捷链接 */}
          <View style={styles.bottomBlock}>
            {isRegister ? (
              <Pressable
                onPress={() => {
                  Haptics.selectionAsync();
                  setAgreed((prev) => !prev);
                }}
                style={styles.agreeRow}
              >
                <View
                  style={[
                    styles.agreeRadio,
                    {
                      borderColor: agreed ? accent : mutedText,
                      backgroundColor: agreed ? accent : 'transparent',
                    },
                  ]}
                >
                  {agreed ? <SemanticIcon name="check" size={11} color="#FFFFFF" /> : null}
                </View>
                <Text style={[styles.agreeText, font('400'), { color: secondaryText }]}>
                  我已阅读并同意《隐私政策与服务协议》
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                void handleSubmit();
              }}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={step === 'relogin' ? '登录' : '同意并继续'}
              style={({ pressed }) => [
                styles.primaryPillBtn,
                {
                  backgroundColor: isDark ? '#0A84FF' : '#007AFF',
                  opacity: loading ? 0.65 : pressed && Platform.OS === 'ios' ? 0.85 : 1,
                },
              ]}
            >
              {loading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={[styles.primaryPillText, font('600')]}>
                  {step === 'relogin' ? '登录' : '同意并继续'}
                </Text>
              )}
            </Pressable>

            <View style={styles.footerLinks}>
              {step === 'relogin' ? (
                <>
                  <Pressable
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setEmail('');
                      setPassword('');
                      setErrorMsg('');
                      setStep('login');
                    }}
                    style={({ pressed }) => [styles.footerLinkBtn, pressed && styles.pressed]}
                  >
                    <Text style={[styles.footerLinkText, font('500'), { color: accent }]}>
                      登录其他账号
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      void handleResetPassword();
                    }}
                    style={({ pressed }) => [styles.footerLinkBtn, pressed && styles.pressed]}
                  >
                    <Text style={[styles.footerLinkText, font('500'), { color: accent }]}>
                      找回密码
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setMoreOpen(true);
                    }}
                    style={({ pressed }) => [styles.footerLinkBtn, pressed && styles.pressed]}
                  >
                    <Text style={[styles.footerLinkText, font('500'), { color: accent }]}>
                      更多
                    </Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setErrorMsg('');
                      setPassword('');
                      setStep(isRegister ? 'login' : 'register');
                    }}
                    style={({ pressed }) => [styles.footerLinkBtn, pressed && styles.pressed]}
                  >
                    <Text style={[styles.footerLinkText, font('500'), { color: accent }]}>
                      {isRegister ? '已有账号登录' : '创建新账号'}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      router.push('/settings/privacy-policy');
                    }}
                    style={({ pressed }) => [styles.footerLinkBtn, pressed && styles.pressed]}
                  >
                    <Text style={[styles.footerLinkText, font('500'), { color: accent }]}>
                      隐私政策
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setMoreOpen(true);
                    }}
                    style={({ pressed }) => [styles.footerLinkBtn, pressed && styles.pressed]}
                  >
                    <Text style={[styles.footerLinkText, font('500'), { color: accent }]}>
                      更多
                    </Text>
                  </Pressable>
                </>
              )}
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* 05 · 更多弹层（统一 ActionSheetModal） */}
      <ActionSheetModal
        visible={moreOpen}
        title="更多选项"
        onClose={() => setMoreOpen(false)}
        actions={[
          {
            label: '登录其他账号',
            tone: 'accent',
            onPress: () => {
              setMoreOpen(false);
              setEmail('');
              setPassword('');
              setErrorMsg('');
              setStep('login');
            },
          },
          {
            label: '注册新账号',
            onPress: () => {
              setMoreOpen(false);
              setPassword('');
              setErrorMsg('');
              setStep('register');
            },
          },
          {
            label: '隐私政策与数据使用',
            onPress: () => {
              setMoreOpen(false);
              router.push('/settings/privacy-policy');
            },
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1 },
  welcomeRoot: {
    flex: 1,
    backgroundColor: '#060B16',
    justifyContent: 'space-between',
  },
  sphereStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sphereGlow: {
    position: 'absolute',
    backgroundColor: 'rgba(56, 130, 246, 0.16)',
  },
  sphereCore: {
    shadowColor: '#3B82F6',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.35,
    shadowRadius: 36,
  },
  welcomeFooter: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    paddingHorizontal: 28,
    flexDirection: 'row',
    gap: 14,
  },
  welcomeBtnPrimary: {
    flex: 1,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  welcomeBtnPrimaryText: {
    color: '#FFFFFF',
    fontSize: 16,
  },
  welcomeBtnSecondary: {
    flex: 1,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  welcomeBtnSecondaryText: {
    color: '#FFFFFF',
    fontSize: 16,
  },
  topBar: {
    position: 'absolute',
    left: 20,
    zIndex: 20,
  },
  closeGlass: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
    paddingHorizontal: 28,
    maxWidth: 480,
    width: '100%',
    alignSelf: 'center',
  },
  formColumn: {
    width: '100%',
  },
  pageHeading: {
    fontSize: 26,
    lineHeight: 34,
    textAlign: 'center',
    marginBottom: 36,
  },
  reloginHeader: {
    alignItems: 'center',
    marginBottom: 34,
    gap: 14,
  },
  reloginAvatar: {
    width: 72,
    height: 72,
    borderRadius: 16,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  reloginAvatarText: {
    fontSize: 28,
  },
  reloginTitle: {
    fontSize: 18,
    lineHeight: 24,
  },
  formRows: {
    width: '100%',
  },
  underlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  fieldLabel: {
    width: 68,
    fontSize: 16,
  },
  fieldInput: {
    flex: 1,
    fontSize: 16,
    paddingVertical: 12,
  },
  formSubHint: {
    fontSize: 12,
    marginTop: 12,
    lineHeight: 18,
  },
  otpLinkBtn: {
    alignSelf: 'flex-start',
    marginTop: 10,
    paddingVertical: 4,
  },
  otpLinkText: {
    fontSize: 13,
    lineHeight: 18,
  },
  statusHint: {
    fontSize: 13,
    marginTop: 10,
    lineHeight: 18,
  },
  bottomBlock: {
    width: '100%',
    paddingTop: 40,
    gap: 18,
  },
  agreeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  agreeRadio: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agreeText: {
    fontSize: 13,
  },
  primaryPillBtn: {
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryPillText: {
    color: '#FFFFFF',
    fontSize: 16,
  },
  footerLinks: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 24,
    paddingBottom: 6,
  },
  footerLinkBtn: {
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  footerLinkText: {
    fontSize: 13,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
