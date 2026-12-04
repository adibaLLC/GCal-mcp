import { AsyncLocalStorage } from 'async_hooks';

export interface BaserowProfile {
  name: 'dent' | 'pwa';
  tableId: string;
  parentTableId: string;
  parentLinkField: string;
  servicesTableId: string;
  baserowToken: string;
}

export interface AuthContext {
  rowId: string;
  timezone: string;
  profile: BaserowProfile;
}

/**
 * Resolves the Baserow table/token profile for an SSE session.
 * Defaults to 'dent' (legacy adiba-dent 759/754/755) so existing workflows never change.
 */
export function resolveBaserowProfile(profileName?: string): BaserowProfile {
  const normalized = (profileName || 'dent').trim().toLowerCase();
  const defaultToken = process.env.BASEROW_DATABASE_TOKEN || '';

  if (normalized === 'pwa') {
    return {
      name: 'pwa',
      tableId: process.env.PWA_CALENDARS_TABLE_ID || '885',
      parentTableId: process.env.PWA_TENANTS_TABLE_ID || '883',
      parentLinkField: 'tenant',
      servicesTableId: process.env.PWA_SERVICES_TABLE_ID || '886',
      baserowToken: process.env.PWA_BASEROW_DATABASE_TOKEN || defaultToken,
    };
  }

  if (normalized !== 'dent') {
    throw new Error(`Unsupported Baserow profile: ${profileName}`);
  }

  return {
    name: 'dent',
    tableId: process.env.BASEROW_TABLE_ID || '759',
    parentTableId: process.env.BASEROW_PARENT_TABLE_ID || '754',
    parentLinkField: 'Clinic',
    servicesTableId: process.env.BASEROW_SERVICES_TABLE_ID || '755',
    baserowToken: defaultToken,
  };
}

export const authContext = new AsyncLocalStorage<AuthContext>();
