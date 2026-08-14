import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtRolesGuard } from '../auth/jwt-roles.guard';
import { ListNotificationsDto } from './dto/list-notifications.dto';
import { RegisterNotificationDeviceDto } from './dto/register-notification-device.dto';
import { NotificationsService } from './notifications.service';

interface AuthenticatedRequest {
  user: Record<string, unknown>;
}

@Controller('notifications')
@UseGuards(JwtRolesGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(
    @Req() request: AuthenticatedRequest,
    @Query() query: ListNotificationsDto,
  ) {
    return this.notifications.list(request.user, query);
  }

  @Get('unread-count')
  unreadCount(@Req() request: AuthenticatedRequest) {
    return this.notifications.unreadCount(request.user);
  }

  @Post('devices')
  registerDevice(
    @Req() request: AuthenticatedRequest,
    @Body() input: RegisterNotificationDeviceDto,
  ) {
    return this.notifications.registerDevice(request.user, input);
  }

  @Delete('devices/:token')
  unregisterDevice(
    @Req() request: AuthenticatedRequest,
    @Param('token') token: string,
  ) {
    return this.notifications.unregisterDevice(request.user, token);
  }

  @Patch('read-all')
  markAllRead(@Req() request: AuthenticatedRequest) {
    return this.notifications.markAllRead(request.user);
  }

  @Patch(':id/read')
  markRead(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.notifications.markRead(request.user, id);
  }

  @Delete(':id')
  remove(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.notifications.remove(request.user, id);
  }
}
