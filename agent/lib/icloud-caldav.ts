export type CalendarEvent = {
  uid: string;
  href: string;
  calendarName: string;
  summary: string;
  description?: string;
  location?: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  status?: string;
};

export type CreateCalendarEventInput = {
  calendarName?: string;
  title: string;
  startsAt: string;
  endsAt: string;
  timezone?: string;
  location?: string;
  description?: string;
};

const DEFAULT_CALDAV_BASE_URL = "https://caldav.icloud.com";

type CalendarResource = {
  href: string;
  displayName: string;
  supportedComponents: string[];
};

function getCredentials() {
  const username = process.env.ICLOUD_CALDAV_USERNAME ?? process.env.ICLOUD_USERNAME;
  const password = process.env.ICLOUD_CALDAV_APP_PASSWORD ?? process.env.ICLOUD_APP_PASSWORD;
  const baseUrl = process.env.ICLOUD_CALDAV_BASE_URL ?? DEFAULT_CALDAV_BASE_URL;

  if (!username || !password) {
    throw new Error(
      "iCloud Calendar is not configured. Set ICLOUD_CALDAV_USERNAME and ICLOUD_CALDAV_APP_PASSWORD to an Apple ID and app-specific password.",
    );
  }

  return { username, password, baseUrl };
}

function authHeader(username: string, password: string) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

function absolutizeUrl(baseUrl: string, href: string) {
  return new URL(href, baseUrl).toString();
}

function xmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function unescapeXml(value: string) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function matchFirst(text: string, regex: RegExp) {
  const match = regex.exec(text);
  return match?.[1] ? unescapeXml(match[1].trim()) : undefined;
}

const XML_NAME_PREFIX = String.raw`(?:[A-Za-z_][\w.-]*:)?`;

function xmlOpenTag(localName: string) {
  return `<${XML_NAME_PREFIX}${localName}\\b[^>]*>`;
}

function xmlCloseTag(localName: string) {
  return `<\\/${XML_NAME_PREFIX}${localName}\\s*>`;
}

function xmlElementRegex(localName: string, flags = "i") {
  return new RegExp(`${xmlOpenTag(localName)}([\\s\\S]*?)${xmlCloseTag(localName)}`, flags);
}

function matchElementText(text: string, localName: string) {
  return matchFirst(text, xmlElementRegex(localName));
}

function matchNestedElementText(text: string, outerLocalName: string, innerLocalName: string) {
  const outer = matchElementText(text, outerLocalName);
  return outer ? matchElementText(outer, innerLocalName) : undefined;
}

function hasElement(text: string, localName: string) {
  return new RegExp(`<${XML_NAME_PREFIX}${localName}\\b[^>]*(?:/>|>)`, "i").test(text);
}

function parseResponses(xml: string) {
  return [...xml.matchAll(new RegExp(`${xmlOpenTag("response")}[\\s\\S]*?${xmlCloseTag("response")}`, "gi"))].map((match) => match[0]);
}

async function caldavFetch(url: string, init: RequestInit = {}) {
  const { username, password } = getCredentials();
  const headers = new Headers(init.headers);
  headers.set("Authorization", authHeader(username, password));
  headers.set("User-Agent", "eve-icloud-calendar-agent/1.0");

  const response = await fetch(url, { ...init, headers });
  if (response.status === 401 || response.status === 403) {
    throw new Error("iCloud Calendar rejected the configured credentials. Use an Apple app-specific password for CalDAV access.");
  }
  return response;
}

async function propfind(url: string, body: string, depth = "0") {
  const response = await caldavFetch(url, {
    method: "PROPFIND",
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      Depth: depth,
    },
    body,
  });

  if (!response.ok && response.status !== 207) {
    throw new Error(`CalDAV PROPFIND failed with ${response.status}: ${await response.text()}`);
  }

  return response.text();
}

async function report(url: string, body: string) {
  const response = await caldavFetch(url, {
    method: "REPORT",
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      Depth: "1",
    },
    body,
  });

  if (!response.ok && response.status !== 207) {
    throw new Error(`CalDAV REPORT failed with ${response.status}: ${await response.text()}`);
  }

  return response.text();
}

