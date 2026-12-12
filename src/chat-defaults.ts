/** Keep the current question in one place, including when vision is enabled. */
export function chatModelDefaults() {
  return {
    prompt_template: [{role:'user', text:'{{#context#}}'}],
    context: {enabled:true, variable_selector:['sys','query']},
    vision: {enabled:true, configs:{variable_selector:['sys','files'],detail:'high'}},
  }
}
