import { CloudUpload } from 'lucide-react'
import { Modal } from './controls.jsx'
import './dependencies.css'

export const dependencyZh = {
  hostable:'支持云端托管',
  dependencyReview:'含人工审核步骤。请登录应用广场或 Chatbot 发起，待审核时由发起人或应用所有者处理。HTTP 节点须确认后发送，不自动重试。不能用应用密钥发起。',
  dependencyBrowser:'此模板依赖本机 Chrome，可在桌面端运行，无法直接托管。',
  dependencyReviewTemplate:'含人工审核步骤，需要用户确认。请使用支持人机协作的新版插件。',
  shareMarket:'分享到市场',shareTemplate:'同时分享到市场',shareWorkflow:'确认分享工作流',shareDescription:'其他用户可以下载模板，查看节点、提示词和参数。托管访问权限单独生效。',marketOnly:'仅分享模板，不更新托管应用。',templatePublished:'模板已分享到市场',templatePending:'模板审核中',templateFailed:'模板分享失败',templateInstall:'安装将同时下载所需的依赖版本。随模板下载的技能仅在工作流内使用。',templateManage:'管理分享',marketVersions:'已保存的市场版本',
  dependencyTitle:'确认上传依赖资源',dependencyHosted:'仅上传到我的云端，其他人不能下载这些依赖。',
  dependencyMarket:'以下内容会公开到市场。其他用户可以下载模板，查看节点、提示词和参数。',
  dependencyNotice:'请核对资源内容和技能包中的文件。若平台要求审核，依赖通过后请再次发布工作流。已发布的依赖会独立保留。',
  dependencySubmit:'提交资源并继续',dependencyCancel:'取消',dependencySubmitting:'正在提交…',
}
export const dependencyEn = {
  hostable:'Supports cloud hosting',
  dependencyReview:'Start from the gallery or Chatbot after signing in. The caller or owner must review pending actions. HTTP requests require confirmation and are not retried automatically. App keys cannot start this workflow.',
  dependencyBrowser:'This template requires local Chrome and runs on the desktop only.',
  dependencyReviewTemplate:'Includes human review steps. Use a plugin version that supports interactive reviews.',
  shareMarket:'Share to market',shareTemplate:'Also share to market',shareWorkflow:'Share workflow template',shareDescription:'Others can download the template and see its nodes, prompts and parameters. Hosted access is separate.',marketOnly:'Share the template without updating the hosted app.',templatePublished:'Template shared',templatePending:'Template pending review',templateFailed:'Template failed',templateInstall:'Installation downloads pinned dependencies. Linked skills stay scoped to workflows.',templateManage:'Manage sharing',marketVersions:'Saved market versions',
  dependencyTitle:'Confirm dependency upload',dependencyHosted:'Dependencies will be private in your cloud library.',
  dependencyMarket:'The workflow snapshot and each dependency below will be submitted as separate public market listings.',
  dependencyNotice:'Check the contents and all skill ZIP files. If review is required, publish the workflow again after approval. Published resources remain available independently.',
  dependencySubmit:'Submit and continue',dependencyCancel:'Cancel',dependencySubmitting:'Submitting…',
}

/** Render exactly the versions covered by the runtime confirmation digest. */
export function PublicationItems({plan,t}) {
  if (!plan || (!plan.template&&!plan.items.length&&!plan.review&&!plan.browser)) return null
  return <div className="zs-upload-set">
    {plan.review&&<p>{t(plan.hosted?'dependencyReview':'dependencyReviewTemplate')}</p>}
    {plan.browser&&<p>{t('dependencyBrowser')}</p>}
    <ul>{(plan.template?[plan.template,...plan.items]:plan.items).map(item=><li key={item.id}>
      <span>{t(item.kind==='prompt'?'promptType':item.kind)}</span>
      <div><strong>{item.name}</strong><small>{item.slug} · v{item.version}</small></div>
    </li>)}</ul>
    {plan.market&&!!plan.items.length&&<p>{t('dependencyNotice')}</p>}
  </div>
}

export function DependencyDialog({ plan, t, busy, close, confirm }) {
  if (!plan) return null
  return <Modal open title={t(plan.cloud?'publishPrivate':plan.template?'shareWorkflow':'dependencyTitle')} closeLabel={t('close')} onClose={()=>{if(!busy)close()}} className="zs-dependency-dialog">
    {!plan.template&&<strong>{plan.name}</strong>}{plan.standalone&&<p>{t('marketOnly')}</p>}
    <p>{t(plan.market?'dependencyMarket':'dependencyHosted')}</p>
    <PublicationItems plan={plan} t={t}/>
    <div className="zs-row"><button disabled={busy} onClick={close}>{t('dependencyCancel')}</button>
      <button className="zs-primary" disabled={busy} onClick={confirm}><CloudUpload size={15}/>{t(busy?'dependencySubmitting':!plan.market?(plan.cloud?'cloudSave':'confirm'):plan.template?'shareMarket':'dependencySubmit')}</button></div>
  </Modal>
}
