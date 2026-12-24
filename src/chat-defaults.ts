export const historyLimit = 500

/** Keep the current question in one place, including when vision is enabled. */
export function chatModelDefaults() {
  return {
    memory:{window:{enabled:true,size:10},query_prompt_template:'{{#sys.query#}}'},
    prompt_template: [{role:'user', text:'{{#context#}}'}],
    context: {enabled:true, variable_selector:['sys','query']},
    vision: {enabled:true, configs:{variable_selector:['sys','files'],detail:'high'}},
  }
}
