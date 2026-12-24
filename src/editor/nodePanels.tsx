/** Settings of each node type, as in Dify's node panels. */
import { useEffect, useId, useState, type ComponentType } from 'react'
const randomUUID = () => crypto.randomUUID()
import css from './Editor.module.css'
import { ConditionList, ModelField, Section, VariableMappings, VariableMenu, VariablePicker, useField, usePanel, pluginDefaults, type Condition, type KnowledgeField } from './fields.tsx'
import { AgentResourcesField, PromptPicker } from './AgentPickers.tsx'
import { BrowserSetup } from '../browser-setup.jsx'
import { BrowserNodePanel } from './BrowserNodePanel.tsx'
import { AgentReviews, ReviewPanel } from './ReviewPanel.tsx'
import { defaultReadBatchSize, maxReadBatchSize } from '../browser-limits.js'
import { CodeField } from './CodeField.tsx'
import { StartPanel } from './StartInputs.tsx'
import { TextWithVariables } from './PromptEditor.tsx'
import type { EditorKey } from './locales.ts'
import type { Json, VarType } from './types.ts'
import { availableVariables, firstVariable, isChat, selectorType } from './variables.ts'
import { text } from './values.ts'
import { historyLimit } from '../chat-defaults.ts'
import { agentToolKeys, agentTools, skillNeedsReader } from './specs.ts'

const record = (value: unknown): Record<string, Json> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, Json> : {}
const list = <T,>(value: unknown): T[] => Array.isArray(value) ? value as T[] : []
const replaceAt = <T,>(items: T[], index: number, item: T | null): T[] =>
  item === null ? items.filter((_value, at) => at !== index) : items.map((value, at) => at === index ? item : value)

const isFile = (type: VarType) => type === 'file' || type === 'array[file]'
const VALUE_TYPES = ['string', 'number', 'boolean', 'object', 'array[string]', 'array[number]', 'array[object]', 'array[boolean]'] as const

interface Mapping { variable: string; value_selector: string[] }
function EndPanel() {
  const { node, readonly, t } = usePanel()
  const set = useField('outputs')
  const outputs = list<Mapping>(node.data.outputs)
  return <Section title={t(node.data.type==='answer'?'pluginReturn':'outputVariable')} field="outputs" actions={!readonly && <button type="button" className={css.link}
    onClick={() => { set([...outputs, { variable: `output${outputs.length + 1}`, value_selector: [] }] as unknown as Json) }}>+ {t('addOutput')}</button>}>
    {outputs.map((item, index) => <div key={index} className={css.row}>
      <input className={css.input} style={{ maxWidth: 120 }} aria-label={t('variableName')} value={item.variable} readOnly={readonly}
        onChange={(event) => { set(replaceAt(outputs, index, { ...item, variable: event.target.value })) }} />
      <div className={css.grow}><VariablePicker value={item.value_selector} label={item.variable}
        change={(selector) => { set(replaceAt(outputs, index, { ...item, value_selector: [...selector] })) }} /></div>
      {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')}
        onClick={() => { set(replaceAt(outputs, index, null) as unknown as Json) }}>×</button>}
    </div>)}
  </Section>
}

interface Message { role: 'system' | 'user' | 'assistant'; text: string; edition_type?: string }
import {modelDefaults} from '../model-defaults.ts'
function ModelSettings() {
  const { node, models, readonly, t, update } = usePanel()
  const model=record(node.data.model)
  const choice=models?.groups.find(g=>g.id===model.provider)?.models.find(m=>m.id===model.name)
  const params = record(model.completion_params)
  const defaults=modelDefaults(choice?.maxTokens)
  const [editing,setEditing]=useState('')
  const levels=choice?.reasoning?.efforts ?? []
  const labels:Record<string,string>={off:t('effortOff'),none:t('effortOff'),minimal:t('effortMinimal'),low:t('effortLow'),
    medium:t('effortMedium'),high:t('effortHigh'),xhigh:t('effortExtra'),max:t('effortMax'),ultra:t('effortUltra')}
  const selected=text(params.reasoning_effort,'')
  const effective=choice?.reasoningAliases?.[selected] ?? selected
  const defaultLevel=choice?.reasoning?.defaultEffort
  const setParam = (key:string,value:number|string) => {
    const next = Object.fromEntries(Object.entries(params).filter(([name]) => name !== key))
    if (value !== '' && !Number.isNaN(value)) next[key] = value
    update(data => ({ ...data, model: { ...record(data.model), completion_params: next } }))
  }
  return <details className={css.modelSettings}>
    <summary>{t('modelSettings')}</summary>
    <label className={css.field}>{t('temperature')}
      <input className={css.input} type="number" step="0.1" min="0" max="2" readOnly={readonly}
        value={typeof params.temperature === 'number' ? params.temperature : editing==='temperature'?'':defaults.temperature}
        onBlur={()=>setEditing('')} onChange={e=>{setEditing('temperature');setParam('temperature',e.target.valueAsNumber)}}/>
    </label>
    <label className={css.field}>{t(node.data.type==='dsh-agent'?'agentMaxTokens':'maxTokens')}
      <input className={css.input} type="number" min="1" max={choice?.maxTokens} readOnly={readonly}
        value={typeof params.max_tokens === 'number' ? params.max_tokens : editing==='max_tokens'?'':defaults.max_tokens}
        onBlur={()=>setEditing('')} onChange={e=>{setEditing('max_tokens');setParam('max_tokens',e.target.valueAsNumber)}}/>
    </label>
    {levels.length>0 && <label className={css.field}>{t('effort')}
      <select className={css.select} aria-label={t('effort')} disabled={readonly} value={effective} onChange={e=>setParam('reasoning_effort',e.target.value)}>
        <option value="">{t('effortAuto')}{defaultLevel?' · '+(labels[defaultLevel]??defaultLevel):''}</option>
        {levels.map(item=><option key={item.id} value={item.id}>{labels[item.id]??item.name}</option>)}
      </select>
    </label>}
  </details>
}

