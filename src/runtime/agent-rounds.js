// Only provider-supplied reasoning_content is displayed. Keep the view separate from
// the answer, model input, workflow variables and next-turn memory.
const perRound=32768, perRun=512*1024

export function reasoningBudget() {
  let remaining=perRun
  return (round,delta)=>{
    if(!delta || round.reasoningTruncated)return
    const prior=round.reasoning??''
    const take=Math.min(remaining,perRound-prior.length,delta.length)
    round.reasoning=prior+delta.slice(0,take)
    remaining-=take
    if(take<delta.length)round.reasoningTruncated=true
  }
}

// Before alpha.43 a tool-producing reply was only retained in the next request.
// Match that exact assistant message, never an unrelated earlier conversation turn.
export function restoreRounds(steps) {
  const append=reasoningBudget()
  for(const step of steps??[])for(const attempt of step.attempts??[]) {
    if(attempt.service!=='agent' || !attempt.messages)continue
    for(const round of attempt.rounds??[]) {
      if(round.reasoning!==undefined || !round.calls?.length || !Number.isInteger(round.messageCount))continue
      const message=attempt.messages[round.messageCount]
      if(message?.role!=='assistant' || !Array.isArray(message.content))continue
      const call=message.content.find(block=>block.type==='tool-call')
      if(!call?.id || call.id!==round.calls[0].id)continue
      for(const part of message.content)if(part.type==='reasoning' && typeof part.text==='string')append(round,part.text)
    }
  }
  return steps
}

export function chatRound(item,attempt,round) {
  const {started,elapsed,reasoning,reasoningTruncated,error,calls}=item
  const callIndices=calls.map(call=>call.callIndex).filter(Number.isInteger)
  return {attempt,round,started,elapsed,reasoning,reasoningTruncated,error,callIndices,
    text:calls.length?item.text?.slice(0,4096):undefined}
}

export function chatRounds(attempts) {
  if(!attempts?.some(a=>a.service==='agent' && a.rounds?.length))return
  return attempts.flatMap((a,i)=>a.service==='agent'?a.rounds?.map((r,n)=>chatRound(r,i+1,n+1))??[]:[])
}
