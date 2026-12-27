export type NotificationEvent = 'deployments' | 'applications' | 'backups' | 'automation' | 'disk' | 'updates';

export interface NotificationSettings {
  enabled: boolean;
  phone: { enabled: boolean; server: string; topic: string };
  webhook: string | null;
  events: NotificationEvent[];
}

/** Only what is named is changed. */
export interface NotificationChange {
  enabled?: boolean;
  phone?: { enabled: boolean; server?: string; newTopic?: boolean };
  webhook?: string | null;
  events?: NotificationEvent[];
}
