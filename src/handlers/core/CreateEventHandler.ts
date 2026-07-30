import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { BaseToolHandler } from "./BaseToolHandler.js";
import { createStructuredResponse } from "../../utils/response-builder.js";
import { convertGoogleEventToStructured } from "../../types/structured-responses.js";

import { CreateEventInput } from "../../tools/registry.js";

export class CreateEventHandler extends BaseToolHandler {
    async runTool(args: CreateEventInput): Promise<CallToolResult> {
        const client = await this.getClient();
        const calendarId = await this.resolveCalendarId(client, args.calendarId || 'primary');
        const calendar = this.getCalendar(client);
        const defaultTimezone = args.timeZone || await this.getCalendarTimezone(client, calendarId);
        
        try {
            const event: any = {
                summary: args.summary,
                description: args.description,
                location: args.location,
                start: this.parseTimeInput(args.start, defaultTimezone),
                end: this.parseTimeInput(args.end, defaultTimezone),
                attendees: args.attendees,
                recurrence: args.recurrence,
                colorId: args.colorId,
                visibility: args.visibility,
                transparency: args.transparency,
                reminders: args.reminders,
                conferenceData: args.conferenceData
            };

            const response = await calendar.events.insert({
                calendarId,
                requestBody: event,
                ...(args.sendUpdates && { sendUpdates: args.sendUpdates }),
                ...(args.conferenceData && { conferenceDataVersion: 1 })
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