async function discoverCalendarHome() {
  const { baseUrl } = getCredentials();
  const principalXml = await propfind(
    `${baseUrl}/.well-known/caldav`,
    `<?xml version="1.0" encoding="utf-8" ?>
<propfind xmlns="DAV:">
  <prop><current-user-principal /></prop>
</propfind>`,
  );
  const principalHref = matchNestedElementText(principalXml, "current-user-principal", "href");
  if (!principalHref) throw new Error("Could not discover the iCloud CalDAV principal URL.");

  const homeXml = await propfind(
    absolutizeUrl(baseUrl, principalHref),
    `<?xml version="1.0" encoding="utf-8" ?>
<propfind xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <prop><c:calendar-home-set /></prop>
</propfind>`,
  );
  const homeHref = matchNestedElementText(homeXml, "calendar-home-set", "href");
  if (!homeHref) throw new Error("Could not discover the iCloud calendar home URL.");

  return absolutizeUrl(baseUrl, homeHref);
}

function parseSupportedComponents(response: string) {
  return [
    ...new Set(
      [...response.matchAll(new RegExp(`<${XML_NAME_PREFIX}comp\\b[^>]*\\bname=["']([^"']+)["'][^>]*(?:/>|>)`, "gi"))]
        .map((match) => match[1]?.toUpperCase())
        .filter((name): name is string => Boolean(name)),
    ),
  ];
}

async function listCalendarResources(): Promise<CalendarResource[]> {
  const { baseUrl } = getCredentials();
  const homeUrl = await discoverCalendarHome();
  const calendarsXml = await propfind(
    homeUrl,
    `<?xml version="1.0" encoding="utf-8" ?>
<propfind xmlns="DAV:" xmlns:cs="http://calendarserver.org/ns/" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <prop>
    <displayname />
    <resourcetype />
    <c:supported-calendar-component-set />
  </prop>
</propfind>`,
    "1",
  );

  return parseResponses(calendarsXml)
    .filter((response) => hasElement(response, "calendar"))
    .map((response) => ({
      href: absolutizeUrl(baseUrl, matchElementText(response, "href") ?? ""),
      displayName: matchElementText(response, "displayname") ?? "Calendar",
      supportedComponents: parseSupportedComponents(response),
    }))
    .filter((calendar) => calendar.href.length > 0);
}

export async function listCalendars(): Promise<CalendarResource[]> {
  return (await listCalendarResources()).filter(
    (calendar) => calendar.supportedComponents.length === 0 || calendar.supportedComponents.includes("VEVENT"),
  );
}

export async function resolveCalendar(calendarName?: string) {
  if (process.env.ICLOUD_CALENDAR_URL && !calendarName) {
    return { href: process.env.ICLOUD_CALENDAR_URL, displayName: process.env.ICLOUD_CALENDAR_NAME ?? "Configured calendar", supportedComponents: ["VEVENT"] };
  }

  const calendars = await listCalendars();
  const preferredName = calendarName ?? process.env.ICLOUD_CALENDAR_NAME;
  if (!preferredName) {
    const primary = calendars[0];
    if (!primary) throw new Error("No iCloud calendars were found.");
    return primary;
  }

  const calendar = calendars.find((item) => item.displayName.toLowerCase() === preferredName.toLowerCase());
  if (!calendar) {
    throw new Error(`Could not find iCloud calendar named "${preferredName}". Available calendars: ${calendars.map((item) => item.displayName).join(", ")}`);
  }
  return calendar;
}

function unfoldIcs(ics: string) {
  return ics.replace(/\r?\n[ \t]/g, "");
}

