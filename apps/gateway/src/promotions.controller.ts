import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { JwtRolesGuard } from './auth/jwt-roles.guard';
import { Roles } from './auth/roles.decorator';
import {
  CreatePromotionDto,
  UpdatePromotionDto,
  ValidatePromotionDraftDto,
  ValidatePromotionsDto,
} from './dto/promotion.dto';

type AuthenticatedUser = {
  sub: string | number;
  role?: string;
  roles?: string[];
  businessId?: string | number;
  businessIds?: Array<string | number>;
};

type AuthenticatedRequest = { user: AuthenticatedUser };

@Controller()
export class PromotionsController {
  constructor(
    @Inject('BUSINESS_SERVICE') private readonly business: ClientProxy,
    @Inject('ORDERS_SERVICE') private readonly orders: ClientProxy,
  ) {}

  @Get('promotions')
  publicList(@Query() query: Record<string, unknown>) {
    return this.businessRpc('promotions_public_list', { query });
  }

  @Post('promotions/validate')
  @UseGuards(JwtRolesGuard)
  @Roles('user', 'admin')
  validateQuote(
    @Req() request: AuthenticatedRequest,
    @Body() input: ValidatePromotionsDto,
  ) {
    return firstValueFrom(
      this.orders.send(
        { cmd: 'quote_promotions' },
        {
          ...input,
          userId:
            this.hasRole(request.user, 'admin') && input.userId
              ? input.userId
              : String(request.user.sub),
        },
      ),
    );
  }

  @Get('promotions/:id')
  publicDetail(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.businessRpc('promotions_public_detail', { id, query });
  }

  @Get('partner/promotions')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  partnerList(
    @Req() request: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    return this.businessRpc('promotions_partner_list', {
      actor: this.actor(request.user),
      query,
    });
  }

  @Post('partner/promotions/validate')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  validateDraft(
    @Req() request: AuthenticatedRequest,
    @Body() input: ValidatePromotionDraftDto,
  ) {
    return this.businessRpc('promotions_partner_validate', {
      actor: this.actor(request.user),
      input,
    });
  }

  @Post('partner/promotions')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  create(
    @Req() request: AuthenticatedRequest,
    @Body() input: CreatePromotionDto,
  ) {
    return this.businessRpc('promotions_partner_create', {
      actor: this.actor(request.user),
      input,
    });
  }

  @Get('partner/promotions/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  partnerDetail(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.businessRpc('promotions_partner_detail', {
      actor: this.actor(request.user),
      id,
    });
  }

  @Patch('partner/promotions/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  update(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: UpdatePromotionDto,
  ) {
    return this.businessRpc('promotions_partner_update', {
      actor: this.actor(request.user),
      id,
      input,
    });
  }

  @Post('partner/promotions/:id/pause')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  pause(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.action(request.user, id, 'promotions_partner_pause');
  }

  @Post('partner/promotions/:id/activate')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  activate(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.action(request.user, id, 'promotions_partner_activate');
  }

  @Post('partner/promotions/:id/end')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  end(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.action(request.user, id, 'promotions_partner_end');
  }

  @Post('partner/promotions/:id/duplicate')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  duplicate(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() input: Record<string, unknown>,
  ) {
    return this.businessRpc('promotions_partner_duplicate', {
      actor: this.actor(request.user),
      id,
      input,
    });
  }

  @Get('partner/promotions/:id/stats')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'admin')
  stats(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.action(request.user, id, 'promotions_partner_stats');
  }

  private action(user: AuthenticatedUser, id: string, cmd: string) {
    return this.businessRpc(cmd, { actor: this.actor(user), id });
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

  private businessRpc(cmd: string, payload: Record<string, unknown>) {
    return firstValueFrom(
      this.business.send<unknown, Record<string, unknown>>({ cmd }, payload),
    );
  }
}
