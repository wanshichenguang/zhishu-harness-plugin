export function modelDefaults(maxTokens?:number) {
  return {temperature:0.7,max_tokens:Math.min(maxTokens||20000,20000)}
}
