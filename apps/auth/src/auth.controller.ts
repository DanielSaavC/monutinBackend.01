import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { AuthService } from './auth.service';

@Controller()
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @MessagePattern({ cmd: 'register' })
  async register(@Payload() userData: any) {
    return this.authService.register(userData);
  }

  @MessagePattern({ cmd: 'login' })
  async login(@Payload() credentials: any) {
    const user = await this.authService.validateLogin(
      credentials.username,
      credentials.password,
      credentials.appType,
    );
    if (!user || user.error) {
      return { error: 'Invalid credentials' };
    }
    return this.authService.login(user, credentials.appType);
  }

  @MessagePattern({ cmd: 'set_user_active' })
  setUserActive(@Payload() data: { id: string; isActive: boolean }) {
    return this.authService.setUserActive(data.id, data.isActive);
  }

  @MessagePattern({ cmd: 'update_user_zone' })
  updateUserZone(@Payload() data: { id: string; zoneId: string }) {
    return this.authService.updateUserZone(data.id, data.zoneId);
  }

  @MessagePattern({ cmd: 'delete_user' })
  deleteUser(@Payload() id: string) {
    return this.authService.deleteUser(id);
  }
}
