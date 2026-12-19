import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { ObjectId } from 'mongodb';
import { config } from '../config/index.js';
import type { Repositories } from '../db/client.js';
import type { Role, UserDocument } from '../domain/types.js';
import { conflict, unauthorized } from '../util/errors.js';

const SALT_ROUNDS = 10;

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
}

export interface TokenClaims {
  sub: string;
  email: string;
  role: Role;
  name: string;
}

export class AuthService {
  constructor(private readonly repos: Repositories) {}

  async register(input: {
    email: string;
    password: string;
    displayName: string;
    role?: Role;
  }): Promise<{ user: AuthenticatedUser; token: string }> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.repos.users.findOne({ email }, { projection: { _id: 1 } });
    if (existing) throw conflict('An account with that email already exists');

    const user: UserDocument = {
      _id: new ObjectId(),
      email,
      passwordHash: await bcrypt.hash(input.password, SALT_ROUNDS),
      displayName: input.displayName.trim(),
      role: input.role ?? 'user',
      createdAt: new Date(),
      lastSeenAt: null,
    };

    try {
      await this.repos.users.insertOne(user);
    } catch (error) {
      if (isDuplicateKey(error)) throw conflict('An account with that email already exists');
      throw error;
    }

    return { user: toPublicUser(user), token: this.issueToken(user) };
  }

  async login(email: string, password: string): Promise<{ user: AuthenticatedUser; token: string }> {
    const user = await this.repos.users.findOne({ email: email.trim().toLowerCase() });
    // Hash a throwaway value on a miss so response time does not reveal whether
    // the account exists.
    const matches = user
      ? await bcrypt.compare(password, user.passwordHash)
      : await bcrypt.compare(password, '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
    if (!user || !matches) throw unauthorized('Invalid email or password');

    await this.repos.users.updateOne({ _id: user._id }, { $set: { lastSeenAt: new Date() } });
    return { user: toPublicUser(user), token: this.issueToken(user) };
  }

  async findById(id: string): Promise<AuthenticatedUser | null> {
    if (!ObjectId.isValid(id)) return null;
    const user = await this.repos.users.findOne({ _id: new ObjectId(id) });
    return user ? toPublicUser(user) : null;
  }

  issueToken(user: UserDocument): string {
    const claims: TokenClaims = {
      sub: user._id.toHexString(),
      email: user.email,
      role: user.role,
      name: user.displayName,
    };
    return jwt.sign(claims, config.JWT_SECRET, { expiresIn: config.JWT_TTL } as jwt.SignOptions);
  }

  verifyToken(token: string): AuthenticatedUser {
    try {
      const claims = jwt.verify(token, config.JWT_SECRET) as TokenClaims;
      return { id: claims.sub, email: claims.email, displayName: claims.name, role: claims.role };
    } catch {
      throw unauthorized('Session expired or token invalid');
    }
  }
}

export function toPublicUser(user: UserDocument): AuthenticatedUser {
  return {
    id: user._id.toHexString(),
    email: user.email,
    displayName: user.displayName,
    role: user.role,
  };
}

function isDuplicateKey(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code: unknown }).code === 11000);
}
