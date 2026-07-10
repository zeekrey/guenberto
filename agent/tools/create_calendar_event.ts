import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";

import { createCalendarEvent } from "../lib/icloud-caldav.js";

export default defineTool({
  description:
    "Create a new event in the user's iCloud Calendar. Use only after checking the calendar for conflicts and confirming the intended event details with the user.",
  inputSchema: z.object({
    title: z.string().min(1).describe("Event title."),
    startsAt: z.string().describe("ISO 8601 event start date/time."),
    endsAt: z.string().describe("ISO 8601 event end date/time. Must be after startsAt."),
    timezone: z.string().optional().describe("IANA timezone for the event, for example Europe/Berlin. Defaults to ICLOUD_CALENDAR_TIMEZONE or UTC."),
    calendarName: z.string().optional().describe("Optional iCloud calendar display name. Defaults to ICLOUD_CALENDAR_NAME or the first calendar."),
    location: z.string().optional().describe("Optional event location."),
    description: z.string().optional().describe("Optional event notes/description."),
  }),
  approval: always(),
  async execute(input) {
    return {
      event: await createCalendarEvent(input),
    };
  },
});
