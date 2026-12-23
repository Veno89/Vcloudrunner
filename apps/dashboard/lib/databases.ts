import type { ApiProjectDatabase } from '@/lib/api';

export function describeDatabase(database: Pick<ApiProjectDatabase, 'status' | 'healthStatus' | 'statusDetail' | 'healthStatusDetail'>): { label: string; tone: 'good' | 'busy' | 'bad' | 'warning'; detail: string } {
  if (database.status === 'provisioning') {
    return { label: 'Being created', tone: 'busy', detail: 'The database is being created.' };
  }
  if (database.status !== 'ready') {
    return { label: 'Not available', tone: 'bad', detail: database.statusDetail };
  }
  if (database.healthStatus === 'healthy' || database.healthStatus === 'unknown') {
    return { label: 'Ready', tone: 'good', detail: 'The database accepts connections.' };
  }
  return { label: 'Not reachable', tone: 'warning', detail: database.healthStatusDetail };
}
