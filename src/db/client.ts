import { MongoClient, type Db, type Collection } from 'mongodb';
import { config } from '../config/index.js';
import { createLogger } from '../util/logger.js';
import type {
  NotificationDocument,
  StreamCheckpoint,
  SubscriptionDocument,
  TeamDocument,
  UserDocument,
} from '../domain/types.js';

const log = createLogger('mongo');

export const COLLECTIONS = {
  users: 'users',
  teams: 'teams',
  subscriptions: 'subscriptions',
  notifications: 'notifications',
  checkpoints: 'stream_checkpoints',
} as const;

export interface Repositories {
  db: Db;
  users: Collection<UserDocument>;
  teams: Collection<TeamDocument>;
  subscriptions: Collection<SubscriptionDocument>;
  notifications: Collection<NotificationDocument>;
  checkpoints: Collection<StreamCheckpoint>;
}

let client: MongoClient | null = null;
let repositories: Repositories | null = null;

export async function connect(uri = config.MONGODB_URI, dbName = config.MONGODB_DB): Promise<Repositories> {
  if (repositories) return repositories;

  client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 15_000,
    retryWrites: true,
    retryReads: true,
    maxPoolSize: 20,
  });
  await client.connect();

  const hello = await client.db('admin').command({ hello: 1 });
  if (!hello.setName && !hello.msg) {
    throw new Error(
      'Connected deployment is a standalone server. Change streams require a replica set or a sharded cluster.',
    );
  }

  const db = client.db(dbName);
  repositories = {
    db,
    users: db.collection<UserDocument>(COLLECTIONS.users),
    teams: db.collection<TeamDocument>(COLLECTIONS.teams),
    subscriptions: db.collection<SubscriptionDocument>(COLLECTIONS.subscriptions),
    notifications: db.collection<NotificationDocument>(COLLECTIONS.notifications),
    checkpoints: db.collection<StreamCheckpoint>(COLLECTIONS.checkpoints),
  };

  log.info('connected', { database: dbName, topology: hello.setName ?? hello.msg });
  return repositories;
}

export function getRepositories(): Repositories {
  if (!repositories) throw new Error('Database not connected. Call connect() first.');
  return repositories;
}

export async function disconnect(): Promise<void> {
  await client?.close();
  client = null;
  repositories = null;
}
