/** SQLite storage scoped to one platform/account. Keep large payloads out of list reads. */
import {DatabaseSync} from 'node:sqlite'
import {z} from 'zod'
import {conversationHistory,interruptedSummary} from './turn-memory.js'
import {historyLimit} from '../chat-defaults.ts'
import {chatRounds} from './agent-rounds.js'
import {readLive} from './live-log.js'
import {redactTrace} from '../tool-display.js'

const schemaVersion=4
const progressTables=`
  CREATE TABLE preview_chat(run TEXT PRIMARY KEY REFERENCES previews(id) ON DELETE CASCADE, summary TEXT NOT NULL);
  CREATE TABLE preview_progress(run TEXT NOT NULL REFERENCES previews(id) ON DELETE CASCADE,
    node TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(run,node));`
const pageLimit=z.number().int().min(1).max(100)

export function openStudioDatabase(path){
  const db=new DatabaseSync(path)
  try{
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON')
    const readVersion=db.prepare('PRAGMA user_version')
    const hasPublicationTable=()=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='local_publications'").get()
    if(readVersion.get().user_version===schemaVersion)return db
    // Another window may create this account's database before the writer lock is acquired.
    db.exec('BEGIN IMMEDIATE')
    const version=readVersion.get().user_version
    if(version===schemaVersion){
      db.exec('COMMIT')
      return db
    }
    if(version===3){
      // Older v3 installations kept unlabelled snapshots. Seed once, never resurrect an
      // older snapshot after the current publication is removed.
      if(!hasPublicationTable()){
        db.exec(publications)
        db.exec(`INSERT INTO local_publications(draft,version)
          SELECT d.id,v.id FROM drafts d JOIN versions v ON v.id=(
            SELECT id FROM versions WHERE draft=d.id AND url IS NULL ORDER BY created DESC,rowid DESC LIMIT 1
          )`)
      }
      db.exec(progressTables)
      // Before the publication pointer, chat runs stored version UUIDs and previews stored draft hashes.
      db.exec(`UPDATE previews SET body=json_set(body,'$.local',json('true'))
        WHERE json_type(body,'$.local') IS NULL AND json_extract(body,'$.node') IS NULL
          AND json_extract(body,'$.version_id') GLOB '????????-????-????-????-????????????'`)
      db.exec(`PRAGMA user_version=${schemaVersion}; COMMIT`)
      return db
    }
    if(version>schemaVersion)throw Error('请更新智枢插件后打开此工作室')
    if(version!==0 || db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get())
      throw Error('工作室数据库版本过旧，请备份后移走 '+path+' 再重新打开智枢')
    db.exec(`
      CREATE TABLE drafts(id TEXT PRIMARY KEY, name TEXT, hash TEXT, doc TEXT, updated INTEGER);
      CREATE INDEX draft_order ON drafts(updated DESC);
      CREATE TABLE versions(id TEXT PRIMARY KEY, draft TEXT, hash TEXT, doc TEXT, created INTEGER, url TEXT);
      CREATE INDEX draft_versions ON versions(draft,created DESC);
      ${publications}
      CREATE TABLE hosted_links(draft TEXT PRIMARY KEY,app TEXT,version TEXT,hash TEXT,content_hash TEXT);
      CREATE TABLE template_numbers(draft TEXT PRIMARY KEY,next_patch INTEGER);
      CREATE TABLE restored_children(parent TEXT,original TEXT,local TEXT,PRIMARY KEY(parent,original));
      CREATE TABLE installed(id TEXT PRIMARY KEY, family TEXT UNIQUE, info TEXT, content TEXT, extra TEXT NOT NULL DEFAULT '{}');
      CREATE TABLE resource_versions(local TEXT,version TEXT,info TEXT,content TEXT,created INTEGER,extra TEXT NOT NULL DEFAULT '{}',PRIMARY KEY(local,version));
      CREATE TABLE previews(id TEXT PRIMARY KEY,draft TEXT,started INTEGER,body TEXT);
      CREATE INDEX preview_history ON previews(draft,started DESC,id DESC);
      CREATE INDEX preview_conversation ON previews(draft,json_extract(body,'$.conversation_id'),started DESC,id DESC);
      CREATE TABLE preview_files(run TEXT NOT NULL REFERENCES previews(id) ON DELETE CASCADE,
        id TEXT NOT NULL,info TEXT NOT NULL,root TEXT,data BLOB NOT NULL,PRIMARY KEY(run,id));
      ${progressTables}
      PRAGMA user_version=${schemaVersion};
      COMMIT;
    `)
    return db
  }catch(error){
    // Closing the connection rolls back an interrupted schema creation.
    db.close()
    throw error
  }
}