function LlmPanel() {
  const { node, environment, readonly, t, update } = usePanel()
  const messages = Array.isArray(node.data.prompt_template) ? list<Message>(node.data.prompt_template) : null
  const setPrompts = (next: Message[]) => { update(data => ({ ...data, prompt_template: next as unknown as Json })) }
  const context = record(node.data.context)
  const contextSet = context.enabled === true && Array.isArray(context.variable_selector) && context.variable_selector.length >= 2
  const changeContext = (selector: readonly string[]) => {
    const query = '{{#sys.query#}}'
    const placeholder = '{{#context#}}'
    const previousQuery = Array.isArray(context.variable_selector) && context.variable_selector.join('.') === 'sys.query'
    const nextQuery = selector.join('.') === 'sys.query'
    const standalone = messages?.length === 1 && messages[0]?.role === 'user' && messages[0].text
    const paired = messages?.length === 2 && messages[0]?.role === 'system' && messages[0].text === placeholder
      && messages[1]?.role === 'user' && messages[1].text === query
    const automatic = (previousQuery && standalone === placeholder) || (!contextSet && standalone === query) || paired
    update(data => ({
      ...data, context: { enabled: selector.length > 0, variable_selector: [...selector] },
      ...(automatic ? { prompt_template: nextQuery ? [{ role:'user', text:placeholder }]
        : [...(selector.length ? [{role:'system',text:placeholder}] : []), {role:'user',text:query}] } : {}),
    }))
  }
  const usesContext = (messages ?? [{ text: text(record(node.data.prompt_template).text, '') }]).some(message => message.text.includes('{{#context#}}'))
  const structured = node.data.structured_output_enabled === true
  return <>
    <ModelField />
    <ModelSettings />
    <Section title={t('context')} hint={t('contextHint')} actions={!readonly && contextSet && <>
      {!usesContext && <button type="button" className={css.link} onClick={() => {
        // Dify reads the context where the system prompt says {{#context#}}; insert it there.
        const append = (value: string) => `${value}${value ? '\n\n' : ''}{{#context#}}`
        if (messages) setPrompts(messages.map((message, index) => index === 0 ? { ...message, text: append(message.text) } : message))
        else update(data => ({ ...data, prompt_template: { ...record(data.prompt_template), text: append(text(record(data.prompt_template).text, '')) } }))
      }}>+ {t('contextInsert')}</button>}
      <button type="button" className={css.link} onClick={() => changeContext([])}>
        {t('contextClear')}</button>
    </>}>
      <VariablePicker value={Array.isArray(context.variable_selector) ? context.variable_selector as string[] : undefined}
        change={changeContext} />
      {contextSet && !usesContext && <p className={css.hint} role="status">{t('contextUnused')}</p>}
    </Section>
    <Section title={t('prompt')} hint={t('promptHint')} field="prompt" actions={!readonly && messages && <button type="button" className={css.link}
      onClick={() => { setPrompts([...messages, { role: messages.at(-1)?.role === 'user' ? 'assistant' : 'user', text: '' }]) }}>+ {t('addMessage')}</button>}>
      {messages ? messages.map((message, index) => <div key={index} className={css.message}>
        <div className={css.messageRole}>
          <select aria-label={t('prompt')} disabled={readonly || index === 0 && message.role === 'system'} value={message.role}
            onChange={(event) => { setPrompts(replaceAt(messages, index, { ...message, role: event.target.value as Message['role'] })) }}>
            <option value="system">{t('roleSystem')}</option><option value="user">{t('roleUser')}</option>
            <option value="assistant">{t('roleAssistant')}</option>
          </select>
          {!readonly && messages.length > 1 && <button type="button" className={css.iconButton} aria-label={t('removeItem')}
            onClick={() => { setPrompts(replaceAt(messages, index, null)) }}>×</button>}
        </div>
        <TextWithVariables label={`${t('prompt')} ${index + 1}`} value={message.text}
          change={(text) => { setPrompts(replaceAt(messages, index, { ...message, text })) }} />
      </div>) : <TextWithVariables label={t('prompt')} value={text(record(node.data.prompt_template).text, '')}
        change={(text) => { update(data => ({ ...data, prompt_template: { ...record(data.prompt_template), text } })) }} />}
    </Section>
    <Section title={t('structuredOutput')} hint={structured ? t('structuredOutputHint') : undefined}
      actions={<input type="checkbox" aria-label={t('structuredOutput')} disabled={readonly} checked={structured}
        onChange={(event) => {
          const enabled = event.target.checked
          update(data => ({ ...data, structured_output_enabled: enabled,
            structured_output: data.structured_output ?? { schema: { type: 'object', properties: {}, required: [], additionalProperties: false } } }))
        }} />}>
      {structured && <JsonField value={record(node.data.structured_output).schema ?? {}} label={t('structuredOutput')}
        change={(schema) => { update(data => ({ ...data, structured_output: { schema } })) }} />}
    </Section>
    <VisionField />
    {isChat(environment) ? <MemoryField /> : <p className={css.hint}>{t('memoryLater')}</p>}
  </>
}

/** Dify's memory setting of chatflows: earlier turns join the prompt, optionally only the last few, before this turn's user message. */
function MemoryField() {
  const { node, readonly, t, update } = usePanel()
  const memory = node.data.memory ? record(node.data.memory) : null
  const window = record(memory?.window)
  const set = (next: Record<string, Json>) => { update(data => ({ ...data, memory: { ...record(data.memory), ...next } })) }
  return <Section title={t('memory')} hint={t('memoryHint')} field="memory"
    actions={<select className={css.select} aria-label={t('memory')} disabled={readonly} value={memory ? 'own' : 'off'}
      onChange={({ target }) => { update(({ memory: _previous, ...data }) => target.value === 'off' ? data : {
        ...data, memory: { window: { enabled: true, size: 10 }, query_prompt_template: '{{#sys.query#}}' },
      }) }}>
      <option value="off">{t('memoryOff')}</option><option value="own">{t('memoryOwn')}</option>
    </select>}>
    {memory && <>
      <label className={css.field}>{t('memoryWindowSize')}
        <input className={css.input} type="number" min={1} max={historyLimit} readOnly={readonly} value={Number(window.size ?? 10)}
          onChange={({ currentTarget }) => { if (currentTarget.validity.valid && currentTarget.value)
            set({ window: { enabled: true, size: currentTarget.valueAsNumber } }) }} /></label>
      <div className={css.field}><span>{t('memoryQuery')}</span>
        <TextWithVariables label={t('memoryQuery')} value={text(memory.query_prompt_template, '')}
          change={(template) => { set({ query_prompt_template: template }) }} /></div>
    </>}
  </Section>
}

/** Dify's Answer node: the reply text, with variables; referenced model text streams as it is produced. */
function AnswerPanel() {
  const { node, t, update } = usePanel()
  return <><Section title={t('answer')} hint={t('answerHint')} field="answer">
    <TextWithVariables label={t('answer')} value={text(node.data.answer, '')} change={(answer) => { update(data => ({ ...data, answer })) }} />
  </Section><EndPanel/></>
}

/** Dify's vision setting: a file variable whose images join the prompt, with the resolution to send them at. */
function VisionField() {
  const { graph, node, environment, readonly, t, update } = usePanel()
  const vision = record(node.data.vision), configs = record(vision.configs)
  const enabled = vision.enabled === true
  const selector = list<string>(configs.variable_selector)
  const enable = (on: boolean) => {
    // Vision starts on the nearest upstream file variable, as most workflows have one image input.
    const first = firstVariable(availableVariables(graph, node.id, environment), isFile)
    update(data => ({ ...data, vision: on
      ? { enabled: true, configs: { variable_selector: selector.length ? selector : [...first], detail: text(configs.detail, 'high') } }
      : { enabled: false } as Json }))
  }
  const setConfig = (key: string, value: Json) => {
    update(data => ({ ...data, vision: { enabled: true, configs: { ...record(record(data.vision).configs), [key]: value } } }))
  }
  return <Section title={t('vision')} hint={t('visionHint')} field="vision" actions={<input type="checkbox" aria-label={t('vision')} disabled={readonly}
    checked={enabled} onChange={(event) => { enable(event.target.checked) }} />}>
    {enabled && <div className={css.row}>
      <div className={css.grow}><VariablePicker value={selector} accept={isFile} label={t('vision')}
        change={(next) => { setConfig('variable_selector', [...next]) }} /></div>
      <select className={css.select} style={{ maxWidth: 96 }} aria-label={t('visionDetail')} disabled={readonly} value={text(configs.detail, 'high')}
        onChange={(event) => { setConfig('detail', event.target.value) }}>
        <option value="high">{t('detailHigh')}</option><option value="low">{t('detailLow')}</option>
      </select>
    </div>}
  </Section>
}

