import assert from 'node:assert/strict'
import {checklist} from '../src/editor/checklist.ts'
import {availableVariables,selectorType} from '../src/editor/variables.ts'
import {EditorStore,documentScope} from '../src/editor/store.ts'

const node=(id,type,options={})=>({id,type:'custom',data:{type,title:id,...options},position:{x:0,y:0}})
const edge=(source,target,sourceHandle='source')=>({id:source+'-'+target,source,target,sourceHandle,targetHandle:'target'})
const aggregate=(id,variables,options={})=>node(id,'variable-aggregator',{output_type:'string',variables,...options})
const scope={environment:[{name:'project',value_type:'string'}],conversation:[]}
const graph={
  nodes:[
    node('start','start',{variables:[{variable:'files',type:'file-list'}]}),
    aggregate('first',[['sys','query']]),
    aggregate('second',[['first','output']]),
    node('batch','iteration',{iterator_selector:['start','files'],output_selector:['inner','output']}),
    node('entry','iteration-start',{iteration_id:'batch'}),
    aggregate('inner',[['batch','item'],['first','output'],['start','files'],['env','project']],{iteration_id:'batch'}),
    node('loop','loop',{loop_variables:[{label:'amount',var_type:'number'}],loop_count:3,
      break_conditions:[{variable_selector:['last','output']},{variable_selector:['loop','amount']}]}),
    node('loop-entry','loop-start',{loop_id:'loop'}),
    aggregate('last',[['loop','amount'],['first','output']],{loop_id:'loop'}),
    aggregate('other',[['first','output']]),
    node('answer','answer',{answer:'{{#first.output#}} {{#loop.amount#}} {{#other.output#}}'}),
    aggregate('disconnected',[['missing','output']]),
  ],
  edges:[edge('start','first'),edge('first','second'),edge('second','batch'),edge('entry','inner'),
    edge('batch','loop'),edge('loop-entry','last'),edge('loop','answer'),edge('start','other'),edge('other','answer')],
}
const expected=[{nodeId:'other',issues:['reference-broken'],references:[['first','output']]}]
assert.deepEqual(checklist(graph,scope),expected)
assert.deepEqual(checklist({...graph,nodes:[...graph.nodes].reverse()},scope),expected)
const variables=availableVariables(graph,'inner',scope)
assert.deepEqual(variables.map(v=>v.source),['batch','second','first','start','env','sys'])
assert.equal(selectorType(variables,['batch','item']),'file')
assert.equal(selectorType(variables,['last','output']),undefined)
const doc={app:{mode:'advanced-chat'},workflow:{graph,environment_variables:scope.environment}}
const store=new EditorStore(doc)
store.move(new Map([['answer',{x:30,y:60}]]))
store.commit(doc)
store.setViewport({x:30,y:80,zoom:1.5})
assert.equal(store.getValidationDocument(),doc)
assert.notEqual(store.getSnapshot().document,doc)
assert.equal(store.getSnapshot().document.workflow.graph.viewport.zoom,1.5)
const current=()=>{const value=store.getValidationDocument();return checklist(value.workflow.graph,documentScope(value))}
store.updateNode('other',data=>({...data,variables:[['sys','query']]}))
assert.deepEqual(current(),[])
store.undo()
assert.deepEqual(current(),expected)
store.redo()
assert.deepEqual(current(),[])
store.updateDocument(value=>({...value,workflow:{...value.workflow,environment_variables:[]}}))
assert.deepEqual(current().map(i=>i.references),[[['env','project']]])
store.apply(value=>({...value,edges:[...value.edges,edge('second','first')]}))
assert.deepEqual(current().map(i=>i.references),[[['env','project']]])
console.log('Checklist reachability, picker ordering, iteration and loop scope, viewport, undo/redo and cross-branch failures verified')
