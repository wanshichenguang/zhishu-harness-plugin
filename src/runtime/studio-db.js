/** SQLite storage scoped to one platform/account. Keep large payloads out of list reads. */
import {DatabaseSync} from 'node:sqlite'
import {z} from 'zod'

const schemaVersion=3
const pageLimit=z.number().int().min(1).max(100)

export function openStudioDatabase(path){
  const db=new DatabaseSync(path)
  try{
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
    const version=db.prepare('PRAGMA user_version').get().user_version
    if(version>schemaVersion)throw Error('请更新智枢插件后打开此工作室')
    if(version===0){
      db.exec(`
        CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, name TEXT, hash TEXT, doc TEXT, updated INTEGER);
        CREATE INDEX IF NOT EXISTS draft_order ON drafts(updated DESC);
        CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY, draft TEXT, hash TEXT, doc TEXT, created INTEGER, url TEXT);
        CREATE INDEX IF NOT EXISTS draft_versions ON versions(draft,created DESC);
        CREATE TABLE IF NOT EXISTS hosted_links(draft TEXT PRIMARY KEY,app TEXT,version TEXT,hash TEXT);
        CREATE TABLE IF NOT EXISTS template_numbers(draft TEXT PRIMARY KEY,next_patch INTEGER);
        CREATE TABLE IF NOT EXISTS restored_children(parent TEXT,original TEXT,local TEXT,PRIMARY KEY(parent,original));
        CREATE TABLE IF NOT EXISTS installed(id TEXT PRIMARY KEY, family TEXT UNIQUE, info TEXT, content TEXT);
        CREATE TABLE IF NOT EXISTS resource_versions(local TEXT,version TEXT,info TEXT,content TEXT,created INTEGER,PRIMARY KEY(local,version));
        CREATE TABLE IF NOT EXISTS previews(id TEXT PRIMARY KEY,draft TEXT,started INTEGER,body TEXT);
        DROP INDEX IF EXISTS preview_history;
        CREATE INDEX preview_history ON previews(draft,started DESC,id DESC);
        CREATE INDEX preview_conversation ON previews(draft,json_extract(body,'$.conversation_id'),started DESC,id DESC);
      `)
      for(const table of ['installed','resource_versions']){
        db.exec(`ALTER TABLE ${table} ADD COLUMN extra TEXT NOT NULL DEFAULT '{}';
          UPDATE ${table} SET
            extra=json_patch('{}',json_object('zip',json_extract(info,'$.zip'),
              'schema',json_extract(info,'$.schema'),'tools',json_extract(info,'$.tools'))),
            info=json_remove(info,'$.zip','$.schema','$.tools')
          WHERE json_type(info,'$.zip') IS NOT NULL OR json_type(info,'$.schema') IS NOT NULL OR json_type(info,'$.tools') IS NOT NULL;`)
      }
    }
    if(version<2)db.exec('ALTER TABLE hosted_links ADD COLUMN content_hash TEXT')
    if(version<3)db.exec(`
      CREATE TABLE preview_files(run TEXT NOT NULL REFERENCES previews(id) ON DELETE CASCADE,
        id TEXT NOT NULL,info TEXT NOT NULL,root TEXT,data BLOB NOT NULL,PRIMARY KEY(run,id));
    `)
    if(version<schemaVersion)db.exec('PRAGMA user_version='+schemaVersion)
    db.exec('COMMIT')
    return db
  }catch(error){
    // Closing the connection rolls back any in-flight migration.
    db.close()
    throw error
  }
}

export function resourceMetadata({zip,schema,tools,...info}){
  return JSON.stringify(info)
}

export function putResource(db,key,family,info,content){
  const {zip,schema,tools}=info
  db.prepare(`INSERT INTO installed(id,family,info,content,extra) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET info=excluded.info,content=excluded.content,extra=excluded.extra`)
    .run(key,family,resourceMetadata(info),content,JSON.stringify({zip,schema,tools}))
}

export function catalog(db,input){
  const paged=input.page!==undefined||input.limit!==undefined||input.query!==undefined
  const page=z.number().int().positive().max(10000000).default(1).parse(input.page)
  const limit=pageLimit.default(paged?50:100).parse(input.limit)
  const query=z.string().max(500).default('').parse(input.query).trim()
  const workflows=input.action==='workflows'
  const fields=workflows?'id,name,hash':'id,info'
  const name=workflows?'name':"json_extract(info,'$.name')"
  const table=workflows?'drafts':'installed'
  const order=workflows?'updated DESC,rowid DESC':'rowid DESC'
  const where=query?` WHERE instr(lower(${name}),lower(?))>0`:''
  const args=query?[query]:[]
  const rows=db.prepare(`SELECT ${fields} FROM ${table}${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...args,limit,(page-1)*limit)
  const items=workflows?rows:rows.map(row=>{
    const {name,kind,version,state,draftId,own}=JSON.parse(row.info)
    return {id:row.id,name,kind,version,state,draftId,source:own?'local':'market'}
  })
  if(!paged)return items
  const total=db.prepare(`SELECT count(*) AS n FROM ${table}${where}`).get(...args).n
  return {items,page,limit,total,more:page*limit<total}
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
