import { defineTool } from "eve/tools";
import { z } from "zod";

import { listCalendars } from "../lib/icloud-caldav.js";

export default defineTool({
  description: "List all discovered iCloud calendars by display name. Use this when the user asks which calendars are available or wants to choose a target calendar.",
  inputSchema: z.object({}),
  async execute() {
    return {
      calendars: (await listCalendars()).map((calendar) => ({ name: calendar.displayName })),
    };
  },
});
