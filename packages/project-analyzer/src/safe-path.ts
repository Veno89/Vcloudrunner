/** True for a plain relative path that stays inside the folder it belongs to. */
export function isSafeRelativePath(path: string): boolean {
  return path.length > 0
    && path.length <= 1_024
    && !path.includes('\0')
    && !path.includes('\\')
    && !path.startsWith('/')
    && path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}
