import { defineTool } from "eve/tools";
import { z } from "zod";

import { listCalendarEvents, listCalendarEventsAcrossCalendars } from "../lib/icloud-caldav.js";

export default defineTool({
  description:
    "List events from one or all of the user's iCloud calendars in a time range. Use this before answering schedule, availability, planning, or calendar-maintenance questions.",
  inputSchema: z.object({
    startsAfter: z.string().describe("Inclusive ISO 8601 start of the search window, for example 2026-07-04T00:00:00Z."),
    endsBefore: z.string().describe("Exclusive ISO 8601 end of the search window, for example 2026-07-05T00:00:00Z."),
    calendarName: z.string().optional().describe("Optional iCloud calendar display name. Defaults to ICLOUD_CALENDAR_NAME or the first calendar unless allCalendars is true."),
    allCalendars: z.boolean().default(true).describe("When true, check every discovered iCloud calendar and include calendarName on each event."),
    limit: z.number().int().min(1).max(200).default(100).describe("Maximum number of events to return."),
  }),
  async execute(input) {
    if (input.allCalendars) {
      return await listCalendarEventsAcrossCalendars(input);
    }

    const events = await listCalendarEvents(input);
    return {
      calendars: events.length > 0 ? [...new Set(events.map((event) => event.calendarName))] : [input.calendarName ?? "default"],
      events,
    };
  },
});
