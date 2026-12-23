import {browserActionsZh,browserActionsEn} from './browser-actions.js'
import {browserZh,browserEn} from './browser-copy.ts'
import {pagerZh,pagerEn} from './resource-pager.jsx'

export const browserHistoryZh = {
  ...browserZh,...browserActionsZh,...pagerZh,previous:'上一页',next:'下一页',close:'关闭',
  browserHistory:'浏览器管理',bhConnectionDetails:'连接详情',bhExtension:'扩展版本',bhRefresh:'刷新',bhCalls:'调用记录',
  bhRetention:'仅保留最近 72 小时的调用摘要。',bhLoading:'正在读取调用记录…',
  bhEmpty:'最近 72 小时暂无浏览器调用',bhEmptyHint:'可在主会话中操作网页，或在工作流 Agent 节点开启「浏览器操作」。',
  bhNoMatch:'没有匹配的调用记录',bhReset:'重置筛选',bhDetails:'详情',bhDetailTitle:'调用详情',
  bhSelectPage:'全选本页',bhSelectRow:'选择记录',bhSelected:'已选 {n} 条',bhDelete:'删除选中',
  bhDeleteTitle:'删除选中记录',bhClear:'清空记录',bhDeleteConfirm:'确认删除',bhCancel:'取消',
  bhDeletePrompt:'将删除选中的 {n} 条浏览器调用记录。',bhClearPrompt:'将清空所有浏览器调用记录，包括当前筛选范围外的记录。',
  bhDeleteHint:'此操作无法撤销，不会删除原始工作流日志或主会话记录。',bhDeleted:'已删除 {n} 条记录',
  bhSource:'来源',bhWorkflow:'工作流',bhChat:'主会话',bhDomain:'网站域名',bhSearch:'搜索网站域名',
  bhAction:'动作',bhStatus:'状态',bhPage:'页面别名',bhSite:'网站',bhStarted:'时间',bhElapsed:'耗时',
  bhAllSources:'全部来源',bhAllActions:'全部动作',bhAllFlows:'全部工作流',bhAllStatuses:'全部状态',
  bhOK:'成功',bhFailed:'失败',bhParams:'请求参数',bhResult:'返回值',bhError:'错误信息',bhMore:'展开全部',bhLess:'收起',
  bhTrace:'详情来自工作流执行追踪。',bhSummary:'仅显示本地摘要。',bhRunId:'运行 ID',bhChatId:'会话 ID',bhCallId:'调用 ID',
  bhWorkflowId:'工作流 ID',bhNodeId:'节点 ID',bhNode:'节点',bhLoadingDetails:'正在读取详情…',
}

export const browserHistoryEn = {
  ...browserEn,...browserActionsEn,...pagerEn,previous:'Previous',next:'Next',close:'Close',
  browserHistory:'Browser management',bhConnectionDetails:'Connection details',bhExtension:'Extension version',bhRefresh:'Refresh',bhCalls:'Call history',
  bhRetention:'Call summaries are kept for 72 hours.',bhLoading:'Loading call history…',
  bhEmpty:'No browser calls in the last 72 hours',bhEmptyHint:'Use the browser in a chat, or turn on Browser control in a workflow Agent.',
  bhNoMatch:'No matching calls',bhReset:'Reset filters',bhDetails:'Details',bhDetailTitle:'Call details',
  bhSelectPage:'Select this page',bhSelectRow:'Select call',bhSelected:'{n} selected',bhDelete:'Delete selected',
  bhDeleteTitle:'Delete selected calls',bhClear:'Clear history',bhDeleteConfirm:'Confirm deletion',bhCancel:'Cancel',
  bhDeletePrompt:'This will delete the {n} selected browser calls.',bhClearPrompt:'This will clear all browser calls, including records outside the current filters.',
  bhDeleteHint:'This cannot be undone. Original workflow logs and chats will be kept.',bhDeleted:'Deleted {n} calls',
  bhSource:'Source',bhWorkflow:'Workflow',bhChat:'Main chat',bhDomain:'Website domain',bhSearch:'Search domains',
  bhAction:'Action',bhStatus:'Status',bhPage:'Page alias',bhSite:'Website',bhStarted:'Time',bhElapsed:'Duration',
  bhAllSources:'All sources',bhAllActions:'All actions',bhAllFlows:'All workflows',bhAllStatuses:'All statuses',
  bhOK:'Succeeded',bhFailed:'Failed',bhParams:'Request parameters',bhResult:'Return value',bhError:'Error',bhMore:'Show all',bhLess:'Show less',
  bhTrace:'Details from the workflow trace.',bhSummary:'Showing the local summary only.',bhRunId:'Run ID',bhChatId:'Chat ID',bhCallId:'Call ID',
  bhWorkflowId:'Workflow ID',bhNodeId:'Node ID',bhNode:'Node',bhLoadingDetails:'Loading details…',
}
