/** File controls shared by chat, full-graph and single-step previews. */
import { FILE_KINDS, type InputField } from './StartInputs.tsx'

type Settings = Pick<InputField, 'type' | 'variable' | 'max_length' | 'allowed_file_types' | 'allowed_file_extensions'>
type Message = (key: 'fileTooLarge' | 'imageTooLarge' | 'filesTooLarge' | 'unsupportedFile' | 'tooManyFiles' | 'fileReadError') => string
export type PreviewUpload = { variable: string; name: string; data: string; mediaType?: string }

export const pictureTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const imageName = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|heic|heif|tiff?|ico)$/i
const MiB = 1024 * 1024
export const isFileInput = (field: Settings) => field.type === 'file' || field.type === 'file-list'

/** Browser accept list for a Start input. The host independently validates the selection. */
export function fileTypes(field: Settings): string {
  return (field.allowed_file_types ?? []).flatMap(kind =>
    kind === 'custom' ? field.allowed_file_extensions ?? [] : FILE_KINDS[kind] ?? [])
    .map(value => '.' + value.replace(/^\./, '').toLowerCase()).join(',')
}

function encode(file: File, variable: string, t: Message) {
  return new Promise<PreviewUpload>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ variable, name: file.name, data: String(reader.result).split(',')[1]!,
      ...(pictureTypes.includes(file.type) && { mediaType: file.type }) })
    reader.onerror = () => reject(new Error(t('fileReadError')))
    reader.readAsDataURL(file)
  })
}

/** Check all limits before loading the selected files into memory. */
export async function readUploads(selected: { field: Settings; files: File[] }[], t: Message, pictures: PreviewUpload[] = []) {
  let size = pictures.reduce((n, file) => n + file.data.length * .75 - (file.data.endsWith('==') ? 2 : file.data.endsWith('=') ? 1 : 0), 0)
  const files: { file: File; variable: string }[] = []
  for (const { field, files: list } of selected) {
    const limit = field.type === 'file' ? 1 : field.max_length ?? 100
    if (list.length > limit) throw new Error(t('tooManyFiles') + ' ' + limit)
    const accept = fileTypes(field)
    for (const file of list) {
      if (accept && !accept.split(',').some(ext => file.name.toLowerCase().endsWith(ext))) throw new Error(t('unsupportedFile') + ' ' + file.name)
      if ((file.type.startsWith('image/') || imageName.test(file.name)) && file.size > 20 * MiB) throw new Error(t('imageTooLarge') + ' ' + file.name)
      if (file.size > 100 * MiB) throw new Error(t('fileTooLarge') + ' ' + file.name)
      size += file.size
      files.push({ variable: field.variable, file })
    }
  }
  if (files.length + pictures.length > 100) throw new Error(t('tooManyFiles') + ' 100')
  if (size > 100 * MiB) throw new Error(t('filesTooLarge'))
  return [...pictures, ...await Promise.all(files.map(({ variable, file }) => encode(file, variable, t)))]
}
