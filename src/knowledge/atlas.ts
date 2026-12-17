import {forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY} from 'd3-force'
import type {WikiMembership} from './knowledge-api.ts'

export type Point = {
  id:string; doc:boolean; title:string; count:number; links:Map<string,number>; x:number;y:number;r:number
}
export const MAX_DRAWN = 240
export function indexAtlas(rows:WikiMembership[], documentId:string){
  const byId=new Map<string,Point>()
  function point(id:string,title:string,doc:boolean){
    let item=byId.get(id)
    if(!item){
      item={id,title,doc,count:0,links:new Map(),x:0,y:0,r:0}
      byId.set(id,item)
    }
    item.count++
    return item
  }
  for(const row of rows){
    if(documentId&&documentId!==row.document_id)continue
    const points=[point('d:'+row.document_id,row.name,true),
      ...Array.from(new Set(row.topics),name=>point('t:'+name,name,false))]
    for(const from of points)for(const to of points)if(from!==to)
      from.links.set(to.id,(from.links.get(to.id)??0)+1)
  }
  const ranked=[...byId.values()].sort((a,b)=>b.count-a.count||b.links.size-a.links.size||a.title.localeCompare(b.title))
  return {byId,ranked}
}

/** Bound drawing cost while keeping all matching topics searchable. */
export function layoutAtlas(points:Point[]){
  const selected=points.slice(0,MAX_DRAWN)
  const nodes=selected.map(p=>({...p,x:NaN,y:NaN,r:Math.min(20,6+Math.sqrt(p.count)*3)}))
  const positions=new Map(nodes.map(n=>[n.id,n]))
  const edges=[]
  for (const source of nodes) for (const [id,weight] of source.links) {
    const target=positions.get(id)
    if (target && id>source.id) edges.push({source,target,weight,doc:source.doc})
  }
  const simulation=forceSimulation<Point>(nodes)
    .force('links',forceLink<Point,typeof edges[number]>(edges).id(d=>d.id)
      .distance(e=>e.doc?145:93).strength(e=>e.doc?0.065:0.35))
    .force('repel',forceManyBody().strength(-390))
    .force('space',forceCollide<Point>(d=>d.r+(nodes.length>55?16:32)).iterations(2))
    .force('x',forceX(0).strength(0.055)).force('y',forceY(0).strength(0.12))
    .stop()
  simulation.tick(90)
  const positioned=simulation.nodes()
  const x=positioned.map(n=>n.x),y=positioned.map(n=>n.y)
  const left=Math.min(-120,...x)-82,top=Math.min(-74,...y)-45
  const width=Math.max(120,...x)+82-left,height=Math.max(74,...y)+65-top
  return {nodes:positioned,edges,
    width,height,left,top}
}
