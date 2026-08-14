import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { JwtRolesGuard } from './auth/jwt-roles.guard';
import { Roles } from './auth/roles.decorator';
import {
  CreateStoryDto,
  PutBusinessSchedulesDto,
  UpdateStoryDto,
} from './dto/story.dto';

type AuthenticatedUser = {
  sub: string | number;
  role?: string;
  roles?: string[];
  businessId?: string | number;
  businessIds?: Array<string | number>;
};

type AuthenticatedRequest = { user: AuthenticatedUser };

@Controller()
export class StoriesController {
  constructor(
    @Inject('BUSINESS_SERVICE') private readonly business: ClientProxy,
  ) {}

  @Get('stories')
  publicList(@Query() query: Record<string, unknown>) {
    return this.rpc('stories_public_list', { query });
  }

  @Get('stories/:id')
  publicDetail(@Param('id') id: string) {
    return this.rpc('stories_public_detail', { id });
  }

  @Get('partner/stories')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  partnerList(
    @Req() request: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.rpc('stories_partner_list', {
      actor: this.actor(request.user),
      query,
    });
  }

  @Post('partner/stories')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  create(@Req() request: AuthenticatedRequest, @Body() input: CreateStoryDto) {
    return this.rpc('stories_partner_create', {
      actor: this.actor(request.user),
      input,
    });
  }

  @Get('partner/stories/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  partnerDetail(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.rpc('stories_partner_detail', {
      actor: this.actor(request.user),
      id,
    });
  }

  @Patch('partner/stories/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  update(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: UpdateStoryDto,
  ) {
    return this.rpc('stories_partner_update', {
      actor: this.actor(request.user),
      id,
      input,
    });
  }

  @Post('partner/stories/:id/publish')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  publish(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.action(request.user, id, 'stories_partner_publish');
  }

  @Post('partner/stories/:id/pause')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  pause(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.action(request.user, id, 'stories_partner_pause');
  }

  @Post('partner/stories/:id/end')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  end(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.action(request.user, id, 'stories_partner_end');
  }

  @Get('partner/businesses/:businessId/schedules')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  schedules(
    @Req() request: AuthenticatedRequest,
    @Param('businessId') businessId: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.rpc('business_schedules_partner_get', {
      actor: this.actor(request.user),
      businessId,
      query,
    });
  }

  @Put('partner/businesses/:businessId/schedules')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  putSchedules(
    @Req() request: AuthenticatedRequest,
    @Param('businessId') businessId: string,
    @Body() input: PutBusinessSchedulesDto,
  ) {
    return this.rpc('business_schedules_partner_put', {
      actor: this.actor(request.user),
      businessId,
      input,
    });
  }

  private action(user: AuthenticatedUser, id: string, cmd: string) {
    return this.rpc(cmd, { actor: this.actor(user), id });
  }

  private actor(user: AuthenticatedUser) {
    return {
      actorId: String(user.sub),
      businessIds: [
        ...new Set(
          [
            user.businessId,
            ...(Array.isArray(user.businessIds) ? user.businessIds : []),
          ]
            .filter(Boolean)
            .map(String),
        ),
      ],
      isAdmin: this.hasRole(user, 'admin'),
    };
  }

  private hasRole(user: AuthenticatedUser, role: string) {
    return (user.roles ?? [user.role]).includes(role);
  }

  private rpc(cmd: string, payload: Record<string, unknown>) {
    return firstValueFrom(
      this.business.send<unknown, Record<string, unknown>>({ cmd }, payload),
    );
  }
}