/** Dify's document extractor: the file variable to read and, for the platform parse, which parser to use. */
function DocumentExtractorPanel() {
  const { graph, node, environment, readonly, t, update } = usePanel()
  return <>
    <Section title={t('fileVariable')} field="file">
      <VariablePicker value={list<string>(node.data.variable_selector)} accept={isFile} label={t('fileVariable')}
        change={(selector) => {
          const type = selectorType(availableVariables(graph, node.id, environment), selector)
          update(data => ({ ...data, variable_selector: [...selector], is_array_file: type === 'array[file]' }))
        }} />
    </Section>
    <Section title={t('parser')} hint={t('parserHint')}>
      <select className={css.select} aria-label={t('parser')} disabled={readonly} value={text(node.data.parser, 'anydoc')}
        onChange={(event) => { const parser = event.target.value; update(data => ({ ...data, parser })) }}>
        <option value="anydoc">{t('parserAnydoc')}</option><option value="mineru">{t('parserMineru')}</option>
      </select>
    </Section>
  </>
}

const METADATA_OPERATORS: Record<KnowledgeField['type'], string[]> = {
  string: ['is', 'is not', 'contains', 'not contains', 'start with', 'end with', 'empty', 'not empty'],
  number: ['=', '≠', '>', '<', '≥', '≤', 'empty', 'not empty'],
  time: ['before', 'after', 'empty', 'not empty'],
}
interface MetadataCondition { name: string; comparison_operator: string; value?: Json }

