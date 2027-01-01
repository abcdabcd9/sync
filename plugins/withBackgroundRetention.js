const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Android 系统级后台留存增强插件：
 * - android:largeHeap="true"：允许高内存手机保留更大应用堆，显著降低长后台内存回收与 GC 卡顿；
 * - android:alwaysRetainTaskState="true"：阻止 Android 默认 30 分钟后自动清空任务栈把用户踢回首页；
 * - android:launchMode="singleTask"：桌面图标二次点开始终复原原任务栈与当前页面，绝不重建新实例。
 */
function withBackgroundRetention(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults?.manifest;
    const app = manifest?.application?.[0];
    if (!app) return cfg;

    app.$ = app.$ || {};
    app.$['android:largeHeap'] = 'true';

    const activities = Array.isArray(app.activity) ? app.activity : [];
    const mainActivity =
      activities.find((a) => a?.$?.['android:name'] === '.MainActivity') || activities[0];
    if (mainActivity) {
      mainActivity.$ = mainActivity.$ || {};
      mainActivity.$['android:alwaysRetainTaskState'] = 'true';
      mainActivity.$['android:launchMode'] = 'singleTask';
    }
    return cfg;
  });
}

module.exports = withBackgroundRetention;
