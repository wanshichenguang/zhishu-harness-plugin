import {useEffect,useState} from 'react'
import {ChevronLeft,ChevronRight} from 'lucide-react'

export const pagerZh={resourcePages:'分页',resourceCount:'共 {total} 条',resourceSize:'每页条数',resourcePerPage:'{size} 条/页'}
export const pagerEn={resourcePages:'Pages',resourceCount:'{total} items',resourceSize:'Items per page',resourcePerPage:'{size} per page'}

// The platform's /resources endpoint accepts a page number and fixes its page size.
export const marketPageSize=20
const sizes=[12,24,48]

export function pageCount(total,size){
  return Math.max(1,Math.ceil(total/size))
}

/** Keep local results on a valid page after filtering, removal and background refresh. */
export function useResourcePage(items,query,source){
  const [requested,go]=useState(1)
  const [size,setSize]=useState(sizes[0])
  const total=items.length
  const page=Math.min(requested,pageCount(total,size))
  useEffect(()=>{if(requested!==page)go(page)},[page,requested])
  useEffect(()=>go(1),[query,source])
  return {
    visible:items.slice((page-1)*size,page*size),
    pager:{total,page,size,go,resize(value){setSize(value);go(1)}},
  }
}

function links(page,last){
  if(last<=7)return Array.from({length:last},(_,i)=>i+1)
  if(page<=4)return [1,2,3,4,5,null,last]
  if(page>=last-3)return [1,null,last-4,last-3,last-2,last-1,last]
  return [1,null,page-1,page,page+1,null,last]
}

/** One navigation bar for paged API results and in-memory resource lists. */
export function ResourcePager({t,label,total,page,size,go,resize}){
  const last=pageCount(total,size)
  function reveal(event){
    const nav=event.currentTarget.closest('.zs-pager')
    const main=nav.closest('.zs-main')
    if(!main)return
    const top=nav.closest('.zs-versions')
    main.scrollTop=top?main.scrollTop+top.getBoundingClientRect().top-main.getBoundingClientRect().top:0
  }
  function turn(event,number){
    if(number===page)return
    reveal(event)
    go(number)
  }
  const sizeLabel=n=>t('resourcePerPage').replace('{size}',String(n))
  return <nav className="zs-pager" aria-label={label+' · '+t('resourcePages')}>
    <span className="zs-page-count" aria-live="polite">{t('resourceCount').replace('{total}',String(total))}</span>
    <div className="zs-page-links">
      <button aria-label={t('previous')} title={t('previous')} disabled={page<=1} onClick={e=>turn(e,page-1)}><ChevronLeft size={16}/></button>
      {links(page,last).map((number,i)=>number===null?<span key={'gap'+i} aria-hidden="true">…</span>:
        <button key={number} aria-current={number===page?'page':undefined} onClick={e=>turn(e,number)}>{number}</button>)}
      <button aria-label={t('next')} title={t('next')} disabled={page>=last} onClick={e=>turn(e,page+1)}><ChevronRight size={16}/></button>
    </div>
    {resize?<select aria-label={t('resourceSize')} value={size} onChange={e=>{reveal(e);resize(Number(e.target.value))}}>
      {sizes.map(n=><option key={n} value={n}>{sizeLabel(n)}</option>)}
    </select>:<span className="zs-page-fixed">{sizeLabel(size)}</span>}
  </nav>
}
