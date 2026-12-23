export function fieldsFor(rule,schema,items=[]) {
  const configured=new Map(rule.fields?.map(f=>[f.key,f]))
  const props=schema?.properties??{}
  const keys=new Set([...Object.keys(props),...items.flatMap(Object.keys)])
  if(keys.size>100)throw Error('每批最多审核 100 个字段')
  const fields=[]
  for(const key of keys){
    if(!key||key.length>200||['__proto__','prototype','constructor'].includes(key))throw Error('审核字段名无效')
    const spec=Object.hasOwn(props,key)?props[key]:{}
    const option=configured.get(key)
    const values=items.filter(v=>Object.hasOwn(v,key)).map(v=>v[key])
    const type=spec?.type??(values.every(v=>typeof v===typeof values[0])?typeof values[0]:'json')
    const simple=['integer','number','boolean','string'].includes(type)
    const options=Array.isArray(spec?.enum)&&spec.enum.every(v=>typeof v==='string')?spec.enum:undefined
    fields.push({key,label:option?.label||(typeof spec?.title==='string'&&spec.title)||key,type:simple?type:'json',
      editable:simple&&!spec?.readOnly&&option?.editable!==false&&!values.some(v=>v!==null&&typeof v==='object'),
      required:schema?.required?.includes(key)??false,options,widget:option?.widget??
        (values.some(v=>typeof v==='string'&&(v.includes('\n')||v.length>80))?'textarea':'text')})
  }
  return fields
}
