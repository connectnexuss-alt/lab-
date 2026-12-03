export interface CalendarEventTime {
    dateTime: string | null;
    date: string | null;
    timeZone: string | null;
  }
  
  export interface CalendarAttendee {
    email: string | null;
    displayName: string | null;
    responseStatus: string | null;
  }
  
  export interface CalendarEventSummary {
    id: string | null;
    summary: string | null;
    description: string | null;
    location: string | null;
    status: string | null;
    start: CalendarEventTime;
    end: CalendarEventTime;
    attendees: CalendarAttendee[];
    htmlLink: string | null;
    created: string | null;
    updated: string | null;
  }
  
  export interface BusyInterval {
    start: string | null;
    end: string | null;
  }
  
  export interface CalendarFreeBusy {
    calendarId: string;
    busy: BusyInterval[];
    errorReasons: string[];
  }
  
  export interface CheckFreeBusyResult {
    timeMin: string | null;
    timeMax: string | null;
    calendars: CalendarFreeBusy[];
  }
  
  export interface Page<T> {
    items: T[];
    nextPageToken: string | null;
    count: number;
  }
  
  export interface ListEventsInput {
    calendarId?: string;
    timeMin?: string;
    timeMax?: string;
    maxResults?: number;
    pageToken?: string;
    query?: string;
    singleEvents?: boolean;
  }
  
  export interface GetEventInput {
    calendarId?: string;
    eventId: string;
  }
  
  export interface CheckFreeBusyInput {
    timeMin: string;
    timeMax: string;
    calendarIds?: string[];
    timeZone?: string;
  }
  
  export interface CreateEventInput {
    calendarId?: string;
    summary: string;
    description?: string;
    location?: string;
    startDateTime: string;
    endDateTime: string;
    timeZone?: string;
    attendeeEmails?: string[];
  }
  
  export interface UpdateEventInput {
    calendarId?: string;
    eventId: string;
    summary?: string;
    description?: string;
    location?: string;
    startDateTime?: string;
    endDateTime?: string;
    timeZone?: string;
  }
  
  export interface DeleteEventInput {
    calendarId?: string;
    eventId: string;
    sendUpdates?: string;
  }
  