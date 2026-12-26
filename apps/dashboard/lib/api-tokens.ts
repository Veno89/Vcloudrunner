export interface ApiToken {
  id: string;
  role: 'admin' | 'user';
  scopes: string[];
  label: string | null;
  tokenPreview: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

/** What a token may do. Without a choice, it may do everything its owner can. */
export const TOKEN_RIGHTS: Array<[title: string, rights: Array<[scope: string, label: string]>]> = [
  ['Projects', [['projects:read', 'See projects, databases and backups'], ['projects:write', 'Create, change and delete projects']]],
  ['Versions', [['deployments:read', 'See versions'], ['deployments:write', 'Update and go back'], ['deployments:cancel', 'Cancel updates']]],
  ['Settings and secrets', [['environment:read', 'Read values'], ['environment:write', 'Change values']]],
  ['Logs', [['logs:read', 'Read logs']]],
  ['Access tokens', [['tokens:read', 'See tokens'], ['tokens:write', 'Create and end tokens']]]
];

/** Signing in to the dashboard creates a token as well. The API gives it this name. */
const SIGN_IN_LABEL = 'Dashboard session';

/** The tokens that still work, those a person created first. */
export function listActiveTokens(tokens: ApiToken[], now = Date.now()): Array<ApiToken & { isSignIn: boolean }> {
  return tokens
    .filter((token) => !token.revokedAt && (!token.expiresAt || Date.parse(token.expiresAt) > now))
    .map((token) => ({ ...token, isSignIn: token.label === SIGN_IN_LABEL }))
    .sort((left, right) => Number(left.isSignIn) - Number(right.isSignIn) || Date.parse(right.createdAt) - Date.parse(left.createdAt));
}
