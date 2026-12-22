import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { calendar_v3 } from "googleapis";
import { BaseToolHandler } from "./BaseToolHandler.js";
import { createStructuredResponse } from "../../utils/response-builder.js";
import { formatLocalWallTime } from "../../utils/datetime.js";

// ponytail: hard cap 20 results to protect LLM context; paginate only if lookup misses events.
export const DEFAULT_SEARCH_RESULTS = 10;
export const MAX_SEARCH_RESULTS = 20;

export function clampSearchMaxResults(maxResults?: number): number {
  if (typeof maxResults !== 'number' || !Number.isFinite(maxResults)) {
    return DEFAULT_SEARCH_RESULTS;
  }
  return Math.min(Math.max(1, Math.trunc(maxResults)), MAX_SEARCH_RESULTS);
}

export interface CompactSearchEvent {
  id: string;
  summary: string;
  start: string;
  end: string;
}

function formatEventEndpoint(endpoint?: calendar_v3.Schema$EventDateTime, fallbackTz?: string): string {
  if (!endpoint) return '';
  if (endpoint.dateTime) {
    const tz = endpoint.timeZone || fallbackTz;
    if (tz) {
      const d = new Date(endpoint.dateTime);
      if (!isNaN(d.getTime())) {
        return formatLocalWallTime(d, tz, false);
      }
    }
    return endpoint.dateTime;
  }
  return endpoint.date || '';
}

export function compactSearchEvent(
  event: calendar_v3.Schema$Event,
  timeZone?: string
): CompactSearchEvent {
  return {
    id: event.id || '',
    summary: event.summary || '',
    start: formatEventEndpoint(event.start, timeZone),
    end: formatEventEndpoint(event.end, timeZone)
  };
}

interface SearchEventsArgs {
  query: string;
  calendarId?: string | string[];
  timeMin?: string;
  timeMax?: string;
  timeZone?: string;
  maxResults?: number;
}

export class SearchEventsHandler extends BaseToolHandler {
    async runTool(args: SearchEventsArgs): Promise<CallToolResult> {
        const client = await this.getClient();
        const rawCalendarId = Array.isArray(args.calendarId)
            ? (args.calendarId[0] || 'primary')
            : (args.calendarId || 'primary');
        const calendarId = await this.resolveCalendarId(client, rawCalendarId);
        const calendar = this.getCalendar(client);
        const maxResults = clampSearchMaxResults(args.maxResults);

        try {
            const { timeMin, timeMax } = await this.normalizeTimeRange(args.timeMin, args.timeMax, args.timeZone);

            const response = await calendar.events.list({
                calendarId,
                q: args.query,
                timeMin,
                timeMax,
                maxResults,
                singleEvents: true,
                orderBy: 'startTime',
                fields: 'timeZone,items(id,summary,start,end)'
            });

            const items = response.data.items || [];
            const resolvedTimeZone = args.timeZone || response.data.timeZone || undefined;

            return createStructuredResponse({
                status: "success",
                events: items.slice(0, maxResults).map((event) => compactSearchEvent(event, resolvedTimeZone))
            });
        } catch (error) {
            throw this.handleGoogleApiError(error);
        }
    }
}
