// Shared names for the browser history, action filters and workflow timeline.
const actions = {
  open_tab: ['打开标签页', 'Open tab'],
  list_tabs: ['列出标签页', 'List tabs'],
  close_tab: ['关闭标签页', 'Close tab'],
  navigate: ['访问网址', 'Navigate'],
  go_back: ['返回上一页', 'Go back'],
  observe: ['查看页面', 'Observe page'],
  read: ['读取内容', 'Read content'],
  extract_table: ['提取表格', 'Extract table'],
  assert: ['检查页面条件', 'Assert page condition'],
  click: ['点击', 'Click'],
  type: ['输入文本', 'Type text'],
  press: ['按键', 'Press key'],
  select: ['选择选项', 'Select option'],
  set_checked: ['设置勾选状态', 'Set checkbox'],
  wait: ['等待页面变化', 'Wait for change'],
  screenshot: ['截图', 'Take screenshot'],
  get_state: ['获取页面状态', 'Get page state'],
}

export const browserActions = Object.keys(actions)
export const browserActionsZh = Object.fromEntries(browserActions.map(name => ['browserAction_'+name,actions[name][0]]))
export const browserActionsEn = Object.fromEntries(browserActions.map(name => ['browserAction_'+name,actions[name][1]]))

export function browserActionTitle(action,t) {
  return Object.hasOwn(actions,action) ? t('browserAction_'+action) : action
}
