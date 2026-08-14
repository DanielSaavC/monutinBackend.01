import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ROLES_KEY } from './roles.decorator';

@Injectable()
export class JwtRolesGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authorization = request.headers.authorization as string | undefined;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice(7)
      : null;
    if (!token)
      throw new UnauthorizedException('Authentication token required');

    try {
      request.user = await this.jwtService.verifyAsync(token);
    } catch {
      throw new UnauthorizedException(
        'Invalid or expired authentication token',
      );
    }

    this.assertTokenAudienceMatchesApp(request);

    const allowed = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!allowed?.length) return true;

    const userRoles: string[] = request.user.roles ?? [request.user.role];
    if (!allowed.some((role) => userRoles.includes(role))) {
      throw new ForbiddenException('Your role cannot perform this action');
    }
    return true;
  }

  private assertTokenAudienceMatchesApp(request: any) {
    const requestedApp = this.headerValue(request.headers['x-hamui-app-type']);
    if (!requestedApp) return;

    const audience = request.user.aud ?? request.user.appType;
    const tokenApps = Array.isArray(audience) ? audience : [audience];
    const hasMismatch =
      tokenApps.filter(Boolean).length > 0 &&
      !tokenApps.map(String).includes(String(requestedApp));

    if (hasMismatch) {
      throw new UnauthorizedException(
        'Invalid or expired authentication token',
      );
    }
  }

  private headerValue(value: unknown): string | null {
    if (Array.isArray(value)) return value[0] ? String(value[0]) : null;
    if (value === undefined || value === null) return null;
    const text = String(value).trim();
    return text.length === 0 ? null : text;
  }
}