// Backups and hosted snapshots share the versions table. Only a local publish updates this pointer.
const publications=`CREATE TABLE local_publications(
  draft TEXT PRIMARY KEY REFERENCES drafts(id) ON DELETE CASCADE,
  version TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE
);`

export function resourceMetadata({zip,schema,tools,...info}){
  return JSON.stringify(info)
}

export function putResource(db,key,family,info,content){
  const {zip,schema,tools}=info
  db.prepare(`INSERT INTO installed(id,family,info,content,extra) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET info=excluded.info,content=excluded.content,extra=excluded.extra`)
    .run(key,family,resourceMetadata(info),content,JSON.stringify({zip,schema,tools}))
}

// Compare only the saved document. Local resources and child drafts are resolved at run time.
const draftFrom=`drafts d LEFT JOIN local_publications p ON p.draft=d.id
  LEFT JOIN versions v ON v.id=p.version AND v.draft=d.id`
const draftFields='d.id,d.name,d.hash,v.id AS local_version_id,v.hash AS published_hash'
const withStatus=row=>({...row,hasUnpublishedChanges:row.hash!==row.published_hash})

export function readDraft(db,key){
  const row=db.prepare(`SELECT ${draftFields},d.doc FROM ${draftFrom} WHERE d.id=?`).get(key)
  if(!row)return
  const {doc,...info}=row
  return {...withStatus(info),document:JSON.parse(doc)}
}

