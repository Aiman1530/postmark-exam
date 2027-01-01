import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ExecutionContext,
  CanActivate,
} from "@nestjs/common";
import { compare, hashSync } from "bcryptjs";
import jwt from "jsonwebtoken";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  ACCESS_TOKEN_TTL_SEC,
  AUTH_AUDIENCE,
  AUTH_ISSUER,
  REFRESH_TOKEN_TTL_SEC,
  getJwtSecret,
} from "./config";
import { db, cache } from "./store";
import { SessionRecord } from "./entities";
import type { Role } from "./hearing";

const credentials = new Map<string, string>(
  ["clerk", "inspector", "judge"].map((role) => {
    const pass = process.env[role.toUpperCase() + "_PASSWORD"];
    if (process.env.DATABASE_URL && !pass) {
      throw new Error(`Configure ${role.toUpperCase()}_PASSWORD`);
    }
    return [role, hashSync(pass || `${role}-local`, 10)];
  }),
);

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function makeRefreshToken(sid: string): string {
  return `${sid}.${randomBytes(32).toString("hex")}`;
}

function sessionCacheKey(sid: string): string {
  return `postmark:session:${sid}`;
}

@Injectable()
export class AuthService {
  private signAccess(role: string, sid: string): string {
    return jwt.sign({ sid, role }, getJwtSecret(), {
      issuer: AUTH_ISSUER,
      audience: AUTH_AUDIENCE,
      subject: role,
      algorithm: "HS256",
      expiresIn: ACCESS_TOKEN_TTL_SEC,
    });
  }

  private async cacheSession(rec: SessionRecord) {
    if (cache?.isReady) {
      await cache
        .set(
          sessionCacheKey(rec.sid),
          JSON.stringify({ revoked: rec.revoked, role: rec.role }),
          { EX: Math.min(ACCESS_TOKEN_TTL_SEC, 120) },
        )
        .catch(() => null);
    }
  }

  async login(name: Role, password: string) {
    const storedHash = credentials.get(name);
    if (!storedHash || !(await compare(password, storedHash))) {
      throw new UnauthorizedException("Invalid credentials");
    }
    const sid = randomUUID();
    const refreshToken = makeRefreshToken(sid);
    const now = new Date();
    const exp = new Date(now.getTime() + REFRESH_TOKEN_TTL_SEC * 1000);
    const rec: SessionRecord = {
      sid,
      role: name,
      refreshHash: hashToken(refreshToken),
      generation: 0,
      revoked: false,
      expiresAt: exp.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    await db.getRepository(SessionRecord).insert(rec);
    await this.cacheSession(rec);
    return {
      role: name,
      sid,
      token: this.signAccess(name, sid),
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
    };
  }

  async refresh(refreshToken: string) {
    const dot = refreshToken.indexOf(".");
    if (dot <= 0) throw new UnauthorizedException("Malformed refresh token");
    const sid = refreshToken.slice(0, dot);
    const repo = db.getRepository(SessionRecord);
    const rec = await repo.findOneBy({ sid });
    if (!rec || rec.revoked) {
      throw new UnauthorizedException("Session revoked or expired");
    }
    if (new Date(rec.expiresAt).getTime() < Date.now()) {
      rec.revoked = true;
      rec.updatedAt = new Date().toISOString();
      await repo.save(rec);
      await this.cacheSession(rec);
      throw new UnauthorizedException("Refresh token expired");
    }

    const incomingHash = hashToken(refreshToken);
    if (incomingHash !== rec.refreshHash) {
      // Reuse detection: revoke entire session across replicas
      rec.revoked = true;
      rec.updatedAt = new Date().toISOString();
      await repo.save(rec);
      await this.cacheSession(rec);
      throw new UnauthorizedException(
        "Refresh token reuse detected; session revoked",
      );
    }

    const nextRefresh = makeRefreshToken(sid);
    rec.refreshHash = hashToken(nextRefresh);
    rec.generation += 1;
    rec.updatedAt = new Date().toISOString();
    await repo.save(rec);
    await this.cacheSession(rec);

    return {
      role: rec.role,
      sid,
      token: this.signAccess(rec.role, sid),
      refreshToken: nextRefresh,
      expiresIn: ACCESS_TOKEN_TTL_SEC,
    };
  }

  async logout(sid: string) {
    const repo = db.getRepository(SessionRecord);
    const rec = await repo.findOneBy({ sid });
    if (rec && !rec.revoked) {
      rec.revoked = true;
      rec.updatedAt = new Date().toISOString();
      await repo.save(rec);
      await this.cacheSession(rec);
    }
    return { ok: true, sid };
  }

  async isSessionActive(sid: string): Promise<boolean> {
    if (cache?.isReady) {
      const hit = await cache.get(sessionCacheKey(sid)).catch(() => null);
      if (hit) {
        try {
          const parsed = JSON.parse(hit) as { revoked: boolean };
          return !parsed.revoked;
        } catch {
          // fall through to DB
        }
      }
    }
    const rec = await db.getRepository(SessionRecord).findOneBy({ sid });
    if (!rec) return false;
    await this.cacheSession(rec);
    return !rec.revoked && new Date(rec.expiresAt).getTime() >= Date.now();
  }
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const header = String(req.headers.authorization || "");
    const match = /^Bearer\s+(.+)$/.exec(header);
    const queryToken =
      req.method === "GET" &&
      req.path?.endsWith("/feed") &&
      typeof req.query?.token === "string"
        ? req.query.token
        : "";
    const token = match ? match[1] : queryToken;
    if (!token) throw new UnauthorizedException("Missing bearer token");

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, getJwtSecret(), {
        issuer: AUTH_ISSUER,
        audience: AUTH_AUDIENCE,
        algorithms: ["HS256"],
      }) as jwt.JwtPayload;
    } catch {
      throw new UnauthorizedException("Invalid or expired token");
    }

    if (typeof payload.sub !== "string" || typeof payload.sid !== "string") {
      throw new UnauthorizedException("Invalid session claims");
    }
    const active = await this.authService.isSessionActive(payload.sid);
    if (!active) throw new UnauthorizedException("Session signed out");

    req.actor = payload.sub;
    req.sid = payload.sid;

    if (req.params.id && !/^[a-z0-9-]{1,40}$/.test(req.params.id)) {
      throw new BadRequestException(
        "Invalid hearing ID (use 1–40 lowercase letters, digits, or hyphens).",
      );
    }
    return true;
  }
}
