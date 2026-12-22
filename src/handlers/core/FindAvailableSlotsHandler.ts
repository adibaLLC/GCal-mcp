import { CallToolResult, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { BaseToolHandler } from "./BaseToolHandler.js";
import { createStructuredResponse } from "../../utils/response-builder.js";
import { authContext, resolveBaserowProfile } from "../../context.js";
import { convertToRFC3339, formatLocalWallTime } from "../../utils/datetime.js";

// ponytail: 24-slot ceiling via even sampling (keeps first, last, closest to target_time).
// Upgrade to window-filtered query param (morning/afternoon) only if users miss specific times.
export const MAX_SLOTS = 24;

export function sampleAvailableSlots(slots: Date[], targetMs: number, maxSlots = MAX_SLOTS): Date[] {
  if (slots.length <= maxSlots) return slots;

  let closestIdx = 0;
  let closestDiff = Math.abs(slots[0].getTime() - targetMs);
  for (let i = 1; i < slots.length; i++) {
    const diff = Math.abs(slots[i].getTime() - targetMs);
    if (diff < closestDiff) {
      closestDiff = diff;
      closestIdx = i;
    }
  }

  const indices = new Set<number>();
  for (let i = 0; i < maxSlots; i++) {
    indices.add(Math.round((i * (slots.length - 1)) / (maxSlots - 1)));
  }

  if (!indices.has(closestIdx)) {
    if (indices.size < maxSlots) {
      indices.add(closestIdx);
    } else {
      let replaceIdx = -1;
      let replaceDist = Infinity;
      for (const idx of indices) {
        if (idx === 0 || idx === slots.length - 1) continue;
        const dist = Math.abs(idx - closestIdx);
        if (dist < replaceDist) {
          replaceDist = dist;
          replaceIdx = idx;
        }
      }
      if (replaceIdx !== -1) {
        indices.delete(replaceIdx);
        indices.add(closestIdx);
      }
    }
  }

  return Array.from(indices).sort((a, b) => a - b).map((i) => slots[i]);
}

interface FindAvailableSlotsArgs {
  target_time: string;
  dentist_id: string | number;
  treatment_id?: number;
  duration_minutes?: number;
  buffer_minutes?: number;
  search_days?: number;
}

export class FindAvailableSlotsHandler extends BaseToolHandler {
    
    private async fetchFromBaserow(url: string, apiToken: string) {
        if (!apiToken) throw new Error('BASEROW_DATABASE_TOKEN must be set');
        
        const response = await fetch(url, {
            method: 'GET',
            headers: {
                'Authorization': `Token ${apiToken}`,
                'Content-Type': 'application/json'
            }
        });
        if (!response.ok) {
            throw new Error(`Baserow API error: ${response.status} ${response.statusText}`);
        }
        return await response.json();
    }

    private getLocalTimeInTimezone(date: Date, timeZone: string): string {
        const options: Intl.DateTimeFormatOptions = {
            timeZone,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        };
        return new Intl.DateTimeFormat('sv-SE', options).format(date);
    }

    async runTool(args: FindAvailableSlotsArgs): Promise<CallToolResult> {
        const { target_time, dentist_id, treatment_id, duration_minutes, buffer_minutes = 0, search_days = 30 } = args;

        const baseUrl = (process.env.BASEROW_URL || 'https://api.baserow.io').replace(/\/$/, '');
        const profile = authContext.getStore()?.profile ?? resolveBaserowProfile('dent');
        const apiToken = profile.baserowToken;

        // 1. Fetch Calendar / Dentist row
        const rowUrl = `${baseUrl}/api/database/rows/table/${profile.tableId}/${dentist_id}/?user_field_names=true`;
        let rowData;
        try {
            rowData = await this.fetchFromBaserow(rowUrl, apiToken) as any;
        } catch (e: any) {
            throw new McpError(ErrorCode.InvalidParams, `Calendar/Dentist not found: ${e.message}`);
        }

        const parentLink = rowData[profile.parentLinkField];
        if (!parentLink || parentLink.length === 0) {
            throw new McpError(ErrorCode.InvalidParams, `Row does not have an associated ${profile.parentLinkField}`);
        }
        const parentId = parentLink[0].id;

        // 2. Fetch Parent (Clinic 754 or Tenant 883)
        const parentUrl = `${baseUrl}/api/database/rows/table/${profile.parentTableId}/${parentId}/?user_field_names=true`;
        const parentData = await this.fetchFromBaserow(parentUrl, apiToken) as any;

        // The exact Google Calendar ID to check
        let calendarIdToCheck = rowData['GCal-mcp_Calendar_ID'] || rowData['Calendar_ID'];
        if (!calendarIdToCheck) {
            calendarIdToCheck = parentData['Default_Calendar_ID'];
            if (!calendarIdToCheck) {
                throw new McpError(ErrorCode.InvalidParams, `No Calendar ID found for ${profile.parentLinkField} or row`);
            }
        }

        const openingTime = rowData['Opening_Time'] || parentData['Opening_Time']; // e.g. "09:00:00"
        const closingTime = rowData['Closing_Time'] || parentData['Closing_Time']; // e.g. "18:00:00"
        const rawSlotDuration = rowData['Slot_Duration'] ?? parentData['Slot_Duration'];
        let slotDuration = rawSlotDuration ? parseInt(rawSlotDuration, 10) : 30;
        const timeZoneObj = parentData['Timezone'];
        const timeZone = timeZoneObj?.value || (typeof timeZoneObj === 'string' ? timeZoneObj : '') || 'America/Sao_Paulo';

        // 3. Fetch Service / Treatment if provided
        let overrideDuration = null;
        if (treatment_id) {
            const serviceUrl = `${baseUrl}/api/database/rows/table/${profile.servicesTableId}/${treatment_id}/?user_field_names=true`;
            try {
                const serviceData = await this.fetchFromBaserow(serviceUrl, apiToken) as any;
                if (serviceData['Override_Duration']) {
                    overrideDuration = parseInt(serviceData['Override_Duration'], 10);
                }
            } catch (e) {
                // Ignore service fetch error and fallback
            }
        }

        // Final calculated duration
        const duration = duration_minutes ?? overrideDuration ?? slotDuration;
        
        // Setup Search Windows
        const targetDate = new Date(target_time);
        if (isNaN(targetDate.getTime())) {
            throw new McpError(ErrorCode.InvalidParams, `Invalid target_time format`);
        }

        // PONYTAIL: Start scanning from the beginning of the requested day to avoid missing earlier slots,
        // but never scan in the past (clamp to Date.now()).
        const startOfTargetDay = new Date(targetDate);
        startOfTargetDay.setHours(0, 0, 0, 0);
        const now = new Date();
        const windowStart = new Date(Math.max(startOfTargetDay.getTime(), now.getTime()));
        const windowEnd = new Date(windowStart.getTime() + search_days * 24 * 60 * 60 * 1000);

        const client = await this.getClient();
        const calendar = this.getCalendar(client);

        // Fetch freebusy
        const fbResponse = await calendar.freebusy.query({
            requestBody: {
                timeMin: windowStart.toISOString(),
                timeMax: windowEnd.toISOString(),
                timeZone: timeZone,
                items: [{ id: calendarIdToCheck }]
            }
        });

        const calendars = fbResponse.data.calendars;
        const busyBlocks = calendars && calendars[calendarIdToCheck] ? (calendars[calendarIdToCheck].busy || []) : [];

        // Convert busy blocks to easily comparible timestamps
        const busyRanges = busyBlocks.map(b => ({
            start: new Date(b.start!).getTime(),
            end: new Date(b.end!).getTime()
        }));

        // Parse Opening and Closing Time to HH:mm string format for easy string comparison
        const parseHHmm = (t: string) => t ? t.substring(0, 5) : null;
        const openStr = parseHHmm(openingTime) || "08:00";
        const closeStr = parseHHmm(closingTime) || "18:00";

        // Generate possible slots
        const slotIncrementMs = 15 * 60 * 1000;
        const slots: Date[] = [];
        
        const nowMs = Date.now();
        const totalNeededMs = (duration + buffer_minutes) * 60 * 1000;

        let currentTimeMs = windowStart.getTime();
        // Round to nearest 15 mins for neatness
        currentTimeMs = Math.ceil(currentTimeMs / slotIncrementMs) * slotIncrementMs;

        const availableDays = new Set<string>();

        while (currentTimeMs + totalNeededMs <= windowEnd.getTime()) {
            const slotStart = new Date(currentTimeMs);
            const slotEnd = new Date(currentTimeMs + duration * 60 * 1000); // the event end
            const slotEndWithBuffer = new Date(currentTimeMs + totalNeededMs);

            // 1. Must be in the future
            if (currentTimeMs <= nowMs) {
                currentTimeMs += slotIncrementMs;
                continue;
            }

            // 2. Must be completely within working hours
            const startHHmm = this.getLocalTimeInTimezone(slotStart, timeZone);
            const endHHmm = this.getLocalTimeInTimezone(slotEndWithBuffer, timeZone); // ensure buffer also finishes before close
            
            // To prevent overnight overlaps, check if slot falls onto the next day, etc.
            // By comparing HH:mm, if endHHmm < startHHmm, it definitely crossed midnight.
            if (endHHmm < startHHmm || startHHmm < openStr || endHHmm > closeStr) {
                currentTimeMs += slotIncrementMs;
                continue;
            }

            // 3. Must not overlap with busy blocks
            let hasConflict = false;
            for (const busy of busyRanges) {
                const maxStart = Math.max(currentTimeMs, busy.start);
                const minEnd = Math.min(slotEndWithBuffer.getTime(), busy.end);
                
                if (maxStart < minEnd) {
                    hasConflict = true;
                    break;
                }
            }

            if (!hasConflict) {
                const dayStr = slotStart.toISOString().split('T')[0];
                if (!availableDays.has(dayStr)) {
                    if (availableDays.size >= 2) {
                        break; // Stop if we're about to add a 3rd day of availability
                    }
                    availableDays.add(dayStr);
                }

                slots.push(slotStart);
            }

            currentTimeMs += slotIncrementMs;
        }

        const parsedTargetMs = new Date(convertToRFC3339(target_time, timeZone)).getTime();
        const targetMs = isNaN(parsedTargetMs) ? targetDate.getTime() : parsedTargetMs;
        const sampledSlots = sampleAvailableSlots(slots, targetMs, MAX_SLOTS);
        const availableSlots = sampledSlots.map((slot) => formatLocalWallTime(slot, timeZone, true));

        return createStructuredResponse({
            status: "success",
            timezone: timeZone,
            duration_used: duration,
            slots_found: slots.length,
            available_slots: availableSlots
        });
    }
}
