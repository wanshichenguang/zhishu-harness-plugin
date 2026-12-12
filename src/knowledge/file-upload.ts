/** Browser-native file encoding shared by knowledge and workflow uploads. */
/**
 * Read a browser file as canonical base64 without a JavaScript byte conversion loop.
 * @param file - the caller's size-checked upload.
 * @param failure - localized read failure text.
 * @returns the encoded bytes; caller retains admission and lifetime checks.
 */
export function uploadBase64(file: File, failure: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') { reject(new Error(failure)); return }
      resolve(reader.result.slice(reader.result.indexOf(',') + 1))
    }
    reader.onerror = () => { reject(new Error(failure)) }
    reader.readAsDataURL(file)
  })
}
