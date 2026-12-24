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

export function chatRound(item,attempt,round) {
  const {started,elapsed,reasoning,reasoningTruncated,error,calls}=item
  const callIndices=calls.map(call=>call.callIndex).filter(Number.isInteger)
  return {attempt,round,started,elapsed,reasoning,reasoningTruncated,error,callIndices,
    text:calls.length?item.text?.slice(0,4096):undefined}
}

export function chatRounds(attempts) {
  const rounds=attempts?.flatMap((a,i)=>a.service==='agent'||a.service==='llm'
    ?a.rounds?.map((r,n)=>chatRound(r,i+1,n+1))??[]:[])
  return rounds?.length?rounds:undefined
}
