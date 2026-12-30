import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { User } from '../users/user.entity.js';
import { AuthService } from './auth.service.js';
import { readSessionCookie } from './session-cookie.js';

type AuthedRequest = Request & { user?: User };

const IS_PUBLIC = 'zill:public';
/** Marks a route that needs no session. Every other route does. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

const IS_UPLOAD = 'zill:upload';
/** The header an upload must carry: a form another site posts can't set one. */
export const UPLOAD_HEADER = 'x-zill-upload';
/**
 * Marks a route that takes a file (Nayaka fork: a database upload) as
 * multipart/form-data, with UPLOAD_HEADER set. Every other body must be JSON.
 */
export const Upload = () => SetMetadata(IS_UPLOAD, true);

/** The logged-in user, set by AuthGuard. */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<AuthedRequest>().user,
);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
        ctx.getHandler(),
        ctx.getClass(),
      ])
    )
      return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = readSessionCookie(req.headers.cookie);
    const user = token ? await this.auth.userForToken(token) : null;
    if (!user) throw new UnauthorizedException('Log in first');
    req.user = user;
    return true;
  }
}

/**
 * Requests with a body must be JSON. With SameSite=Lax cookies, this stops
 * other sites from posting forms on a logged-in user's behalf. A route marked
 * Upload takes multipart/form-data too, only with UPLOAD_HEADER, which a
 * cross-site form cannot send.
 */
@Injectable()
export class JsonOnlyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const hasBody =
      Number(req.headers['content-length'] ?? 0) > 0 ||
      req.headers['transfer-encoding'] !== undefined;
    if (!hasBody || req.is('application/json')) return true;
    const upload = this.reflector.getAllAndOverride<boolean>(IS_UPLOAD, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (
      upload &&
      req.is('multipart/form-data') &&
      req.headers[UPLOAD_HEADER] === '1'
    )
      return true;
    throw new UnsupportedMediaTypeException(
      upload
        ? `Send multipart/form-data with the header ${UPLOAD_HEADER}: 1`
        : 'Send JSON: Content-Type must be application/json',
    );
  }
}
