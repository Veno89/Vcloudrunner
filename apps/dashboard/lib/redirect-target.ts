/** Where to go after signing in. Only pages of this dashboard are accepted. */
export function normalizeRedirectTarget(value: string | null | undefined): string {
  const target = value?.trim() ?? '';
  // Browsers read "/\\" like "//", which would lead to another website.
  return target.startsWith('/') && !target.startsWith('//') && !target.includes('\\') ? target : '/';
}
