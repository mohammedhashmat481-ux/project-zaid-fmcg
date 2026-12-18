import Status from '../models/Status';
import { serverCache } from './cache';

export const RAW_CAMPAIGN_DISPOSITIONS = new Set([
  'NEW',
  'YET TO CALL',
  'NOT CALLED',
  'UNASSIGNED',
  'NUMBER BUSY',
  'BUSY',
  'OUT OF SERVICE',
  'NO INCOMING CALLS',
  'SWITCH OFF',
  'SWITCHED OFF',
  'CALL REJECTED',
  'NOT CONNECTED',
  'NOT REACHABLE',
  'NOT INTESTED',
  'NOT INTERESTED',
  'NOT EXISTS',
  'DOES NOT EXIST',
  'NO ANSWER',
  'NO BUSINESS',
  'WRONG NUMBER',
  'REPEATED NUMBER'
]);

export const STANDARD_PIPELINE_STATUSES = [
  'HOT', 'HOT LEAD', 'HOT LEADS',
  'WARM', 'WARM LEAD', 'WARM LEADS', 'DEMO',
  'COOL', 'COOL LEAD', 'COOL LEADS',
  'CEBIL PENDING', 'CEDIL PENDING', 'CEBIL', 'CEDIL',
  'DOCUMENT PENDING', 'DOCUMENTS PENDING', 'DOCS PENDING',
  'STATUS PENDING', 'APPROVAL PENDING', 'APPROVALS PENDING',
  'APPROVED', 'APPROVED BUT NOT DISBUSE', 'APPROVED BUT NOT DISBUSED', 'APPROVED BUT NOT DISBURSE',
  'DISBUSED', 'DISBURSED', 'DISBURSED PENDING',
  'REJECTED', 'REJECT', 'REJECT PENDING',
  'FOLLOWUP', 'FOLLOW-UP', 'FOLLOW UP',
  'DROPPED', 'DROP', 'DEAD LEADS', 'CLOSED',
  'PENDING',
  'GIVEN LOGIN', 'LOGIN', 'LOGIN PENDING',
  'PROPOSAL', 'NEGOTIATION',
  'INK WORLDWIDE'
];

/**
 * Returns a Set of uppercase status names that constitute legitimate pipeline leads
 * (both standard CRM pipeline stages and organization-configured custom statuses),
 * strictly excluding raw campaign dialing dispositions.
 */
export async function getRealLeadStatuses(organizationId?: any): Promise<Set<string>> {
  const orgKey = organizationId ? String(organizationId) : '__global__';
  const cacheKey = `meta:realstatuses:${orgKey}`;
  const cached = serverCache.get<string[]>(cacheKey);
  if (cached) {
    return new Set<string>(cached);
  }

  const statusSet = new Set<string>();

  for (const s of STANDARD_PIPELINE_STATUSES) {
    statusSet.add(s.toUpperCase().trim());
  }

  if (organizationId) {
    try {
      const configuredStatusRecords = await Status.find({ organizationId }).select('name').lean();
      for (const st of configuredStatusRecords) {
        if (st.name) {
          const upper = st.name.toUpperCase().trim();
          if (!RAW_CAMPAIGN_DISPOSITIONS.has(upper)) {
            statusSet.add(upper);
            const noLeads = upper.replace(/\s+LEADS?$/i, '').trim();
            if (noLeads) statusSet.add(noLeads);
            statusSet.add(`${noLeads || upper} LEADS`);
            statusSet.add(`${noLeads || upper} LEAD`);
          }
        }
      }
    } catch (_) {}
  }

  serverCache.set(cacheKey, Array.from(statusSet), 120);
  return statusSet;
}

/**
 * Returns a lowercase trimmed array of all legitimate pipeline lead statuses
 * (excluding raw campaign dispositions) suitable for indexed `LOWER(TRIM(data->>'status')) = ANY($N::text[])`.
 */
export async function getRealLeadStatusesLower(organizationId?: any): Promise<string[]> {
  const statusSet = await getRealLeadStatuses(organizationId);
  const lowerSet = new Set<string>();
  statusSet.forEach((s) => {
    const upper = String(s || '').trim().toUpperCase();
    const stripped = upper.replace(/\s+LEADS?$/i, '').trim();
    if (!upper || RAW_CAMPAIGN_DISPOSITIONS.has(upper) || RAW_CAMPAIGN_DISPOSITIONS.has(stripped) || upper === 'NEW' || upper === 'NEWS') {
      return;
    }
    lowerSet.add(upper.toLowerCase());
  });
  return Array.from(lowerSet);
}

/**
 * Returns a regex string matching any legitimate pipeline lead status.
 */
export async function getRealLeadRegex(organizationId?: any): Promise<string> {
  const statusSet = await getRealLeadStatuses(organizationId);
  const escaped = Array.from(statusSet).map(s => s.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&'));
  return `^\\s*(${escaped.join('|')})\\s*$`;
}
