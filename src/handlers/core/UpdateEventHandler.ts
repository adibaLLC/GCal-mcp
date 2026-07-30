import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { BaseToolHandler } from "./BaseToolHandler.js";
import { createStructuredResponse } from "../../utils/response-builder.js";
import { convertGoogleEventToStructured } from "../../types/structured-responses.js";

import { UpdateEventInput } from "../../tools/registry.js";

export class UpdateEventHandler extends BaseToolHandler {
    async runTool(args: UpdateEventInput): Promise<CallToolResult> {
        const client = await this.getClient();
        const calendarId = await this.resolveCalendarId(client, args.calendarId || 'primary');
        const calendar = this.getCalendar(client);
        const defaultTimezone = args.timeZone || await this.getCalendarTimezone(client, calendarId);
        
        try {
            // First get the existing event to preserve fields not being updated
            const existingEvent = await calendar.events.get({ calendarId, eventId: args.eventId });
            
            const event: any = {
                ...existingEvent.data,
                sequence: (existingEvent.data.sequence || 0) + 1
            };

            if (args.summary !== undefined) event.summary = args.summary;
            if (args.description !== undefined) event.description = args.description;
            if (args.location !== undefined) event.location = args.location;
            if (args.colorId !== undefined) event.colorId = args.colorId;
            if (args.visibility !== undefined) event.visibility = args.visibility;
            if (args.transparency !== undefined) event.transparency = args.transparency;
            if (args.reminders !== undefined) event.reminders = args.reminders;
            if (args.recurrence !== undefined) event.recurrence = args.recurrence;

            if (args.start !== undefined) event.start = this.parseTimeInput(args.start, defaultTimezone);
            if (args.end !== undefined) event.end = this.parseTimeInput(args.end, defaultTimezone);

            if (args.attendees !== undefined) {
                event.attendees = args.attendees;
            }

            const response = await calendar.events.update({
                calendarId,
                eventId: args.eventId,
                requestBody: event,
                ...(args.sendUpdates && { sendUpdates: args.sendUpdates })
            });

            return createStructuredResponse({
                success: true,
                event: convertGoogleEventToStructured(response.data, calendarId, 'default')
            });
        } catch (error) {
            throw this.handleGoogleApiError(error);
        }
    }
}
