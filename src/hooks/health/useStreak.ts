// --- START OF FILE src/hooks/health/useStreak.ts ---
import { useEffect, useMemo, useRef } from 'react';
import { calculateDiffDays } from './dateUtils';
import type { MealsStatus } from '../../types/health';

/**
 * 连续打卡状态机（纯业务规则大脑）。
 *
 * ⚠️ 最高指令：本文件只负责"算"业务规则。
 *    绝对禁止引入网络请求（supabase / fetch）或直接调用 AsyncStorage。
 *    所有状态与 setter 均由编排层 useHealthData 显式传入。
 *
 * 职责：
 *   1. 派生 isDoneToday（三餐全打卡 + 饮水达标）
 *   2. 用 wasGoalCompleteRef 做边沿检测，只在"未完成 → 完成"或"完成 → 未完成"的瞬间触发
 *   3. 完成瞬间：按 lastCheckInDate 与 todayStr 的天数差推进 streak
 *   4. 撤销瞬间：streak 回退 1，lastCheckInDate 回退到"昨天"
 */
export interface UseStreakParams {
  /** 校准后的今日日期 YYYY-MM-DD */
  todayStr: string;
  /** 时间层提供的日期格式化函数 */
  getDateStr: (date?: Date) => string;
  /** 本地磁盘是否加载完成 */
  isLoaded: boolean;
  /** 三餐打卡状态 */
  mealsStatus: MealsStatus | null | undefined;
  /** 当前饮水量 */
  waterAmount: number;
  /** 目标饮水量 */
  maxWater: number;
  /** 当前连续天数 */
  streakDays: number;
  /** 最近一次打卡日期 */
  lastCheckInDate: string | null;
  /** 写入连续天数 */
  setStreak: (value: number) => void;
  /** 写入最近打卡日期 */
  setCheckInDate: (value: string | null) => void;
}

export interface UseStreakResult {
  isDoneToday: boolean;
}

export function useStreak({
  todayStr,
  getDateStr,
  isLoaded,
  mealsStatus,
  waterAmount,
  maxWater,
  streakDays,
  lastCheckInDate,
  setStreak,
  setCheckInDate,
}: UseStreakParams): UseStreakResult {
  // 今日目标是否达成（派生值，不额外占用 state）
  const isDoneToday = useMemo(() => {
    return Boolean(
      mealsStatus?.['早餐'] &&
      mealsStatus?.['午餐'] &&
      mealsStatus?.['晚餐'] &&
      waterAmount >= maxWater
    );
  }, [mealsStatus, waterAmount, maxWater]);

  // 边沿检测器：记录上一次的目标达成状态（null 表示尚未初始化）
  const wasGoalCompleteRef = useRef<boolean | null>(null);

  useEffect(() => {
    // 切换账号 / 未加载完成时重置边沿基线，绝不拿上一账号的达成状态与新账号比对
    if (!isLoaded) {
      wasGoalCompleteRef.current = null;
      return;
    }

    const prev = wasGoalCompleteRef.current;

    if (prev !== null && isDoneToday !== prev) {
      if (isDoneToday && lastCheckInDate !== todayStr) {
        // ✅ 达成目标：推进连续天数
        let newStreak = 1;
        if (lastCheckInDate) {
          const diff = calculateDiffDays(todayStr, lastCheckInDate);
          if (diff === 1) newStreak = streakDays + 1;
          else if (diff > 1) newStreak = 1;
        }
        setStreak(newStreak);
        setCheckInDate(todayStr);
      } else if (!isDoneToday && lastCheckInDate === todayStr) {
        // ↩️ 撤销打卡：基于校准后的 todayStr 计算前一天（不依赖未校准的本地 Date.now）
        const todayAnchor = new Date(`${todayStr}T12:00:00Z`).getTime();
        const yStr = getDateStr(new Date((Number.isFinite(todayAnchor) ? todayAnchor : Date.now()) - 86400000));
        const newStreak = Math.max(0, streakDays - 1);
        setStreak(newStreak);
        // 若回退后为 0，说明已无连续记录，必须清空打卡日期，
        // 否则下次打卡会因"昨天打过卡"被误判为连续而污染 streak
        setCheckInDate(newStreak === 0 ? null : yStr);
      }
    }

    wasGoalCompleteRef.current = isDoneToday;
  }, [
    isLoaded,
    isDoneToday,
    lastCheckInDate,
    streakDays,
    todayStr,
    getDateStr,
    setStreak,
    setCheckInDate,
  ]);

  return { isDoneToday };
}

// --- END OF FILE src/hooks/health/useStreak.ts ---
