import type { ObjectId } from 'mongodb';

export type Role = 'user' | 'admin';

export type ChangeOperation = 'insert' | 'update' | 'replace' | 'delete';

export interface UserDocument {
  _id: ObjectId;
  email: string;
  passwordHash: string;
  displayName: string;
  role: Role;
  createdAt: Date;
  lastSeenAt: Date | null;
}

export interface TeamStats {
  played: number;
  won: number;
  lost: number;
  points: number;
  netRunRate: number;
  position: number;
}

export interface SquadMember {
  name: string;
  role: string;
  country: string;
}

export interface TeamDocument {
  _id: ObjectId;
  code: string;
  name: string;
  shortName: string;
  city: string;
  homeGround: string;
  captain: string;
  coach: string;
  titles: number;
  accentColor: string;
  squad: SquadMember[];
  stats: TeamStats;
  updatedAt: Date;
}

export interface SubscriptionDocument {
  _id: ObjectId;
  userId: ObjectId;
  teamId: ObjectId;
  teamCode: string;
  /** Dotted field paths, or `*` for the whole document. */
  paths: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface FieldChange {
  path: string;
  before: unknown;
  after: unknown;
}

export interface NotificationDocument {
  _id: ObjectId;
  userId: ObjectId;
  /** Lexicographically sortable hybrid logical clock stamp; the replay cursor. */
  hlc: string;
  /** Change stream event identity, unique per source event. */
  eventId: string;
  teamId: ObjectId;
  teamCode: string;
  teamName: string;
  operation: ChangeOperation;
  /** Paths that actually changed on the document. */
  changedPaths: string[];
  /** Subset of the subscriber's own paths that the change overlapped. */
  matchedPaths: string[];
  changes: FieldChange[];
  /** When the watcher saw the source event; the origin for latency measurement. */
  detectedAt: Date;
  readAt: Date | null;
  createdAt: Date;
}

export interface StreamCheckpoint {
  _id: string;
  resumeToken: unknown;
  hlc: string;
  updatedAt: Date;
}

/** A change event after normalisation, before fan-out. */
export interface NormalizedChange {
  eventId: string;
  operation: ChangeOperation;
  teamId: ObjectId;
  teamCode: string;
  teamName: string;
  changedPaths: string[];
  changes: FieldChange[];
  occurredAt: Date;
  /** When the watcher received the event; the origin for latency measurement. */
  detectedAt: Date;
}

/** The payload pushed to a subscriber over the socket. */
export interface NotificationPayload {
  id: string;
  hlc: string;
  eventId: string;
  teamId: string;
  teamCode: string;
  teamName: string;
  operation: ChangeOperation;
  changedPaths: string[];
  matchedPaths: string[];
  changes: FieldChange[];
  detectedAt: string;
  readAt: string | null;
  createdAt: string;
}