function parseIcsText(value: string) {
  return value.replace(/\\n/g, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

function getIcsValue(vevent: string, property: string) {
  const regex = new RegExp(`^${property}(?:;[^:]*)?:(.*)$`, "im");
  const match = regex.exec(vevent);
  return match?.[1] ? parseIcsText(match[1].trim()) : undefined;
}

function parseIcsDate(value: string | undefined) {
  if (!value) return undefined;
  if (/^\d{8}$/.test(value)) {
    return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  }

  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
  if (!match) return value;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${match[7]}`;
}

function parseEventsFromReport(xml: string, calendarName: string): CalendarEvent[] {
  return parseResponses(xml)
    .map((response): CalendarEvent | undefined => {
      const href = matchElementText(response, "href") ?? "";
      const calendarData = matchElementText(response, "calendar-data");
      if (!calendarData) return undefined;

      const ics = unfoldIcs(calendarData);
      const veventMatch = /BEGIN:VEVENT([\s\S]*?)END:VEVENT/i.exec(ics);
      if (!veventMatch) return undefined;
      const vevent = veventMatch[1] ?? "";
      const startsAt = parseIcsDate(getIcsValue(vevent, "DTSTART"));
      const endsAt = parseIcsDate(getIcsValue(vevent, "DTEND"));
      const uid = getIcsValue(vevent, "UID") ?? href;

      if (!startsAt || !endsAt) return undefined;

      return {
        uid,
        href,
        calendarName,
        summary: getIcsValue(vevent, "SUMMARY") ?? "(No title)",
        description: getIcsValue(vevent, "DESCRIPTION"),
        location: getIcsValue(vevent, "LOCATION"),
        startsAt,
        endsAt,
        allDay: /^\d{8}$/.test(getIcsValue(vevent, "DTSTART") ?? ""),
        status: getIcsValue(vevent, "STATUS"),
      };
    })
    .filter((event): event is CalendarEvent => Boolean(event));
}

function toCalDavUtc(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid ISO date/time: ${value}`);
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

async function queryCalendarEvents(calendar: CalendarResource, input: { startsAfter: string; endsBefore: string }) {
  const start = toCalDavUtc(input.startsAfter);
  const end = toCalDavUtc(input.endsBefore);
  const xml = await report(
    calendar.href,
    `<?xml version="1.0" encoding="utf-8" ?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag />
    <c:calendar-data />
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${start}" end="${end}" />
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`,
  );

  return parseEventsFromReport(xml, calendar.displayName);
}

export async function listCalendarEvents(input: { calendarName?: string; startsAfter: string; endsBefore: string; limit?: number }) {
  const calendar = await resolveCalendar(input.calendarName);
  return (await queryCalendarEvents(calendar, input))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, input.limit ?? 50);
}

export async function listCalendarEventsAcrossCalendars(input: { startsAfter: string; endsBefore: string; limit?: number }) {
  const calendars = await listCalendars();
  if (calendars.length === 0) throw new Error("No iCloud calendars were found.");

  const events = (await Promise.all(calendars.map((calendar) => queryCalendarEvents(calendar, input)))).flat();
  return {
    calendars: calendars.map((calendar) => calendar.displayName),
    events: events.sort((a, b) => a.startsAt.localeCompare(b.startsAt)).slice(0, input.limit ?? 200),
  };
}

function escapeIcsText(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function foldIcsLine(line: string) {
  const chunks: string[] = [];
  let rest = line;
  while (rest.length > 75) {
    chunks.push(rest.slice(0, 75));
    rest = ` ${rest.slice(75)}`;
  }
  chunks.push(rest);
  return chunks.join("\r\n");
}

function formatLocalIcsDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!match) return toCalDavUtc(value).replace(/Z$/, "");
  return `${match[1]}${match[2]}${match[3]}T${match[4]}${match[5]}${match[6] ?? "00"}`;
}

function buildIcs(input: CreateCalendarEventInput, uid: string) {
  const timezone = input.timezone ?? process.env.ICLOUD_CALENDAR_TIMEZONE ?? "UTC";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//eve//iCloud Calendar Agent//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${toCalDavUtc(new Date().toISOString())}`,
    `DTSTART;TZID=${timezone}:${formatLocalIcsDate(input.startsAt)}`,
    `DTEND;TZID=${timezone}:${formatLocalIcsDate(input.endsAt)}`,
    `SUMMARY:${escapeIcsText(input.title)}`,
  ];

  if (input.location) lines.push(`LOCATION:${escapeIcsText(input.location)}`);
  if (input.description) lines.push(`DESCRIPTION:${escapeIcsText(input.description)}`);

  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

export async function createCalendarEvent(input: CreateCalendarEventInput) {
  const startsAt = new Date(input.startsAt);
  const endsAt = new Date(input.endsAt);
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
    throw new Error("startsAt and endsAt must be ISO 8601 date/time strings.");
  }
  if (endsAt <= startsAt) throw new Error("endsAt must be after startsAt.");

  const calendar = await resolveCalendar(input.calendarName);
  const uid = `${crypto.randomUUID()}@eve-icloud-calendar-agent`;
  const eventUrl = new URL(`${uid}.ics`, calendar.href.endsWith("/") ? calendar.href : `${calendar.href}/`).toString();
  const response = await caldavFetch(eventUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "If-None-Match": "*",
    },
    body: buildIcs(input, uid),
  });

  if (!response.ok && response.status !== 201 && response.status !== 204) {
    throw new Error(`CalDAV event creation failed with ${response.status}: ${await response.text()}`);
  }

  return {
    uid,
    href: eventUrl,
    calendarName: calendar.displayName,
    title: input.title,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    timezone: input.timezone ?? process.env.ICLOUD_CALENDAR_TIMEZONE ?? "UTC",
  };
}