/** Dify's knowledge retrieval: query, platform knowledge bases, recall settings and metadata filtering. */
function KnowledgeRetrievalPanel() {
  const { node, agent, readonly, t, update } = usePanel()
  const knowledge = agent?.knowledge
  const ids = list<string>(node.data.dataset_ids)
  const config = record(node.data.multiple_retrieval_config)
  const own = Object.keys(config).length === 0
  const filtering = record(node.data.metadata_filtering_conditions)
  const conditions = list<MetadataCondition>(filtering.conditions)
  const mode = text(node.data.metadata_filtering_mode, 'disabled')
  const [fields, setFields] = useState<KnowledgeField[]>([])
  const fieldsKey = ids.join(',')
  useEffect(() => {
    let active = true
    if (!knowledge || mode !== 'manual' || !fieldsKey) { setFields([]); return }
    void knowledge.fields(fieldsKey.split(',')).then((value) => { if (active) setFields(value) }).catch(() => { if (active) setFields([]) })
    return () => { active = false }
  }, [knowledge, mode, fieldsKey])
  const set = (key: string, value: Json) => { update(data => ({ ...data, [key]: value })) }
  const setConfig = (change: Record<string, Json>) => { set('multiple_retrieval_config', { ...config, ...change }) }
  const setConditions = (next: MetadataCondition[], operator = text(filtering.logical_operator, 'and')) => {
    set('metadata_filtering_conditions', { logical_operator: operator, conditions: next as unknown as Json })
  }
  const typeOf = (name: string) => fields.find(field => field.name === name)?.type ?? 'string'
  const rerank = config.reranking_enable === true && config.reranking_mode !== 'weighted_score'
  const weight = typeof record(record(config.weights).vector_setting).vector_weight === 'number'
    ? record(record(config.weights).vector_setting).vector_weight as number : 0.7
  const available = knowledge?.datasets.filter(item => !ids.includes(item.id)) ?? []
  return <>
    <Section title={t('knowledgeQuery')} field="query">
      <VariablePicker value={list<string>(node.data.query_variable_selector)} accept={type => type === 'string'} label={t('knowledgeQuery')}
        change={(selector) => { set('query_variable_selector', [...selector]) }} />
    </Section>
    <Section title={t('knowledgeDatasets')} field="datasets">
      {!knowledge && <p className={css.hint}>{agent?.knowledgeStatus ?? t('knowledgeSignIn')}</p>}
      {knowledge && !ids.length && <p className={css.hint}>{t('knowledgeEmpty')}</p>}
      {ids.map((id) => {
        const item = knowledge?.datasets.find(choice => choice.id === id)
        return <div key={id} className={css.datasetRow} data-missing={knowledge !== undefined && !item}>
          <span>{item ? item.name : `${id} · ${t('knowledgeUnavailable')}`}</span>
          {item && <small className={css.badgeMuted}>{item.documents} {t('knowledgeDocuments')}</small>}
          {item?.economy && <small className={css.badgeMuted}>{t('knowledgeEconomy')}</small>}
          {item?.shared && <small className={css.badgeMuted}>{t('knowledgeShared')}</small>}
          {!readonly && <button type="button" className={css.iconButton} aria-label={`${t('removeItem')} ${item?.name ?? id}`}
            onClick={() => { set('dataset_ids', ids.filter(other => other !== id)) }}>×</button>}
        </div>
      })}
      {knowledge && !readonly && available.length > 0 && ids.length < 50 && <select className={css.select} aria-label={t('knowledgeAdd')} value=""
        onChange={(event) => { if (event.target.value) set('dataset_ids', [...ids, event.target.value]) }}>
        <option value="">+ {t('knowledgeAdd')}</option>
        {available.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}
    </Section>
    <Section title={t('recallSettings')} hint={t('recallHint')}>
      {node.data.retrieval_mode === 'single' && <p className={css.hint}>{t('recallSingle')}</p>}
      <label className={css.check}><input type="checkbox" disabled={readonly} checked={own} onChange={(event) => {
        set('multiple_retrieval_config', event.target.checked ? {} : { top_k: 4, score_threshold: null, reranking_enable: false })
      }} />{t('recallOwn')}</label>
      {!own && <>
        <div className={css.row}>
          <span className={css.grow}>{t('recallTopK')}</span>
          <input className={css.input} style={{ width: 80 }} type="number" min="1" max="20" aria-label={t('recallTopK')} readOnly={readonly}
            value={Number(config.top_k ?? 4)}
            onChange={(event) => { setConfig({ top_k: Math.min(20, Math.max(1, Math.round(event.target.valueAsNumber || 1))) }) }} />
        </div>
        <div className={css.row}>
          <label className={`${css.check} ${css.grow}`}><input type="checkbox" disabled={readonly} checked={typeof config.score_threshold === 'number'}
            onChange={(event) => { setConfig({ score_threshold: event.target.checked ? 0.5 : null }) }} />{t('recallThreshold')}</label>
          {typeof config.score_threshold === 'number' && <input className={css.input} style={{ width: 80 }} type="number" min="0" max="1" step="0.05"
            aria-label={t('recallThreshold')} readOnly={readonly} value={config.score_threshold}
            onChange={(event) => {
              const value = event.target.valueAsNumber
              if (value >= 0 && value <= 1) setConfig({ score_threshold: value })
            }} />}
        </div>
        <label className={css.check}><input type="checkbox" disabled={readonly || !knowledge?.rerankModels.length} checked={rerank}
          onChange={(event) => {
            setConfig(event.target.checked
              ? { reranking_enable: true, reranking_mode: 'reranking_model',
                reranking_model: { provider: 'platform', model: knowledge?.rerankModels[0] ?? '' } }
              : { reranking_enable: false, reranking_mode: 'weighted_score' })
          }} />{t('recallRerank')}</label>
        {rerank && <select className={css.select} aria-label={t('recallRerankModel')} disabled={readonly}
          value={text(record(config.reranking_model).model, '')}
          onChange={(event) => { setConfig({ reranking_model: { provider: 'platform', model: event.target.value } }) }}>
          {[...new Set([text(record(config.reranking_model).model, ''), ...knowledge?.rerankModels ?? []])].filter(Boolean)
            .map(name => <option key={name} value={name}>{name}</option>)}
        </select>}
        {!rerank && config.reranking_mode === 'weighted_score' && <label className={css.check}>
          {t('recallVectorWeight')} {weight.toFixed(1)} / {t('recallKeywordWeight')} {(1 - weight).toFixed(1)}
          <input type="range" min="0" max="1" step="0.1" disabled={readonly} aria-label={t('recallVectorWeight')} value={weight}
            onChange={(event) => {
              const value = Math.round(event.target.valueAsNumber * 10) / 10
              const keyword = Math.round((1 - value) * 10) / 10
              setConfig({ weights: { vector_setting: { vector_weight: value }, keyword_setting: { keyword_weight: keyword } } })
            }} /></label>}
      </>}
    </Section>
    <Section title={t('metadataFilter')}>
      <div className={css.segment}>{(['disabled', 'automatic', 'manual'] as const).map(item => <button key={item} type="button" disabled={readonly}
        aria-pressed={mode === item} onClick={() => { set('metadata_filtering_mode', item) }}>
        {t(item === 'disabled' ? 'metadataDisabled' : item === 'automatic' ? 'metadataAutomatic' : 'metadataManual')}</button>)}</div>
      {mode === 'automatic' && <p className={css.hint}>{t('metadataAutomaticHint')}</p>}
      {mode === 'manual' && <>
        <p className={css.hint}>{fields.length ? t('metadataManualHint') : t('metadataNoFields')}</p>
        {conditions.map((condition, index) => {
          const type = typeOf(condition.name)
          const replace = (item: MetadataCondition | null) => { setConditions(replaceAt(conditions, index, item)) }
          return <div key={index}>
            {index > 0 && <button type="button" className={css.link} disabled={readonly}
              onClick={() => { setConditions(conditions, text(filtering.logical_operator, 'and') === 'and' ? 'or' : 'and') }}>
              {t(text(filtering.logical_operator, 'and') === 'or' ? 'or' : 'and')}</button>}
            <div className={css.row}>
              <select className={`${css.select} ${css.grow}`} aria-label={t('metadataField')} disabled={readonly} value={condition.name}
                onChange={(event) => {
                  replace({ name: event.target.value, comparison_operator: METADATA_OPERATORS[typeOf(event.target.value)][0] as string, value: '' })
                }}>
                {[...new Set([condition.name, ...fields.map(field => field.name)])]
                  .map(name => <option key={name} value={name}>{name}</option>)}
              </select>
              <select className={css.select} style={{ width: 110 }} aria-label={t('operator')} disabled={readonly} value={condition.comparison_operator}
                onChange={(event) => { replace({ ...condition, comparison_operator: event.target.value }) }}>
                {METADATA_OPERATORS[type].map(item => <option key={item} value={item}>{item}</option>)}
              </select>
              {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')} onClick={() => { replace(null) }}>×</button>}
            </div>
            {!condition.comparison_operator.includes('empty') && (type === 'string'
              ? <TextWithVariables label={t('value')} rows={1} value={text(condition.value, '')} change={(value) => { replace({ ...condition, value }) }} />
              : <input className={css.input} aria-label={t('value')} readOnly={readonly} type={type === 'number' ? 'number' : 'date'}
                value={type === 'time' && typeof condition.value === 'number' ? new Date(condition.value * 1000).toISOString().slice(0, 10)
                  : typeof condition.value === 'number' || typeof condition.value === 'string' ? condition.value : ''}
                onChange={(event) => {
                  const raw = event.target.value
                  replace({ ...condition, value: raw === '' ? '' : type === 'number' ? Number(raw) : Math.floor(new Date(raw).getTime() / 1000) })
                }} />)}
          </div>
        })}
        {!readonly && fields.length > 0 && <button type="button" className={css.link} onClick={() => {
          const first = fields[0] as KnowledgeField
          setConditions([...conditions, { name: first.name, comparison_operator: METADATA_OPERATORS[first.type][0] as string, value: '' }])
        }}>+ {t('addCondition')}</button>}
      </>}
    </Section>
  </>
}

/** JSON text edited in place; invalid text stays local until it parses. */
function JsonField({ value, change, label }: { value: Json; change: (value: Json) => void; label: string }) {
  const { readonly } = usePanel()
  const [draft, setDraft] = useState(() => JSON.stringify(value, null, 2))
  return <CodeField label={label} readonly={readonly} language="json" value={draft} change={(next) => {
    setDraft(next)
    try { change(JSON.parse(next) as Json) } catch { /* Keep typing until the JSON is complete. */ }
  }} />
}

interface Case { case_id: string; logical_operator: string; conditions: Condition[] }
function IfElsePanel() {
  const { node, readonly, t } = usePanel()
  const set = useField('cases')
  const cases = list<Case>(node.data.cases)
  return <Section title={t('node.if-else')} field="conditions">
    {cases.map((item, index) => <div key={item.case_id} className={css.caseBox}>
      <div className={css.fieldTitle}><span className={css.caseLabel}>{index === 0 ? t('case') : t('elifCase')}</span>
        {!readonly && index > 0 && <button type="button" className={css.iconButton} aria-label={t('removeItem')}
          onClick={() => { set(replaceAt(cases, index, null) as unknown as Json) }}>×</button>}</div>
      <ConditionList conditions={item.conditions} operator={item.logical_operator}
        change={(conditions) => { set(replaceAt(cases, index, { ...item, conditions }) as unknown as Json) }}
        changeOperator={(operator) => { set(replaceAt(cases, index, { ...item, logical_operator: operator }) as unknown as Json) }} />
    </div>)}
    {!readonly && <button type="button" className={css.link} onClick={() => {
      set([...cases, { case_id: randomUUID(), logical_operator: 'and', conditions: [] }] as unknown as Json)
    }}>+ {t('addCase')}</button>}
    <div className={css.caseBox}><span className={css.caseLabel}>{t('elseCase')}</span></div>
  </Section>
}

function CodePanel() {
  const { node, graph, environment, readonly, t, update } = usePanel()
  const variables = availableVariables(graph, node.id, environment)
  const hasFiles = list<Mapping>(node.data.variables).some(item => isFile(selectorType(variables, item.value_selector ?? []) ?? 'any'))
  const outputs = record(node.data.outputs)
  const setOutputs = (next: Record<string, Json>) => { update(data => ({ ...data, outputs: next })) }
  const entries = Object.entries(outputs)
  return <>
    <VariableMappings />
    {hasFiles && <p className={css.hint}>{t('codeFilesHint')}</p>}
    <Section title={t('code')} field="code" actions={<select className={css.select} style={{ width: 130 }} aria-label={t('codeLanguage')} disabled={readonly}
      value={text(node.data.code_language, 'python3')} onChange={(event) => { const language = event.target.value; update(data => ({ ...data, code_language: language })) }}>
      <option value="python3">Python 3</option><option value="javascript">JavaScript</option></select>}>
      <CodeField label={t('code')} readonly={readonly} minHeight={200} value={text(node.data.code, '')}
        language={text(node.data.code_language, 'python3') === 'javascript' ? 'javascript' : 'python'}
        change={(code) => { update(data => ({ ...data, code })) }} />
    </Section>
    <Section title={t('execution')} field="execution">
      <div className={css.segment}>{(['local', 'sandbox'] as const).map(place => <button key={place} type="button" disabled={readonly}
        aria-pressed={(record(node.data.dsh).execution ?? 'local') === place}
        onClick={() => { update(data => ({ ...data, dsh: { ...record(data.dsh), execution: place } })) }}>
        {t(place === 'local' ? 'executionLocal' : 'executionSandbox')}</button>)}</div>
      <p className={css.hint}>{t(record(node.data.dsh).execution==='sandbox'?'sandboxExecutionHint':'localExecutionHint')}</p>
    </Section>
    <Section title={t('outputVariable')} field="outputs" hint={t('codeDeliverHint')} actions={!readonly && <button type="button" className={css.link}
      onClick={() => { setOutputs({ ...outputs, [`output${entries.length + 1}`]: { type: 'string', children: null } }) }}>+ {t('addOutput')}</button>}>
      {entries.map(([name, output], index) => <div key={index} className={css.row}>
        <input className={`${css.input} ${css.grow}`} aria-label={t('variableName')} value={name} readOnly={readonly}
          onChange={(event) => {
            const renamed = event.target.value
            setOutputs(Object.fromEntries(entries.map(([key, value], at) => [at === index ? renamed : key, value])))
          }} />
        <select className={css.select} style={{ width: 140 }} aria-label={t('outputType')} disabled={readonly} value={text(record(output).type)}
          onChange={(event) => { setOutputs({ ...outputs, [name]: { type: event.target.value, children: null } }) }}>
          {VALUE_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
        </select>
        {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')}
          onClick={() => { setOutputs(Object.fromEntries(entries.filter((_entry, at) => at !== index))) }}>×</button>}
      </div>)}
    </Section>
  </>
}

function TemplatePanel() {
  const { node, readonly, t, update } = usePanel()
  return <>
    <VariableMappings />
    <Section title={t('template')} hint={t('templateHint')} field="template">
      <CodeField label={t('template')} readonly={readonly} minHeight={140} value={text(node.data.template, '')}
        change={(template) => { update(data => ({ ...data, template })) }} />
    </Section>
  </>
}

function HttpPanel() {
  const { node, readonly, t, update } = usePanel()
  const body = record(node.data.body), authorization = record(node.data.authorization), config = record(authorization.config)
  const timeout = record(node.data.timeout)
  const set = (key: string) => (value: Json) => { update(data => ({ ...data, [key]: value })) }
  const bodyText = typeof body.data === 'string' ? body.data : text(record(list(body.data)[0]).value)
  return <>
    <Section title={t('url')} field="url">
      <p className={css.hint}>{t('reviewHttpHint')}</p>
      <div className={css.row}>
        <select className={css.select} style={{ width: 96 }} aria-label={t('method')} disabled={readonly} value={text(node.data.method, 'get')}
          onChange={(event) => { set('method')(event.target.value) }}>
          {['get', 'post', 'put', 'patch', 'delete', 'head'].map(method => <option key={method} value={method}>{method.toUpperCase()}</option>)}
        </select>
        <div className={css.grow}><TextWithVariables label={t('url')} rows={1} value={text(node.data.url, '')} change={set('url')} /></div>
      </div>
    </Section>
    <Section title={t('authorization')} field="authorization">
      <select className={css.select} aria-label={t('authorization')} disabled={readonly}
        value={authorization.type === 'api-key' ? text(config.type, 'bearer') : 'none'} onChange={(event) => {
          const kind = event.target.value
          set('authorization')(kind === 'none' ? { type: 'no-auth', config: null }
            : { type: 'api-key', config: { type: kind, api_key: text(config.api_key, ''), ...kind === 'custom' ? { header: text(config.header, '') } : {} } })
        }}>
        <option value="none">{t('authNone')}</option><option value="bearer">{t('authBearer')}</option>
        <option value="basic">{t('authBasic')}</option><option value="custom">{t('authCustom')}</option>
      </select>
      {authorization.type === 'api-key' && <>
        {config.type === 'custom' && <input className={css.input} aria-label={t('headerName')} placeholder={t('headerName')} readOnly={readonly}
          value={text(config.header, '')} onChange={(event) => { set('authorization')({ ...authorization, config: { ...config, header: event.target.value } }) }} />}
        <p className={css.hint}>{t('apiKeyHint')}</p>
        <TextWithVariables label={t('apiKey')} rows={1} value={text(config.api_key, '')}
          change={(text) => { set('authorization')({ ...authorization, config: { ...config, api_key: text } }) }} />
      </>}
    </Section>
    <Section title={t('headers')} hint={t('keyValueHint')}>
      <TextWithVariables label={t('headers')} rows={3} value={text(node.data.headers, '')} change={set('headers')} />
    </Section>
    <Section title={t('params')} hint={t('keyValueHint')}>
      <TextWithVariables label={t('params')} rows={3} value={text(node.data.params, '')} change={set('params')} />
    </Section>
    <Section title={t('body')}>
      <div className={css.segment}>{['none', 'json', 'raw-text', 'x-www-form-urlencoded'].map(kind => <button key={kind} type="button" disabled={readonly}
        aria-pressed={(body.type ?? 'none') === kind} onClick={() => {
          set('body')({ type: kind, data: kind === 'none' ? [] : kind === 'x-www-form-urlencoded' ? [] : [{ type: 'text', value: bodyText }] })
        }}>{kind === 'none' ? t('bodyNone') : kind}</button>)}</div>
      {(body.type === 'json' || body.type === 'raw-text') && <TextWithVariables label={t('body')} rows={6} value={bodyText}
        change={(value) => { set('body')({ type: text(body.type), data: [{ type: 'text', value }] }) }} />}
      {body.type === 'x-www-form-urlencoded' && <FormFields />}
    </Section>
    <Section title={t('timeout')}>
      <div className={css.row}>{(['max_connect_timeout', 'max_read_timeout', 'max_write_timeout'] as const).map((key, index) =>
        <input key={key} className={css.input} type="number" min="0" readOnly={readonly}
          aria-label={t((['connectTimeout', 'readTimeout', 'writeTimeout'] as const)[index] as EditorKey)}
          placeholder={t((['connectTimeout', 'readTimeout', 'writeTimeout'] as const)[index] as EditorKey)}
          value={typeof timeout[key] === 'number' ? timeout[key] : 0}
          onChange={(event) => { set('timeout')({ ...timeout, [key]: event.target.valueAsNumber || 0 }) }} />)}</div>
    </Section>
  </>
}

/** Form-encoded body fields: key and text value. */
function FormFields() {
  const { node, readonly, t, update } = usePanel()
  const body = record(node.data.body)
  const items = list<{ key: string; type: string; value: string }>(body.data)
  const set = (next: { key: string; type: string; value: string }[]) => {
    update(data => ({ ...data, body: { ...record(data.body), data: next as unknown as Json } }))
  }
  return <>
    {items.map((item, index) => <div key={index} className={css.row}>
      <input className={css.input} style={{ maxWidth: 120 }} aria-label={t('variableName')} value={item.key} readOnly={readonly}
        onChange={(event) => { set(replaceAt(items, index, { ...item, key: event.target.value })) }} />
      <input className={`${css.input} ${css.grow}`} aria-label={t('value')} value={item.value} readOnly={readonly}
        onChange={(event) => { set(replaceAt(items, index, { ...item, value: event.target.value })) }} />
      {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')} onClick={() => { set(replaceAt(items, index, null)) }}>×</button>}
    </div>)}
    {!readonly && <button type="button" className={css.link} onClick={() => { set([...items, { key: '', type: 'text', value: '' }]) }}>+ {t('addVariable')}</button>}
  </>
}

function IterationPanel() {
  const { node, readonly, t, update } = usePanel()
  const set = (key: string) => (value: Json) => { update(data => ({ ...data, [key]: value })) }
  return <>
    <Section title={t('iterator')} field="iterator">
      <VariablePicker value={list<string>(node.data.iterator_selector)} accept={type => type.startsWith('array') || type === 'any'}
        change={(selector) => { set('iterator_selector')([...selector]) }} />
    </Section>
    <Section title={t('iterationOutput')} field="iteration-output">
      <VariablePicker value={list<string>(node.data.output_selector)}
        change={(selector) => { set('output_selector')([...selector]) }} />
    </Section>
    <Section title={t('parallel')} actions={<input type="checkbox" aria-label={t('parallel')} disabled={readonly} checked={node.data.is_parallel === true}
      onChange={(event) => { set('is_parallel')(event.target.checked) }} />}>
      {node.data.is_parallel === true && <input className={css.input} type="number" min="1" max="10" aria-label={t('parallelCount')} readOnly={readonly}
        value={Number(node.data.parallel_nums ?? 10)} onChange={(event) => { set('parallel_nums')(event.target.valueAsNumber || 1) }} />}
    </Section>
    <Section title={t('onItemError')}>
      <select className={css.select} aria-label={t('onItemError')} disabled={readonly} value={text(node.data.error_handle_mode, 'terminated')}
        onChange={(event) => { set('error_handle_mode')(event.target.value) }}>
        <option value="terminated">{t('errorTerminate')}</option><option value="remove-abnormal-output">{t('errorRemove')}</option>
      </select>
    </Section>
    <Section title={t('flatten')} actions={<input type="checkbox" aria-label={t('flatten')} disabled={readonly} checked={node.data.flatten_output !== false}
      onChange={(event) => { set('flatten_output')(event.target.checked) }} />} />
  </>
}

interface LoopVariable { id: string; label: string; var_type: string; value_type: 'constant' | 'variable'; value: Json }
function LoopPanel() {
  const { node, readonly, t, update } = usePanel()
  const variables = list<LoopVariable>(node.data.loop_variables)
  const setVariables = (next: LoopVariable[]) => { update(data => ({ ...data, loop_variables: next as unknown as Json })) }
  return <>
    <Section title={t('loopVariables')} field="loop-variables" actions={!readonly && <button type="button" className={css.link} onClick={() => {
      const label = `var${variables.length + 1}`
      setVariables([...variables, { id: randomUUID(), label, var_type: 'string', value_type: 'constant', value: '' }])
    }}>+ {t('addLoopVariable')}</button>}>
      {variables.map((variable, index) => <div key={variable.id} className={css.caseBox}>
        <div className={css.row}>
          <input className={`${css.input} ${css.grow}`} aria-label={t('variableName')} value={variable.label} readOnly={readonly}
            onChange={(event) => { setVariables(replaceAt(variables, index, { ...variable, label: event.target.value })) }} />
          <select className={css.select} style={{ width: 120 }} aria-label={t('outputType')} disabled={readonly} value={variable.var_type}
            onChange={(event) => { setVariables(replaceAt(variables, index, { ...variable, var_type: event.target.value })) }}>
            {VALUE_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
          {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')}
            onClick={() => { setVariables(replaceAt(variables, index, null)) }}>×</button>}
        </div>
        <div className={css.segment}>{(['constant', 'variable'] as const).map(kind => <button key={kind} type="button" disabled={readonly}
          aria-pressed={variable.value_type === kind} onClick={() => {
            setVariables(replaceAt(variables, index, { ...variable, value_type: kind, value: kind === 'variable' ? [] : '' }))
          }}>{t(kind === 'constant' ? 'constant' : 'fromVariable')}</button>)}</div>
        {variable.value_type === 'variable'
          ? <VariablePicker value={list<string>(variable.value)}
            change={(selector) => { setVariables(replaceAt(variables, index, { ...variable, value: [...selector] })) }} />
          : <input className={css.input} aria-label={t('value')} readOnly={readonly} value={text(variable.value, '')} onChange={(event) => {
            const text = event.target.value
            const value = variable.var_type === 'number' && text !== '' && !Number.isNaN(Number(text)) ? Number(text) : text
            setVariables(replaceAt(variables, index, { ...variable, value }))
          }} />}
      </div>)}
    </Section>
    <Section title={t('breakConditions')}>
      <ConditionList conditions={list<Condition>(node.data.break_conditions)} operator={text(node.data.logical_operator, 'and')}
        change={(conditions) => { update(data => ({ ...data, break_conditions: conditions as unknown as Json })) }}
        changeOperator={(operator) => { update(data => ({ ...data, logical_operator: operator })) }} />
    </Section>
    <Section title={t('loopCount')} field="loop-count">
      <input className={css.input} type="number" min="1" max="100" aria-label={t('loopCount')} readOnly={readonly} value={Number(node.data.loop_count ?? 10)}
        onChange={(event) => {
          const count = event.target.valueAsNumber
          update(data => ({ ...data, loop_count: Number.isNaN(count) ? 1 : count }))
        }} />
    </Section>
  </>
}

function LoopEndPanel() {
  const { t } = usePanel()
  return <p className={css.hint}>{t('loopEndHint')}</p>
}

function AggregatorPanel() {
  const { node, readonly, t, update } = usePanel()
  const variables = list<string[]>(node.data.variables)
  const set = (next: string[][]) => { update(data => ({ ...data, variables: next })) }
  return <>
    <Section title={t('aggregateVariables')} hint={t('aggregateHint')} field="variables" actions={!readonly && <button type="button" className={css.link}
      onClick={() => { set([...variables, []]) }}>+ {t('addVariable')}</button>}>
      {variables.map((selector, index) => <div key={index} className={css.row}>
        <div className={css.grow}>
          <VariablePicker value={selector} change={(next) => { set(replaceAt(variables, index, [...next])) }} />
        </div>
        {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')} onClick={() => { set(replaceAt(variables, index, null)) }}>×</button>}
      </div>)}
    </Section>
    <Section title={t('aggregateType')}>
      <select className={css.select} aria-label={t('aggregateType')} disabled={readonly} value={text(node.data.output_type, 'any')}
        onChange={(event) => { const type = event.target.value; update(data => ({ ...data, output_type: type })) }}>
        {['any', ...VALUE_TYPES].map(type => <option key={type} value={type}>{type}</option>)}
      </select>
    </Section>
  </>
}

const OPERATIONS = ['over-write', 'clear', 'set', 'append', 'extend', '+=', '-=', '*=', '/=', 'remove-first', 'remove-last']
interface Assignment { variable_selector: string[]; input_type: 'variable' | 'constant'; operation: string; value: Json }
function AssignerPanel() {
  const { node, environment, readonly, t, update } = usePanel()
  const items = list<Assignment>(node.data.items)
  const set = (next: Assignment[]) => { update(data => ({ ...data, items: next as unknown as Json })) }
  return <Section title={t('assignments')} field="assignments" actions={!readonly && <button type="button" className={css.link} onClick={() => {
    set([...items, { variable_selector: [], input_type: 'constant', operation: 'over-write', value: '' }])
  }}>+ {t('addAssignment')}</button>}>
    {items.map((item, index) => <div key={index} className={css.caseBox}>
      <div className={css.row}>
        <div className={css.grow}><VariablePicker value={item.variable_selector} label={t(isChat(environment) ? 'assignTargetChat' : 'assignTarget')}
          change={(selector) => { set(replaceAt(items, index, { ...item, variable_selector: [...selector] })) }} /></div>
        {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')} onClick={() => { set(replaceAt(items, index, null)) }}>×</button>}
      </div>
      <div className={css.row}>
        <select className={css.select} aria-label={t('operation')} disabled={readonly} value={item.operation}
          onChange={(event) => { set(replaceAt(items, index, { ...item, operation: event.target.value })) }}>
          {OPERATIONS.map(operation => <option key={operation} value={operation}>{operation}</option>)}
        </select>
        <select className={css.select} aria-label={t('value')} disabled={readonly} value={item.input_type}
          onChange={(event) => { const kind = event.target.value as Assignment['input_type']; set(replaceAt(items, index, { ...item, input_type: kind, value: kind === 'variable' ? [] : '' })) }}>
          <option value="constant">{t('constant')}</option><option value="variable">{t('fromVariable')}</option>
        </select>
      </div>
      {!['clear', 'remove-first', 'remove-last'].includes(item.operation) && (item.input_type === 'variable'
        ? <VariablePicker value={list<string>(item.value)}
          change={(selector) => { set(replaceAt(items, index, { ...item, value: [...selector] })) }} />
        : <input className={css.input} aria-label={t('value')} readOnly={readonly} value={text(item.value, '')} onChange={(event) => {
          const text = event.target.value
          set(replaceAt(items, index, { ...item, value: text !== '' && !Number.isNaN(Number(text)) && /[-+*/]=/.test(item.operation) ? Number(text) : text }))
        }} />)}
    </div>)}
  </Section>
}

function WorkflowCallPanel() {
  const {node,agent,t,readonly,update}=usePanel()
  const plugins=agent?.plugins??[]
  const selected=plugins.find(p=>p.id===node.data.workflow_id)
  const inputs=list<{name:string;label:string;type:string;required:boolean;value_selector:string[]}>(node.data.inputs)
  const set=useField('inputs')
  function choose(id:string){
    const plugin=plugins.find(p=>p.id===id&&!p.issue)
    if(!plugin)return
    const defaults=pluginDefaults(plugin)
    if(node.data.workflow_id===id)for(const field of defaults.inputs){
      const old=inputs.find(f=>f.name===field.name&&f.type===field.type)
      if(old)field.value_selector=old.value_selector
    }
    update(data=>({...data,...defaults}))
  }
  return <>
    <Section title={t('node.workflow-call')} actions={selected&&!selected.issue&&!readonly&&<button type="button" className={css.link} onClick={()=>choose(selected.id)}>{t('pluginRefresh')}</button>}>
      <select aria-label={t('chooseChild')} className={css.select} disabled={readonly} value={selected?.id??''} onChange={e=>choose(e.target.value)}>
        <option disabled value="">{t('chooseChild')}</option>
        {plugins.map(row=><option disabled={!!row.issue} key={row.id} value={row.id}>{row.name}</option>)}
      </select>
      {(!selected||selected.issue)&&<p role="alert">{selected?.issue||t('pluginMissing')}</p>}
    </Section>
    {!!inputs.length&&<Section title={t('pluginIn')}>{inputs.map((field,i)=><div key={field.name} style={{marginBottom:10}}>
      <div style={{marginBottom:5,overflowWrap:'anywhere'}}>{field.label}{field.required?' *':''} <small>{field.type}</small></div>
      <VariablePicker value={field.value_selector} label={field.label}
        accept={type=>type===field.type||type==='any'||field.type==='any'||field.type==='array[any]'&&type.startsWith('array[')}
        change={value=>set(replaceAt(inputs,i,{...field,value_selector:[...value]}))}/>
    </div>)}</Section>}
  </>
}

function AgentTools() {
  const { node, readonly, t, update } = usePanel()
  const { local, field, configured, enabled } = agentTools(node.data)
  const id = useId()
  const setTool = (key: typeof agentToolKeys[number], value?: boolean) => update(data => {
    if (!local) return { ...data, sandbox_tools:{ ...enabled, [key]:value ?? enabled[key] } }
    const next = { ...data }
    const tools = { ...record(data.local_tools) }
    if (value === undefined) delete tools[key]
    else tools[key] = value
    if (Object.keys(tools).length) next.local_tools = tools
    else delete next.local_tools
    return next
  })
  return <details className={css.sandboxTools} key={node.id + field}>
    <summary>{t(local ? 'localTools' : 'sandboxTools')}<span>{agentToolKeys.filter(key => enabled[key]).length} / {agentToolKeys.length}</span></summary>
    <p className={css.hint}>{t(local ? 'localToolsHint' : 'sandboxToolsHint')}</p>
    {agentToolKeys.map(key => {
      const name = t(`sandboxTool.${key}`)
      const follows = local && (key === 'terminal' || key === 'read_file')
      const hint = local && key !== 'team' ? t(`localHint.${key}`) : t(`sandboxHint.${key}`)
      return <div className={css.agentToolRow} key={key}>
        <div>
          <label htmlFor={id + key}>{name}</label>
          {follows && (typeof configured[key] !== 'boolean'
            ? <span className={css.following}>{t('followSkills')}</span>
            : !readonly && <button type="button" className={css.link} aria-label={name + ' · ' + t('restoreFollow')}
              onClick={() => setTool(key)}>{t('restoreFollow')}</button>)}
          <small id={id + key + '-hint'}>{hint}</small>
        </div>
        <input type="checkbox" role="switch" className={css.agentSwitch} id={id + key} aria-describedby={id + key + '-hint'}
          disabled={readonly} checked={enabled[key]} onChange={event => setTool(key, event.target.checked)}/>
      </div>
    })}
  </details>
}

function BrowserSettings() {
  const { node, readonly, t, update } = usePanel()
  const id = useId()
  const enabled = node.data.browser === true
  const settings = record(node.data.browser_settings)
  const batchSize = enabled && typeof settings.read_batch_size === 'number' ? settings.read_batch_size : defaultReadBatchSize
  const setEnabled = (on: boolean) => update(data => {
    const next = { ...data }
    if (on) next.browser = true
    else {
      delete next.browser
      delete next.browser_settings
    }
    return next
  })
  const setSetting = (key: string, value?: number | boolean) => update(data => {
    const next = { ...data }
    const values = { ...record(data.browser_settings) }
    if (value === undefined) delete values[key]
    else values[key] = value
    if (Object.keys(values).length) next.browser_settings = values
    else delete next.browser_settings
    return next
  })
  return <section className={`${css.section} ${css.browserSettings}`} data-field="browser" aria-label={t('browserTool')}>
    <input type="checkbox" role="switch" className={css.agentSwitch} aria-label={t('browserTool')}
      disabled={readonly} checked={enabled} onChange={event => setEnabled(event.currentTarget.checked)}/>
    <details key={node.id} className={css.sandboxTools}>
      <summary>{t('browserTool')}</summary>
      <p className={css.hint}>{t('browserHint')}</p>
      {!readonly && <BrowserSetup t={t} className={css.link}/>}
      <div className={css.agentToolRow}>
        <div>
          <label htmlFor={id}>{t('keepBrowserTabs')}</label>
          <small id={id + '-hint'}>{t('keepBrowserTabsHint')}</small>
        </div>
        <input type="checkbox" role="switch" className={css.agentSwitch} id={id} aria-describedby={id + '-hint'}
          disabled={readonly || !enabled} checked={enabled && settings.keep_tabs_open === true}
          onChange={event => setSetting('keep_tabs_open',event.currentTarget.checked || undefined)}/>
      </div>
      <div className={css.agentToolRow}>
        <div>
          <label htmlFor={id + '-batch'}>{t('browserReadBatch')}</label>
          <small id={id + '-batch-hint'}>{t('browserReadBatchHint').replace('{max}',String(maxReadBatchSize))}</small>
        </div>
        <input type="number" className={css.input} id={id + '-batch'} aria-describedby={id + '-batch-hint'}
          min={1} max={maxReadBatchSize} step={1} disabled={readonly || !enabled} key={batchSize} defaultValue={batchSize}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
          onBlur={({currentTarget: input}) => {
            if (readonly || !enabled) return
            const value = input.value === '' ? defaultReadBatchSize : input.valueAsNumber
            if (!input.validity.valid || value === batchSize) { input.value = String(batchSize); return }
            setSetting('read_batch_size',value === defaultReadBatchSize ? undefined : value)
          }}/>
      </div>
    </details>
  </section>
}

function AgentPanel() {
  const { node, graph, environment, readonly, t, update } = usePanel()
  const [filesAnchor, openFiles] = useState<DOMRect | null>(null)
  const set = (key: string) => (value: Json) => { update(data => ({ ...data, [key]: value })) }
  return <>
    <ModelField />
    <ModelSettings />
    <Section title={t('agentInstructions')} actions={!readonly && <PromptPicker insert={(content, replace, id) => {
      update(data => ({ ...data,
        instructions: replace ? content : [text(data.instructions, ''), content].filter(Boolean).join('\n\n'),
        prompt_sources: [...new Set([...replace ? [] : list<string>(data.prompt_sources), id])] }))
    }} />}>
      <TextWithVariables label={t('agentInstructions')} value={text(node.data.instructions, '')} change={set('instructions')} />
    </Section>
    <Section title={t('agentTask')} field="task" hint={t('agentFilesHint')}
      actions={!readonly && <button type="button" className={css.link} onClick={event=>openFiles(event.currentTarget.getBoundingClientRect())}>
        + {t('insertFile')}</button>}>
      {filesAnchor && <VariableMenu groups={availableVariables(graph, node.id, environment)} accept={isFile}
        anchor={filesAnchor} close={()=>openFiles(null)} pick={selector=>{
          const task = text(node.data.task), ref = '{{#' + selector.join('.') + '#}}'
          if (!task.includes(ref)) set('task')([task,ref].filter(Boolean).join('\n'))
          openFiles(null)
        }}/>}
      <TextWithVariables label={t('agentTask')} value={text(node.data.task, '')} change={set('task')} />
    </Section>
    <AgentResourcesField />
    <AgentReviews />
    <BrowserSettings />
    <Section title={t('agentMaxSteps')}>
        <input className={css.input} type="number" min="1" aria-label={t('agentMaxSteps')} readOnly={readonly} value={Number(node.data.max_steps ?? 20)}
          onChange={(event) => { set('max_steps')(event.target.valueAsNumber || 1) }} />
    </Section>
    <Section title={t('agentTimeout')}>
        <input className={css.input} type="number" min="1" max="3600" aria-label={t('agentTimeout')} readOnly={readonly} value={Number(node.data.timeout_seconds ?? 3600)}
          onChange={(event) => { set('timeout_seconds')(event.target.valueAsNumber || 1) }} />
    </Section>
    <Section title={t('contextManagement')}>
      <select className={css.select} aria-label={t('memory')} disabled={readonly}
        value={record(node.data.context).enabled === true ? 'compact' : record(node.data.context).turns ? 'window' : 'off'}
        onChange={({ target }) => { set('context')(target.value === 'off' ? {} : {
          ...record(node.data.context), enabled: target.value === 'compact', turns: Number(record(node.data.context).turns ?? 10),
        }) }}>
        <option value="off">{t('memoryOff')}</option><option value="window">{t('memoryOwn')}</option>
        <option value="compact">{t('agentCompact')}</option>
      </select>
      {(record(node.data.context).enabled === true || !!record(node.data.context).turns) && <label className={css.field}>{t('memoryWindowSize')}
        <input className={css.input} type="number" min={1} max={historyLimit} readOnly={readonly} value={Number(record(node.data.context).turns ?? 10)}
          onChange={({ currentTarget }) => { if (currentTarget.validity.valid && currentTarget.value)
            set('context')({ ...record(node.data.context), turns: currentTarget.valueAsNumber }) }} /></label>}
      {record(node.data.context).enabled === true && <details><summary>{t('agentBudget')}</summary>
        {([
          ['thresholdRatio', 'agentThreshold', 80, 10, 95, 100],
          ['retainRatio', 'agentRetain', 16, 1, 50, 100],
          ['maxSummaryTokens', 'agentSummary', 4096, 128, 32768, 1],
          ['thresholdTokens', 'agentAbsolute', undefined, 1, undefined, 1],
          ['outputReserveTokens', 'agentReserve', undefined, 1, undefined, 1],
        ] as const).map(([key, label, fallback, min, max, scale]) => {
          const policy = record(node.data.context)
          const value = typeof policy[key] === 'number' ? Math.round(Number(policy[key]) * scale) : fallback
          return <label className={css.field} key={key}>{t(label)}
            <input className={css.input} type="number" min={min} max={max} step={1} readOnly={readonly}
              key={JSON.stringify([node.id, value])} defaultValue={value ?? ''} onBlur={({ currentTarget: input }) => {
                if (readonly) return
                const next = { ...policy }
                if (!input.value && fallback === undefined) delete next[key]
                else if (input.value && input.validity.valid) next[key] = input.valueAsNumber / scale
                else { input.value = String(value ?? ''); return }
                set('context')(next)
              }} />
          </label>
        })}
      </details>}
    </Section>
    <Section title={t('execution')} field="execution">
      <div className={css.segment}>{(['local', 'sandbox'] as const).map(place => <button key={place} type="button" disabled={readonly}
        aria-pressed={record(node.data.execution).environment === place}
        onClick={() => { set('execution')(place === 'sandbox' ? { environment: 'sandbox', sandbox: 'platform' } : { environment: 'local' }) }}>
        {t(place === 'local' ? 'executionLocal' : 'executionSandbox')}</button>)}</div>
      <AgentTools/>
      {skillNeedsReader(node.data) && <p role="alert" className={css.issue}>{t('issue.skill-reader-required')}</p>}
    </Section>
  </>
}

/** Settings component per node type. */
export const nodePanels: Readonly<Record<string, ComponentType>> = {
  'workflow-call': WorkflowCallPanel,
  'start': StartPanel, 'end': EndPanel, 'llm': LlmPanel, 'if-else': IfElsePanel, 'code': CodePanel, 'template-transform': TemplatePanel,
  'http-request': HttpPanel, 'dsh-browser': BrowserNodePanel, 'iteration': IterationPanel, 'loop': LoopPanel, 'loop-end': LoopEndPanel, 'variable-aggregator': AggregatorPanel,
  'assigner': AssignerPanel, 'dsh-agent': AgentPanel, 'dsh-human-review': ReviewPanel, 'document-extractor': DocumentExtractorPanel, 'knowledge-retrieval': KnowledgeRetrievalPanel, 'answer': AnswerPanel,
}
