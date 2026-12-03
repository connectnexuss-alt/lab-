export interface CalendlyUser {
    uuid: string | null;
    name: string | null;
    email: string | null;
    timezone: string | null;
    schedulingUrl: string | null;
    organizationUuid: string | null;
  }
  
  export interface CalendlyEventType {
    uuid: string | null;
    name: string | null;
    slug: string | null;
    active: boolean;
    kind: string | null;
    durationMinutes: number | null;
    schedulingUrl: string | null;
  }
  
  export interface CalendlyScheduledEvent {
    uuid: string | null;
    name: string | null;
    status: string | null;
    startTime: string | null;
    endTime: string | null;
    eventTypeUuid: string | null;
    locationType: string | null;
    activeInvitees: number | null;
    inviteesLimit: number | null;
    createdAt: string | null;
  }
  
  export interface CalendlyInvitee {
    uuid: string | null;
    name: string | null;
    email: string | null;
    status: string | null;
    timezone: string | null;
    createdAt: string | null;
    cancelReason: string | null;
  }
  
  export interface Page<T> {
    items: T[];
    nextPageToken: string | null;
    count: number;
  }
  
  export interface ListEventTypesInput {
    count?: number;
    pageToken?: string;
    active?: boolean;
  }
  
  export interface ListScheduledEventsInput {
    count?: number;
    pageToken?: string;
    status?: string;
    minStartTime?: string;
    maxStartTime?: string;
  }
  
  export interface EventIdInput {
    eventId: string;
  }
  
  export interface ListInviteesInput extends EventIdInput {
    count?: number;
    pageToken?: string;
    status?: string;
  }
  
  export interface CancelEventInput extends EventIdInput {
    reason?: string;
  }