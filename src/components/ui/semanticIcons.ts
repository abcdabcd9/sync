import type { ComponentProps } from 'react';
import type { Ionicons } from '@expo/vector-icons';
import type { SFSymbol } from 'sf-symbols-typescript';

type NativeSymbol = `sf:${SFSymbol}`;
type IconDefinition = {
  ios: NativeSymbol;
  android: ComponentProps<typeof Ionicons>['name'];
};

export const iconRegistry = {
  home: { ios: 'sf:house', android: 'home-outline' },
  cinema: { ios: 'sf:film', android: 'film-outline' },
  messages: { ios: 'sf:message.fill', android: 'chatbubble' },
  profile: { ios: 'sf:person', android: 'person-outline' },
  history: { ios: 'sf:clock', android: 'time-outline' },
  room: { ios: 'sf:person.2', android: 'people-outline' },
  browser: { ios: 'sf:globe', android: 'globe-outline' },
  chevronRight: { ios: 'sf:chevron.right', android: 'chevron-forward' },
  play: { ios: 'sf:play.fill', android: 'play' },
  // 全屏播放器控制层（设计源 84:418）所需图标
  chevronBack: { ios: 'sf:chevron.left', android: 'chevron-back' },
  pause: { ios: 'sf:pause.fill', android: 'pause' },
  sync: { ios: 'sf:arrow.triangle.2.circlepath', android: 'sync' },
  list: { ios: 'sf:list.bullet', android: 'list' },
  ellipsis: { ios: 'sf:ellipsis', android: 'ellipsis-horizontal' },
  skipForward: { ios: 'sf:forward.end.fill', android: 'play-skip-forward' },
  contract: { ios: 'sf:arrow.down.right.and.arrow.up.left', android: 'contract' },
  // 内置浏览器控制层（设计源 117:402 / 114:405 等）所需图标
  close: { ios: 'sf:xmark', android: 'close' },
  settings: { ios: 'sf:gearshape', android: 'settings-outline' },
  refresh: { ios: 'sf:arrow.clockwise', android: 'refresh' },
  circlePlay: { ios: 'sf:play.circle', android: 'play-circle-outline' },
  chevronLeft: { ios: 'sf:chevron.left', android: 'chevron-back' },
  globe: { ios: 'sf:globe', android: 'globe-outline' },
  search: { ios: 'sf:magnifyingglass', android: 'search' },
  trash: { ios: 'sf:trash', android: 'trash-outline' },
  // 选集抽屉空态（设计源：正在获取选集…）
  hourglass: { ios: 'sf:hourglass', android: 'hourglass-outline' },
  // 更多菜单（设计源：全屏 / 普通播放器更多菜单）
  danmakuOn: { ios: 'sf:captions.bubble.fill', android: 'chatbubbles' },
  danmakuOff: { ios: 'sf:captions.bubble', android: 'chatbubbles-outline' },
  autoNextOn: { ios: 'sf:infinity', android: 'infinite' },
  autoNextOff: { ios: 'sf:minus.circle', android: 'remove-circle-outline' },
  swap: { ios: 'sf:arrow.left.arrow.right', android: 'swap-horizontal' },
  // 跳过片头/片尾设置面板复选框
  checkboxOn: { ios: 'sf:checkmark.square.fill', android: 'checkbox' },
  checkboxOff: { ios: 'sf:square', android: 'square-outline' },
  // 手势 HUD（亮度 / 音量）与全屏锁屏防误触
  brightness: { ios: 'sf:sun.max', android: 'sunny' },
  volume: { ios: 'sf:speaker.wave.3.fill', android: 'volume-high' },
  lock: { ios: 'sf:lock.fill', android: 'lock-closed' },
  lockOpen: { ios: 'sf:lock.open.fill', android: 'lock-open-outline' },
  // 弹幕发送
  send: { ios: 'sf:arrow.up', android: 'arrow-up' },
  // 普通播放器（设计源 37:404 / 58:739 / 58:799）
  chevronDown: { ios: 'sf:chevron.down', android: 'chevron-down' },
  invite: { ios: 'sf:paperplane', android: 'paper-plane-outline' },
  invitePerson: { ios: 'sf:person.badge.plus', android: 'person-add-outline' },
  speed: { ios: 'sf:speedometer', android: 'speedometer-outline' },
  expand: { ios: 'sf:arrow.up.left.and.arrow.down.right', android: 'expand-outline' },
  viewfinder: { ios: 'sf:viewfinder', android: 'scan-outline' },
  ellipsisCircle: { ios: 'sf:ellipsis.circle', android: 'ellipsis-horizontal-circle-outline' },
  // 房间成员空态占位头像
  person: { ios: 'sf:person', android: 'person-outline' },
  bookmark: { ios: 'sf:bookmark', android: 'bookmark-outline' },
  add: { ios: 'sf:plus', android: 'add' },
  fastForward: { ios: 'sf:forward.fill', android: 'play-forward' },
  rewind: { ios: 'sf:backward.fill', android: 'play-back' },
  // 聊天与联系人（Figma Page 07）所需语义图标
  mic: { ios: 'sf:mic.fill', android: 'mic' },
  emoji: { ios: 'sf:face.smiling', android: 'happy-outline' },
  keyboard: { ios: 'sf:keyboard', android: 'keypad-outline' },
  photo: { ios: 'sf:photo.on.rectangle', android: 'images-outline' },
  phone: { ios: 'sf:phone', android: 'call-outline' },
  videocam: { ios: 'sf:video', android: 'videocam-outline' },
  copy: { ios: 'sf:doc.on.doc', android: 'copy-outline' },
  forward: { ios: 'sf:arrowshape.turn.up.right', android: 'arrow-redo-outline' },
  star: { ios: 'sf:star.fill', android: 'star' },
  starOutline: { ios: 'sf:star', android: 'star-outline' },
  revoke: { ios: 'sf:arrow.uturn.backward', android: 'arrow-undo-outline' },
  bellOff: { ios: 'sf:bell.slash', android: 'notifications-off-outline' },
  check: { ios: 'sf:checkmark', android: 'checkmark' },
  warning: { ios: 'sf:exclamationmark.circle.fill', android: 'alert-circle' },
  download: { ios: 'sf:arrow.down.circle', android: 'download-outline' },
  folder: { ios: 'sf:folder', android: 'folder-outline' },
  personCircle: { ios: 'sf:person.circle', android: 'person-circle-outline' },
  chatBubbles: { ios: 'sf:bubble.left.and.bubble.right', android: 'chatbubbles-outline' },
  textCursor: { ios: 'sf:text.cursor', android: 'text-outline' },
} as const satisfies Record<string, IconDefinition>;

export type SemanticIconName = keyof typeof iconRegistry;

export const primaryNavigationIcons = {
  home: 'home', cinema: 'cinema', messages: 'messages', profile: 'profile',
} as const satisfies Record<string, SemanticIconName>;