export function catalog(db,input){
  const paged=input.page!==undefined||input.limit!==undefined||input.query!==undefined
  const page=z.number().int().positive().max(10000000).default(1).parse(input.page)
  const limit=pageLimit.default(paged?50:100).parse(input.limit)
  const query=z.string().max(500).default('').parse(input.query).trim()
  const workflows=input.action==='workflows'
  const fields=workflows?draftFields:'id,info'
  const name=workflows?'d.name':"json_extract(info,'$.name')"
  const table=workflows?draftFrom:'installed'
  const order=workflows?'d.updated DESC,d.rowid DESC':'rowid DESC'
  const where=query?` WHERE instr(lower(${name}),lower(?))>0`:''
  const args=query?[query]:[]
  const rows=db.prepare(`SELECT ${fields} FROM ${table}${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...args,limit,(page-1)*limit)
  const items=workflows?rows.map(withStatus):rows.map(row=>{
    const {name,kind,version,state,draftId,own,workflowOnly,localApproved}=JSON.parse(row.info)
    return {id:row.id,name,kind,version,state,draftId,source:own?'local':'market',workflowOnly,localApproved}
  })
  if(!paged)return items
  const total=db.prepare(`SELECT count(*) AS n FROM ${workflows?'drafts d':table}${where}`).get(...args).n
  return {items,page,limit,total,more:page*limit<total}
}

const localChatTurn = `json_extract(body,'$.node') IS NULL AND json_extract(body,'$.local')=1`

/** Conversation identity survives a new local publication. Exclude draft previews and single-node tests. */
export function localChats(db,args){
  const limit=pageLimit.default(50).parse(args.limit)
  const offset=z.number().int().nonnegative().default(0).parse(args.offset)
  const items=db.prepare(`WITH turns AS (
      SELECT p.id,p.started,json_extract(p.body,'$.conversation_id') AS conversation,
        json_extract(p.body,'$.state') AS state,
        substr(json_extract(p.body,'$.inputs."sys.query"'),1,160) AS title
      FROM previews p WHERE p.draft=? AND ${localChatTurn}
    ), ranked AS (
      SELECT conversation,title,row_number() OVER (PARTITION BY conversation ORDER BY started,id) AS first,
        first_value(state) OVER (PARTITION BY conversation ORDER BY started DESC,id DESC) AS state,
        max(started) OVER (PARTITION BY conversation) AS updated
      FROM turns WHERE conversation IS NOT NULL
    )
    SELECT conversation AS id,title,updated,state FROM ranked WHERE first=1
    ORDER BY state='running' DESC,updated DESC,conversation LIMIT ? OFFSET ?`).all(z.uuid().parse(args.id),limit+1,offset)
  return {items:items.slice(0,limit),more:items.length>limit}
}

// Only an expanded historical step needs its output, review data and model reasoning.
function chatTraces(steps=[]){
  return steps.map(({id,title,node_id,state,start,elapsed,error,node_run_result,activity,attempts,iteration,parentExecution,roundLimit,container})=>{
    const reviews=attempts?.flatMap(attempt=>attempt.reviews?.map(({total,decisions,decided})=>
      ({total,decided:decisions?.length??decided??0}))??[])
    const agentRounds=chatRounds(attempts)?.map(({reasoning,text,...round})=>
      reasoning||text?{...round,hasContent:true}:round)
    return {id,node_id,node_title:title,state,start,elapsed,error,activity:activity??[],iteration,parentExecution,roundLimit,container,
      ...(reviews?.length && {reviews}),...(node_run_result!=null && {hasResult:true}),agentRounds}
  })
}

/** Store only the timeline. The log owns the original data and deleting it removes its summary. */
export function storeTimeline(db,run,steps){
  const summary=JSON.stringify(chatTraces(steps),redactTrace)
  db.prepare('INSERT OR REPLACE INTO preview_chat(run,summary) SELECT id,? FROM previews WHERE id=?').run(summary,run)
  return summary
}

/** Lookup is scoped to one saved run and execution, including repeated iterations of a single node. */
export function savedStep(db,args){
  const key=z.uuid().parse(args.run), execution=z.uuid().parse(args.execution)
  const draft=z.uuid().optional().parse(args.id)??null
  // Read either the live checkpoint or the one completed iteration in a single snapshot.
  const row=db.prepare(`SELECT CASE WHEN json_extract(p.body,'$.state')='running'
      THEN (SELECT snapshot FROM preview_progress WHERE run=p.id AND node=?)
      ELSE (SELECT value FROM json_each(p.body,'$.steps') WHERE json_extract(value,'$.id')=? LIMIT 1)
    END AS step FROM previews p WHERE p.id=? AND (? IS NULL OR p.draft=?)`).get(execution,execution,key,draft,draft)
  if(!row)throw Error('运行日志已过期')
  const step=JSON.parse(row.step)
  if(step?.id!==execution)throw Error('找不到该节点的执行记录')
  if(args.round==null)return step.node_run_result??null
  const attempt=z.int().positive().parse(args.attempt),number=z.int().positive().parse(args.round)
  const round=chatRounds(step.attempts)?.find(r=>r.attempt===attempt && r.round===number)
  if(!round)throw Error('找不到该轮模型执行记录')
  return {reasoning:round.reasoning,text:round.text}
}

/** Include interrupted requests, but never present partial output as a completed reply. */
export function localTurns(db,args,context=false){
  const draft=z.uuid().parse(args.id),conversation=z.uuid().parse(args.conversation)
  const where=`draft=? AND json_extract(body,'$.conversation_id')=? AND ${localChatTurn}
    ${context?"AND json_extract(body,'$.state') IN ('succeeded','failed','cancelled')":''}`
  const params=[draft,conversation]
  const messages=`coalesce(json_extract(body,'$.inputs."sys.query"'),'') AS query,
    coalesce(json_extract(body,'$.evidence.body'), json_extract(body,'$.outputs.answer'), '') AS text`
  if(context){
    const turns=db.prepare(`SELECT id,${messages},json_extract(body,'$.state') AS state,json_extract(body,'$.resume') AS resume
      FROM previews WHERE ${where} ORDER BY started DESC,id DESC LIMIT ?`).all(...params,Math.min(context,historyLimit)).reverse()
    // Earlier releases only stored the full trace. Read at most one, and only for interrupted work.
    const interrupted=turns.findLast(t=>t.state!=='succeeded')
    if(interrupted && !interrupted.resume){
      const row=db.prepare("SELECT json_extract(body,'$.steps') AS steps FROM previews WHERE draft=? AND id=?").get(draft,interrupted.id)
      interrupted.resume=interruptedSummary(interrupted.state,JSON.parse(row?.steps??'[]'))
    }
    return conversationHistory(turns)
  }
  const limit=pageLimit.default(20).parse(args.limit)
  if(args.before!=null){
    const cursor=z.object({started:z.int().nonnegative(),id:z.uuid()}).parse(args.before)
    params.push(cursor.started,cursor.id)
  }
  const rows=db.prepare(`SELECT id,started,${messages},json_extract(body,'$.state') AS state,
    json_extract(body,'$.error') AS error,json_extract(body,'$.warning') AS warning,
    json_extract(body,'$.partial') AS partial,json_extract(body,'$.files') AS files,
    json_extract(body,'$.artifacts') AS artifacts,json_extract(body,'$.evidence') AS evidence,
    (SELECT summary FROM preview_chat WHERE run=previews.id) AS summary
    FROM previews WHERE ${where} ${args.before?'AND (started,id)<(?,?)':''}
    ORDER BY started DESC,id DESC LIMIT ?`).all(...params,limit+1)
  if(!rows.length && !args.before) throw Error('对话不存在或已删除')
  const more=rows.length>limit
  if(more)rows.pop()
  const next=more?{started:rows.at(-1).started,id:rows.at(-1).id}:null
  // No eager rewrite of earlier logs during database migration. Hydrate one missing projection at a time.
  const missing=db.prepare('SELECT body FROM previews WHERE draft=? AND id=?')
  function timeline(row){
    if(row.summary)return JSON.parse(row.summary)
    const saved=missing.get(draft,row.id)
    if(!saved)return []
    const log=JSON.parse(saved.body)
    if(log.state==='running')return chatTraces(readLive(db,log).steps)
    return JSON.parse(storeTimeline(db,row.id,log.steps))
  }
  const items=rows.reverse().map(row=>({
    id:row.id,runId:row.id,workflowId:draft,query:row.query,text:row.text,state:row.state,
    partial:!!row.partial,error:row.error,warning:row.warning,
    files:JSON.parse(row.files??'[]').map(({name})=>({name})),artifacts:JSON.parse(row.artifacts),
    evidence:JSON.parse(row.evidence),traces:timeline(row),
  }))
  return {id:conversation,items,next}
}

export function previewPage(db,args){
  const draft=z.uuid().parse(args.id)
  const limit=pageLimit.default(50).parse(args.limit)
  const conversation=z.uuid().optional().parse(args.conversation_id)
  const filters=['draft=?'], values=[draft]
  if(conversation){
    filters.push("json_extract(body,'$.conversation_id')=?")
    values.push(conversation)
  }
  if(args.before!=null){
    const cursor=db.prepare("SELECT started,id,json_extract(body,'$.conversation_id') AS conversation FROM previews WHERE draft=? AND id=?")
      .get(draft,z.uuid().parse(args.before))
    if(!cursor||conversation&&cursor.conversation!==conversation)throw Error('找不到上一页的运行记录，请刷新')
    filters.push('(started,id)<(?,?)')
    values.push(cursor.started,cursor.id)
  }
  const items=db.prepare(`SELECT id,started AS created_at,
    json_extract(body,'$.conversation_id') AS conversation_id,json_extract(body,'$.state') AS state,
    json_extract(body,'$.version_id') AS version_id,
    json_extract(body,'$.revision') AS revision,json_extract(body,'$.modelCalls') AS modelCalls,
    json_extract(body,'$.toolCalls') AS toolCalls,
    json_extract(body,'$.finished_at') AS finished_at,json_extract(body,'$.node') AS node,
    json_extract(body,'$.partial')=1 OR json_extract(body,'$.outputs.__zhishu_partial')=1 AS partial,
    substr(json_extract(body,'$.error'),1,1200) AS error,
    substr(coalesce(json_extract(body,'$.inputs."sys.query"'),json_extract(body,'$.inputs.query'),
      json_extract(body,'$.inputs')),1,1200) AS question,
    substr(coalesce(json_extract(body,'$.outputs.answer'),json_extract(body,'$.outputs')),1,1200) AS answer
    FROM previews WHERE ${filters.join(' AND ')} ORDER BY started DESC,id DESC LIMIT ?`).all(...values,limit+1)
  const more=items.length>limit
  if(more)items.pop()
  for(const row of items)row.partial=!!row.partial
  if(args.limit===undefined&&args.before===undefined)return items
  return {items,more,next:more?items.at(-1).id:null}
}
