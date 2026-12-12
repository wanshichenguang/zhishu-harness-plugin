export const ICON_BACKGROUNDS = ['#FFEAD5', '#E4FBCC', '#D3F8DF', '#E0F2FE', '#E0EAFF', '#EFF1F5', '#FBE8FF', '#FCE7F6',
  '#FEF7C3', '#E6F4D7', '#D5F5F6', '#D1E9FF', '#D1E0FF', '#D5D9EB', '#ECE9FE', '#FFE4E8']
export const ICON_EMOJIS = ['🤖', '🧠', '⚙️', '🔍', '📝', '📊', '📚', '💡', '🚀', '🛠️', '📦', '🔗', '✉️', '🗂️', '🧾', '🎯',
  '🧪', '🌐', '📅', '💬', '🖼️', '🎨', '🔔', '⚡']

/** Normalize the YAML app fields and the platform's published icon. */
export function appIcon(value) {
  const icon = typeof value?.icon === 'string'
    ? { type:value.icon_type ?? 'emoji', value:value.icon, background:value.icon_background }
    : value?.icon ?? value
  if (icon?.type === 'image' && typeof icon.value === 'string' && icon.value.length <= 2048 && /^https?:\/\//i.test(icon.value)) {
    return { type:'image', value:icon.value }
  }
  if (icon?.type === 'emoji' && typeof icon.value === 'string' && icon.value.trim() && icon.value.length <= 32) {
    return { type:'emoji', value:icon.value, background:/^#[0-9a-f]{6}$/i.test(icon.background) ? icon.background : '#FFEAD5' }
  }
  return { type:'emoji', value:'🤖', background:'#FFEAD5' }
}
