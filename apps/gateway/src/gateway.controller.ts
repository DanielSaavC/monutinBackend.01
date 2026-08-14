import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { ConfigService } from '@nestjs/config';
import { GatewayService } from './gateway.service';
import { AppGateway } from './app.gateway';
import { JwtRolesGuard } from './auth/jwt-roles.guard';
import { Roles } from './auth/roles.decorator';
import { LoginDto, RegisterDto, UpdateUserZoneDto } from './dto/auth.dto';
import {
  CreateBusinessDto,
  CreateDriverDto,
  CreateStaffDto,
  UpdatePartnerBusinessDto,
  UpdateStaffDto,
} from './dto/profile.dto';

@Controller()
export class GatewayController {
  private readonly logger = new Logger(GatewayController.name);
  private readonly loginAttempts = new Map<
    string,
    { count: number; firstAttemptAt: number; blockedUntil?: number }
  >();

  constructor(
    private readonly gatewayService: GatewayService,
    private readonly appGateway: AppGateway,
    private readonly configService: ConfigService,
    @Inject('AUTH_SERVICE') private readonly authClient: ClientProxy,
    @Inject('BUSINESS_SERVICE') private readonly businessClient: ClientProxy,
    @Inject('ORDERS_SERVICE') private readonly ordersClient: ClientProxy,
    @Inject('DELIVERY_SERVICE') private readonly deliveryClient: ClientProxy,
  ) {}

  @Post('auth/register')
  register(@Body() userData: RegisterDto & Record<string, any>) {
    return this.authClient.send(
      { cmd: 'register' },
      { ...userData, role: 'user', roles: ['user'] },
    );
  }

  @Post('auth/login')
  async login(@Req() request: any, @Body() credentials: LoginDto) {
    const attemptKey = this.loginAttemptKey(request, credentials.username);
    this.assertLoginAttemptAllowed(attemptKey);

    const result = await this.rpc(
      this.authClient,
      { cmd: 'login' },
      credentials,
    );
    if (result?.error) {
      this.recordFailedLoginAttempt(attemptKey);
      throw new UnauthorizedException('Invalid credentials');
    }

    this.clearLoginAttempts(attemptKey);

    const businessId = result?.businessId ?? result?.user?.businessId;
    const deliveryId = result?.deliveryId ?? result?.user?.deliveryId;
    const business = businessId
      ? await this.rpc(
          this.businessClient,
          { cmd: 'get_business_by_id' },
          businessId,
        )
      : null;
    const delivery = deliveryId
      ? await this.rpc(
          this.deliveryClient,
          { cmd: 'get_driver_by_id' },
          deliveryId,
        )
      : null;

    return {
      ...result,
      business,
      delivery,
      user: { ...result.user, business, deliveryProfile: delivery },
    };
  }

  @Patch('auth/me/zone')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  updateOwnZone(@Req() request: any, @Body() input: UpdateUserZoneDto) {
    return this.authClient.send(
      { cmd: 'update_user_zone' },
      { id: request.user.sub, zoneId: input.zoneId },
    );
  }

  @Get('businesses')
  findActiveBusinesses() {
    return this.businessClient.send({ cmd: 'get_active_businesses' }, {});
  }

  @Get('admin/businesses')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  findAllBusinesses() {
    return this.businessClient.send({ cmd: 'get_all_businesses' }, {});
  }

  @Get('businesses/:id')
  findBusinessById(@Param('id') id: string) {
    return this.businessClient.send({ cmd: 'get_business_by_id' }, id);
  }

  @Post('businesses')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  async createBusiness(@Body() input: CreateBusinessDto & Record<string, any>) {
    const businessId = input.id || randomUUID();
    const suffix = businessId.replace(/-/g, '').slice(0, 6);
    const base = this.slug(input.name) || 'negocio';
    const username = input.ownerUsername?.trim() || `${base}_${suffix}`;
    const email = input.ownerEmail?.trim() || `${username}@hamui.test`;
    const temporaryPassword = input.temporaryPassword || 'Hamui123!';

    let account: any;
    try {
      account = await this.rpc(
        this.authClient,
        { cmd: 'register' },
        {
          username,
          email,
          password: temporaryPassword,
          firstName: input.ownerFirstName?.trim() || input.name,
          lastName: input.ownerLastName?.trim() || '',
          phone: input.ownerPhone?.trim() || '',
          birthDate: '2000-01-01',
          roles: ['business'],
          businessId,
          businessIds: [businessId],
          businessKind: this.isMenuCategory(input.category)
            ? 'restaurant'
            : 'other',
          mustChangePassword: true,
          isActive: true,
        },
      );

      const businessData = { ...input };
      for (const key of [
        'ownerUsername',
        'ownerEmail',
        'temporaryPassword',
        'ownerFirstName',
        'ownerLastName',
        'ownerPhone',
      ]) {
        delete businessData[key];
      }
      const business = await this.rpc(
        this.businessClient,
        { cmd: 'create_business' },
        {
          ...businessData,
          id: businessId,
          ownerUserIds: [account.id],
        },
      );

      return {
        business,
        account: {
          userId: account.id,
          username,
          email,
          temporaryPassword,
          role: 'business',
          businessId,
        },
      };
    } catch (error) {
      if (account?.id) {
        await this.safeRpc(this.authClient, { cmd: 'delete_user' }, account.id);
      }
      const httpError = this.httpError(
        error,
        'No se pudo crear el negocio y su cuenta',
      );
      this.logger.error(
        `POST /api/businesses failed (${httpError.getStatus()}): ${this.errorDetails(error)}`,
      );
      throw httpError;
    }
  }

  @Patch('admin/businesses/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  async updateBusiness(
    @Param('id') id: string,
    @Body() input: Record<string, any>,
  ) {
    const patch = { ...input };
    if (patch.paymentStatus === 'paid') {
      patch.isActive = true;
      patch.isApproved = true;
    }

    const business = await this.rpc(
      this.businessClient,
      { cmd: 'update_business' },
      { id, patch },
    );
    if (!business) {
      throw new HttpException('Business not found', HttpStatus.NOT_FOUND);
    }

    if ('isActive' in patch || 'isApproved' in patch) {
      const accountActive = business.isActive && business.isApproved;
      for (const ownerUserId of business.ownerUserIds ?? []) {
        await this.safeRpc(
          this.authClient,
          { cmd: 'set_user_active' },
          { id: ownerUserId, isActive: accountActive },
        );
      }
    }
    return business;
  }

  @Patch('businesses/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  async updateAssignedBusiness(
    @Req() request: any,
    @Param('id') id: string,
    @Body() input: UpdatePartnerBusinessDto,
  ) {
    this.assertBusinessAccess(request.user, id);
    const allowed = [
      'name',
      'description',
      'address',
      'zone',
      'deliveryTime',
      'preparationTime',
      'isOpen',
      'acceptsRequests',
      'imageUrl',
      'mainImagePath',
      'referenceImagePath',
      'latitude',
      'longitude',
    ];
    const patch = Object.fromEntries(
      Object.entries(input).filter(([key]) => allowed.includes(key)),
    );
    const business = await this.rpc(
      this.businessClient,
      { cmd: 'update_business' },
      { id, patch },
    );
    if (!business) {
      throw new HttpException('Business not found', HttpStatus.NOT_FOUND);
    }
    return business;
  }

  @Get('businesses/:businessId/staff')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  getBusinessStaff(
    @Req() request: any,
    @Param('businessId') businessId: string,
  ) {
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send({ cmd: 'get_business_staff' }, businessId);
  }

  @Post('businesses/:businessId/staff')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  async createBusinessStaff(
    @Req() request: any,
    @Param('businessId') businessId: string,
    @Body() input: CreateStaffDto,
  ) {
    this.assertBusinessAccess(request.user, businessId);
    const cashierId = randomUUID();
    const username = input.usernameOrEmail.includes('@')
      ? input.usernameOrEmail.split('@')[0]
      : input.usernameOrEmail;
    const email = input.usernameOrEmail.includes('@')
      ? input.usernameOrEmail
      : `${username}@hamui.test`;
    const names = input.name.trim().split(/\s+/);
    let account: any;

    try {
      account = await this.rpc(
        this.authClient,
        { cmd: 'register' },
        {
          username,
          email,
          password: input.temporaryPasswordOrPin,
          firstName: names.shift() || input.name,
          lastName: names.join(' '),
          phone: input.phone || '',
          birthDate: '2000-01-01',
          roles: ['cashier'],
          businessId,
          businessIds: [businessId],
          cashierId,
          mustChangePassword: true,
          isActive: input.status !== 'inactive',
        },
      );
      const staff = await this.rpc(
        this.businessClient,
        { cmd: 'create_business_staff' },
        {
          id: cashierId,
          businessId,
          userId: account.id,
          name: input.name,
          phone: input.phone || '',
          email,
          username,
          role: input.role || 'cashier',
          status: input.status || 'active',
          shift: input.shift ?? null,
        },
      );
      return {
        staff,
        account: {
          userId: account.id,
          username,
          email,
          temporaryPassword: input.temporaryPasswordOrPin,
          role: 'cashier',
          cashierId,
          businessId,
        },
      };
    } catch (error) {
      if (account?.id) {
        await this.safeRpc(this.authClient, { cmd: 'delete_user' }, account.id);
      }
      throw this.httpError(error, 'No se pudo crear el cajero');
    }
  }

  @Patch('businesses/:businessId/staff/:staffId')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  async updateBusinessStaff(
    @Req() request: any,
    @Param('businessId') businessId: string,
    @Param('staffId') staffId: string,
    @Body() patch: UpdateStaffDto,
  ) {
    this.assertBusinessAccess(request.user, businessId);
    const staff = await this.rpc(
      this.businessClient,
      { cmd: 'update_business_staff' },
      { id: staffId, patch },
    );
    if (staff?.userId && patch.status) {
      await this.rpc(
        this.authClient,
        { cmd: 'set_user_active' },
        {
          id: staff.userId,
          isActive: patch.status === 'active',
        },
      );
    }
    return staff;
  }

  @Delete('businesses/:businessId/staff/:staffId')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  async deleteBusinessStaff(
    @Req() request: any,
    @Param('businessId') businessId: string,
    @Param('staffId') staffId: string,
  ) {
    this.assertBusinessAccess(request.user, businessId);
    const result = await this.rpc(
      this.businessClient,
      { cmd: 'delete_business_staff' },
      staffId,
    );
    if (result?.userId) {
      await this.safeRpc(
        this.authClient,
        { cmd: 'set_user_active' },
        {
          id: result.userId,
          isActive: false,
        },
      );
    }
    return result;
  }

  @Get('cashier/operational-status')
  @UseGuards(JwtRolesGuard)
  @Roles('cashier')
  async getCashierOperationalStatus(@Req() request: any) {
    return this.rpc(
      this.businessClient,
      { cmd: 'get_cashier_operational_status' },
      {
        businessId: request.user.businessId,
        cashierId: request.user.cashierId,
      },
    );
  }

  @Post('cashier/shifts/start')
  @UseGuards(JwtRolesGuard)
  @Roles('cashier')
  startCashierShift(@Req() request: any) {
    return this.businessClient.send(
      { cmd: 'start_cashier_shift' },
      {
        businessId: request.user.businessId,
        cashierId: request.user.cashierId,
      },
    );
  }

  @Post('cashier/shifts/close')
  @UseGuards(JwtRolesGuard)
  @Roles('cashier')
  closeOwnCashierShift(@Req() request: any, @Body('reason') reason?: string) {
    return this.businessClient.send(
      { cmd: 'close_own_cashier_shift' },
      {
        businessId: request.user.businessId,
        cashierId: request.user.cashierId,
        reason,
      },
    );
  }

  @Post('cashier/shifts/request-handover')
  @UseGuards(JwtRolesGuard)
  @Roles('cashier')
  requestCashierHandover(@Req() request: any) {
    return this.businessClient.send(
      { cmd: 'request_cashier_shift_action' },
      {
        businessId: request.user.businessId,
        cashierId: request.user.cashierId,
        actionType: 'HANDOVER_REQUESTED',
      },
    );
  }

  @Post('cashier/shifts/request-extension')
  @UseGuards(JwtRolesGuard)
  @Roles('cashier')
  requestCashierExtension(@Req() request: any) {
    return this.businessClient.send(
      { cmd: 'request_cashier_shift_action' },
      {
        businessId: request.user.businessId,
        cashierId: request.user.cashierId,
        actionType: 'EXTENSION_REQUESTED',
      },
    );
  }

  @Get('businesses/:businessId/cashier-shifts')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  getCashierShifts(
    @Req() request: any,
    @Param('businessId') businessId: string,
  ) {
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send({ cmd: 'get_cashier_shifts' }, businessId);
  }

  @Get('businesses/:businessId/cashier-events')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  getCashierEvents(
    @Req() request: any,
    @Param('businessId') businessId: string,
  ) {
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send({ cmd: 'get_cashier_events' }, businessId);
  }

  @Post('businesses/:businessId/cashier-shifts/:shiftId/force-close')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  forceCloseCashierShift(
    @Req() request: any,
    @Param('businessId') businessId: string,
    @Param('shiftId') shiftId: string,
    @Body('reason') reason?: string,
  ) {
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send(
      { cmd: 'force_close_cashier_shift' },
      { businessId, shiftId, partnerId: request.user.sub, reason },
    );
  }

  @Post('businesses/:businessId/cashier-shifts/:shiftId/extend')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  extendCashierShift(
    @Req() request: any,
    @Param('businessId') businessId: string,
    @Param('shiftId') shiftId: string,
    @Body('newEndAt') newEndAt: string,
  ) {
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send(
      { cmd: 'extend_cashier_shift' },
      { businessId, shiftId, partnerId: request.user.sub, newEndAt },
    );
  }

  @Patch('businesses/:businessId/cashier-mode')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  setBusinessCashierMode(
    @Req() request: any,
    @Param('businessId') businessId: string,
    @Body('mode') mode: 'single' | 'multi',
  ) {
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send(
      { cmd: 'set_business_cashier_mode' },
      { businessId, mode },
    );
  }

  @Get('businesses/:businessId/order-history')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  getBusinessOrderHistory(
    @Req() request: any,
    @Param('businessId') businessId: string,
  ) {
    this.assertBusinessAccess(request.user, businessId, true);
    return this.ordersClient.send(
      { cmd: 'get_business_order_history' },
      businessId,
    );
  }

  @Get('categories')
  findAllCategories() {
    return this.businessClient.send({ cmd: 'get_all_categories' }, {});
  }

  @Post('categories')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  createCategory(@Body() categoryData: any) {
    return this.businessClient.send({ cmd: 'create_category' }, categoryData);
  }

  @Get('businesses/:id/products')
  findProductsByBusiness(@Param('id') id: string) {
    return this.businessClient.send({ cmd: 'get_products_by_business' }, id);
  }

  @Post('products')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  createProduct(@Req() request: any, @Body() productData: any) {
    const businessId = String(
      productData.businessId ?? productData.business?.id ?? '',
    ).trim();
    if (!businessId) {
      throw new HttpException('businessId is required', HttpStatus.BAD_REQUEST);
    }
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send(
      { cmd: 'create_product' },
      {
        ...productData,
        businessId,
        business: { ...(productData.business ?? {}), id: businessId },
      },
    );
  }

  @Delete('products/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  async deleteProduct(@Req() request: any, @Param('id') id: string) {
    const product = await this.rpc(
      this.businessClient,
      { cmd: 'get_product_by_id' },
      id,
    );
    if (!product) {
      throw new HttpException('Product not found', HttpStatus.NOT_FOUND);
    }
    const businessId = String(
      product.businessId ?? product.business?.id ?? '',
    ).trim();
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send({ cmd: 'delete_product' }, id);
  }

  @Patch('products/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  async updateProduct(
    @Req() request: any,
    @Param('id') id: string,
    @Body() patch: any,
  ) {
    const product = await this.rpc(
      this.businessClient,
      { cmd: 'get_product_by_id' },
      id,
    );
    if (!product) {
      throw new HttpException('Product not found', HttpStatus.NOT_FOUND);
    }
    const businessId = String(
      product.businessId ?? product.business?.id ?? '',
    ).trim();
    this.assertBusinessAccess(request.user, businessId);
    return this.businessClient.send({ cmd: 'update_product' }, { id, patch });
  }

  @Post('orders')
  @UseGuards(JwtRolesGuard)
  @Roles('user', 'admin')
  async createOrder(@Req() request: any, @Body() orderData: any) {
    const userId = this.hasRole(request.user, 'admin')
      ? orderData.userId || request.user.sub
      : request.user.sub;

    const businessId = String(
      orderData?.businessId ?? orderData?.business?.id ?? '',
    ).trim();

    if (!businessId) {
      throw new HttpException('businessId is required', HttpStatus.BAD_REQUEST);
    }

    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        businessId,
      );

    if (!isUuid) {
      throw new HttpException(
        'businessId must be a valid UUID',
        HttpStatus.BAD_REQUEST,
      );
    }

    const business = await this.rpc(
      this.businessClient,
      { cmd: 'get_business_by_id' },
      businessId,
    );
    if (!business) {
      throw new HttpException('Business not found', HttpStatus.NOT_FOUND);
    }
    if (!business.isActive || !business.isApproved) {
      throw new HttpException(
        'Business is not active or approved',
        HttpStatus.CONFLICT,
      );
    }
    const requestedItems = Array.isArray(orderData.items)
      ? orderData.items
      : [];
    if (requestedItems.length === 0 || requestedItems.length > 100) {
      throw new HttpException(
        'El pedido debe contener productos válidos.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const resolvedProducts: any[] = await this.rpc(
      this.businessClient,
      { cmd: 'catalog_order_products' },
      {
        businessId: business.id,
        productIds: requestedItems.map((item: any) => item.productId),
      },
    );
    const products = new Map(
      (resolvedProducts ?? []).map((product: any) => [
        String(product.id),
        product,
      ]),
    );
    const items = requestedItems.map((item: any) => {
      const product: any = products.get(String(item.productId));
      const quantity = Number(item.quantity);
      if (
        !product ||
        product.isAvailable === false ||
        product.isActive === false ||
        !Number.isFinite(Number(product.price)) ||
        Number(product.price) < 0
      ) {
        throw new HttpException(
          'Uno de los productos ya no está disponible.',
          HttpStatus.CONFLICT,
        );
      }
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new HttpException(
          'La cantidad de un producto no es válida.',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (
        product.stock !== null &&
        product.stock !== undefined &&
        Number(product.stock) < quantity
      ) {
        throw new HttpException(
          'No hay stock suficiente para uno de los productos.',
          HttpStatus.CONFLICT,
        );
      }
      return {
        productId: product.id,
        productName: product.name,
        price: Number(product.price),
        quantity,
        notes: item.notes ?? null,
      };
    });
    if (items.length === 0) {
      throw new HttpException(
        'El pedido debe contener productos válidos.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const subtotal = items.reduce(
      (sum: number, item: any) => sum + item.price * item.quantity,
      0,
    );
    return this.rpc(
      this.ordersClient,
      { cmd: 'create_order' },
      {
        ...orderData,
        id: undefined,
        createdAt: undefined,
        updatedAt: undefined,
        items,
        subtotal,
        total: subtotal,
        deliveryFee: 0,
        userId,
        businessId: business.id,
        businessName: business.name,
        businessAddress: business.address,
        businessZone: business.zone,
        businessLatitude: business.latitude,
        businessLongitude: business.longitude,
        businessConfirmed: false,
        status: 'pending',
        preparationStage: 'pending',
        verificationStatus: 'waitingBusinessConfirmation',
        trackingStage: 'waitingOffer',
      },
    );
  }

  @Get('orders/user/:userId')
  @UseGuards(JwtRolesGuard)
  findUserOrders(@Req() request: any, @Param('userId') userId: string) {
    if (!this.hasRole(request.user, 'admin') && request.user.sub !== userId) {
      throw new ForbiddenException('You can only view your own orders');
    }
    return this.ordersClient.send({ cmd: 'get_user_orders' }, userId);
  }

  @Get('orders/business/:businessId')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  findBusinessOrders(
    @Req() request: any,
    @Param('businessId') businessId: string,
  ) {
    this.assertBusinessAccess(request.user, businessId, true);
    return this.ordersClient.send({ cmd: 'get_business_orders' }, businessId);
  }

  @Get('orders/available/delivery')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'delivery')
  async findAvailableDeliveryOrders(@Req() request: any) {
    if (this.hasRole(request.user, 'admin')) {
      return this.rpc(
        this.ordersClient,
        { cmd: 'get_available_delivery_orders' },
        {},
      );
    }
    const context = await this.getEligibleDeliveryContext(request.user);
    if (!context.eligible) return [];
    return this.rpc(
      this.ordersClient,
      { cmd: 'get_available_delivery_orders' },
      this.deliveryCoverage(context),
    );
  }

  @Get('orders/delivery/:deliveryId')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'delivery')
  findDeliveryOrders(
    @Req() request: any,
    @Param('deliveryId') deliveryId: string,
  ) {
    if (
      !this.hasRole(request.user, 'admin') &&
      request.user.deliveryId !== deliveryId
    ) {
      throw new ForbiddenException(
        'You can only view your own delivery orders',
      );
    }
    return this.ordersClient.send({ cmd: 'get_delivery_orders' }, deliveryId);
  }

  @Get('orders/:id/tracking-route')
  @UseGuards(JwtRolesGuard)
  async getOrderTrackingRoute(@Req() request: any, @Param('id') id: string) {
    const order = await this.assertOrderParticipantAccess(request.user, id);
    const origin = this.validCoordinate(
      order.deliveryLatitude,
      order.deliveryLongitude,
    );
    if (!origin) {
      throw new HttpException(
        'Delivery location is not available for this order',
        HttpStatus.CONFLICT,
      );
    }
    const destinationKind = this.routeDestinationKind(order);
    const destination = this.validCoordinate(
      destinationKind === 'business'
        ? order.businessLatitude
        : order.userLatitude,
      destinationKind === 'business'
        ? order.businessLongitude
        : order.userLongitude,
    );
    if (!destination) {
      throw new HttpException(
        'Destination location is not available for this order',
        HttpStatus.CONFLICT,
      );
    }
    if (['cancelled', 'delivered'].includes(order.status)) {
      throw new HttpException(
        'Tracking is closed for this order',
        HttpStatus.GONE,
      );
    }

    const baseUrl = this.configService.get<string>(
      'ROUTING_BASE_URL',
      'https://router.project-osrm.org',
    );
    const url = `${baseUrl.replace(/\/$/, '')}/route/v1/driving/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}?overview=full&geometries=geojson&steps=false`;

    let response: any;
    try {
      response = await fetch(url);
    } catch {
      throw new HttpException(
        'Route provider is temporarily unavailable',
        HttpStatus.BAD_GATEWAY,
      );
    }
    if (!response.ok) {
      throw new HttpException(
        'Route provider rejected the route request',
        HttpStatus.BAD_GATEWAY,
      );
    }
    const payload = await response.json();
    const route = payload?.routes?.[0];
    const coordinates = route?.geometry?.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) {
      throw new HttpException(
        'Route provider did not return a drivable route',
        HttpStatus.BAD_GATEWAY,
      );
    }

    return {
      orderId: order.id,
      destinationKind,
      provider: 'osrm',
      distanceMeters: Number(route.distance ?? 0),
      durationSeconds: Number(route.duration ?? 0),
      points: coordinates
        .filter((point: any) => Array.isArray(point) && point.length >= 2)
        .map((point: any) => ({
          latitude: Number(point[1]),
          longitude: Number(point[0]),
        }))
        .filter(
          (point: any) =>
            Number.isFinite(point.latitude) && Number.isFinite(point.longitude),
        ),
    };
  }

  @Get('orders/:id')
  @UseGuards(JwtRolesGuard)
  async findOrderById(@Req() request: any, @Param('id') id: string) {
    return this.assertOrderParticipantAccess(request.user, id);
  }

  @Post('orders/:id/accept')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business')
  async acceptOrder(@Req() request: any, @Param('id') id: string) {
    await this.assertOrderBusinessAccess(request.user, id);
    return this.ordersClient.send({ cmd: 'accept_order_by_business' }, id);
  }

  @Post('orders/:id/business-confirmation')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  async confirmOrderByBusiness(
    @Req() request: any,
    @Param('id') id: string,
    @Body()
    confirmation: {
      total?: number;
      preparationMinutes?: number;
      availabilityIssue?: string;
    },
  ) {
    const order = await this.assertOrderBusinessAccess(request.user, id);
    const operation = await this.assertCashierOperational(
      request.user,
      order?.businessId,
    );
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'confirm_order_by_business' },
      {
        id,
        ...confirmation,
        confirmedBy: request.user.sub,
        cashierId: operation?.staff?.id,
        shiftId: operation?.shift?.id,
      },
    );
    await this.auditCashierOperation(operation, 'ORDER_CONFIRMED', id);
    this.appGateway.emitOrderUpdated(result);
    return result;
  }

  @Post('orders/:id/reject')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  async rejectOrderByBusiness(
    @Req() request: any,
    @Param('id') id: string,
    @Body()
    rejection: {
      reason: string;
      saturated?: boolean;
      unavailableProducts?: string[];
    },
  ) {
    const order = await this.assertOrderBusinessAccess(request.user, id);
    const operation = await this.assertCashierOperational(
      request.user,
      order?.businessId,
    );
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'reject_order_by_business' },
      {
        id,
        ...rejection,
        rejectedBy: request.user.sub,
        cashierId: operation?.staff?.id,
        shiftId: operation?.shift?.id,
      },
    );
    await this.auditCashierOperation(operation, 'ORDER_REJECTED', id);
    this.appGateway.emitOrderUpdated(result);
    return result;
  }

  @Post('orders/:id/delivery-offers')
  @UseGuards(JwtRolesGuard)
  @Roles('delivery')
  async submitDeliveryOffer(
    @Req() request: any,
    @Param('id') id: string,
    @Body() offer: { amount: number; note?: string },
  ) {
    const context = await this.getEligibleDeliveryContext(request.user);
    if (!context.eligible) {
      throw new ForbiddenException(
        'Delivery must be active, verified, connected and available',
      );
    }
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'submit_delivery_offer' },
      {
        id,
        coverage: this.deliveryCoverage(context),
        delivery: {
          deliveryId: context.id,
          deliveryName: `${context.firstName} ${context.lastName}`.trim(),
          deliveryPhotoPath: context.profilePhotoPath,
          deliveryCompanyId: context.companyId,
          deliveryCompanyName: context.companyName,
          deliveryVehicleType: context.vehicleType,
          deliveryVehiclePlate: context.vehiclePlate,
          amount: offer.amount,
          note: offer.note,
        },
      },
    );
    if (!result) {
      throw new HttpException(
        'El negocio debe confirmar el pedido antes de recibir ofertas',
        HttpStatus.CONFLICT,
      );
    }
    this.appGateway.emitOrderUpdated(result);
    return result;
  }

  @Post('orders/:id/delivery-offers/:offerId/accept')
  @UseGuards(JwtRolesGuard)
  @Roles('user', 'admin')
  async acceptDeliveryOffer(
    @Req() request: any,
    @Param('id') id: string,
    @Param('offerId') offerId: string,
    @Body() payment: { paymentMethod?: string; paymentStatus?: string },
  ) {
    if (!this.hasRole(request.user, 'admin')) {
      const order = await this.rpc(
        this.ordersClient,
        { cmd: 'get_order_by_id' },
        id,
      );
      if (!order || order.userId !== request.user.sub) {
        throw new ForbiddenException('You can only manage your own order');
      }
      if (!order.businessConfirmed) {
        throw new HttpException(
          'The business must confirm the order first',
          HttpStatus.CONFLICT,
        );
      }
    }
    if (payment.paymentMethod === 'transfer') {
      const hamuiQr = await this.rpc(
        this.ordersClient,
        { cmd: 'get_active_hamui_qr' },
        {},
      );
      if (!hamuiQr) {
        throw new HttpException(
          'No hay QR HAMUI activo. Configura el QR de cobro antes de aceptar pagos por transferencia.',
          HttpStatus.CONFLICT,
        );
      }
    }
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'accept_delivery_offer' },
      { id, offerId, ...payment },
    );
    if (!result?.deliveryId) {
      throw new HttpException(
        'La oferta ya no esta disponible',
        HttpStatus.CONFLICT,
      );
    }
    this.appGateway.emitOrderUpdated(result);
    return result;
  }

  @Post('orders/:id/delivery-location')
  @UseGuards(JwtRolesGuard)
  @Roles('delivery')
  async updateOrderDeliveryLocation(
    @Req() request: any,
    @Param('id') id: string,
    @Body() location: { latitude: number; longitude: number },
  ) {
    const context = await this.getEligibleDeliveryContext(request.user);
    if (!context.eligible) {
      throw new ForbiddenException('Delivery is not operational');
    }
    const latitude = Number(location.latitude);
    const longitude = Number(location.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      throw new HttpException(
        'Latitude and longitude are required',
        HttpStatus.BAD_REQUEST,
      );
    }
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'update_order_delivery_location' },
      { id, deliveryId: context.id, latitude, longitude },
    );
    if (!result) {
      throw new HttpException(
        'The delivery is not assigned to this active order',
        HttpStatus.CONFLICT,
      );
    }
    this.appGateway.emitDeliveryLocation({
      orderId: id,
      deliveryId: context.id,
      latitude,
      longitude,
    });
    this.appGateway.emitOrderUpdated(result);
    return result;
  }

  @Post('orders/:id/preparing')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  async markOrderPreparing(@Req() request: any, @Param('id') id: string) {
    const order = await this.assertOrderBusinessAccess(request.user, id);
    const operation = await this.assertCashierOperational(
      request.user,
      order?.businessId,
    );
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'mark_order_preparing' },
      {
        id,
        cashierId: operation?.staff?.id,
        shiftId: operation?.shift?.id,
      },
    );
    await this.auditCashierOperation(operation, 'ORDER_PREPARING', id);
    return result;
  }

  @Post('orders/:id/ready')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  async markOrderReady(@Req() request: any, @Param('id') id: string) {
    const order = await this.assertOrderBusinessAccess(request.user, id);
    const operation = await this.assertCashierOperational(
      request.user,
      order?.businessId,
    );
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'mark_order_ready' },
      {
        id,
        cashierId: operation?.staff?.id,
        shiftId: operation?.shift?.id,
      },
    );
    await this.auditCashierOperation(operation, 'ORDER_READY', id);
    return result;
  }

  @Post('orders/:id/assign-delivery')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  assignDelivery(@Req() request: any, @Param('id') id: string) {
    const deliveryId = request.user.deliveryId;
    return this.ordersClient.send(
      { cmd: 'assign_delivery' },
      {
        id,
        delivery: {
          deliveryId: deliveryId ?? request.body.deliveryId,
          deliveryName: request.body.deliveryName,
          deliveryCompanyId: request.body.deliveryCompanyId,
          deliveryCompanyName: request.body.deliveryCompanyName,
          deliveryVehicleType: request.body.deliveryVehicleType,
          deliveryVehiclePlate: request.body.deliveryVehiclePlate,
        },
      },
    );
  }

  @Post('orders/:id/picked-up')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  markOrderPickedUp(@Req() request: any, @Param('id') id: string) {
    return this.ordersClient.send(
      { cmd: 'mark_order_picked_up' },
      { id, deliveryId: request.user.deliveryId ?? request.body.deliveryId },
    );
  }

  @Post('orders/:id/inspect-pickup-qr')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  async inspectPickupQr(
    @Req() request: any,
    @Param('id') id: string,
    @Body()
    body: { token: string; deliveryId: string; assignmentId: string },
  ) {
    const order = await this.assertOrderBusinessAccess(request.user, id);
    await this.assertCashierOperational(request.user, order?.businessId);
    return this.ordersClient.send(
      { cmd: 'inspect_pickup_qr' },
      { id, ...body },
    );
  }

  @Post('orders/:id/confirm-pickup-qr')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  async confirmPickupQr(
    @Req() request: any,
    @Param('id') id: string,
    @Body()
    body: { token: string; deliveryId: string; assignmentId: string },
  ) {
    const order = await this.assertOrderBusinessAccess(request.user, id);
    const operation = await this.assertCashierOperational(
      request.user,
      order?.businessId,
    );
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'confirm_pickup_qr' },
      {
        id,
        ...body,
        cashierId: operation?.staff?.id ?? request.user.sub,
        shiftId: operation?.shift?.id,
      },
    );
    await this.auditCashierOperation(operation, 'PICKUP_CONFIRMED', id);
    return result;
  }

  @Post('orders/:id/verify-delivery-qr')
  @UseGuards(JwtRolesGuard)
  @Roles('delivery')
  verifyDeliveryQr(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: { token?: string; code?: string },
  ) {
    return this.ordersClient.send(
      { cmd: 'verify_user_delivery_qr' },
      {
        id,
        token: body.token,
        code: body.code,
        deliveryId: request.user.deliveryId,
      },
    );
  }

  @Post('orders/:id/cash-payment')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'cashier')
  async recordCashPayment(@Req() request: any, @Param('id') id: string) {
    const order = await this.assertOrderBusinessAccess(request.user, id);
    const operation = await this.assertCashierOperational(
      request.user,
      order?.businessId,
    );
    const result = await this.rpc(
      this.ordersClient,
      { cmd: 'record_cash_payment' },
      {
        id,
        cashierId: operation?.staff?.id ?? request.user.sub,
        shiftId: operation?.shift?.id,
      },
    );
    await this.auditCashierOperation(operation, 'CASH_PAYMENT_RECEIVED', id);
    return result;
  }

  @Get('orders/:id/qr-payment')
  @UseGuards(JwtRolesGuard)
  @Roles('user', 'admin')
  async getOrderQrPayment(@Req() request: any, @Param('id') id: string) {
    const order = await this.rpc(
      this.ordersClient,
      { cmd: 'get_order_by_id' },
      id,
    );
    if (
      !order ||
      (!this.hasRole(request.user, 'admin') &&
        order.userId !== request.user.sub)
    ) {
      throw new ForbiddenException('Solo puedes ver el pago de tu pedido.');
    }
    return this.rpc(this.ordersClient, { cmd: 'get_order_qr_payment' }, id);
  }

  @Post('orders/:id/qr-payment/proof')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  async submitOrderQrProof(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const order = await this.rpc(
      this.ordersClient,
      { cmd: 'get_order_by_id' },
      id,
    );
    if (!order || order.userId !== request.user.sub) {
      throw new ForbiddenException(
        'Solo puedes cargar comprobantes de tu pedido.',
      );
    }
    return this.rpc(
      this.ordersClient,
      { cmd: 'submit_qr_payment_proof' },
      {
        orderId: id,
        uploadedBy: request.user.sub,
        proofImageUrl: body.proofImageUrl,
        paymentReference: body.paymentReference,
        reportedAmount: body.reportedAmount,
      },
    );
  }

  @Get('finance/qr-payments')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'cashier')
  async listQrPayments(@Req() request: any, @Query('status') status?: string) {
    let businessId: string | undefined;
    if (this.hasRole(request.user, 'cashier')) {
      businessId = request.user.businessId;
      await this.assertCashierOperational(request.user, businessId);
    }
    return this.rpc(
      this.ordersClient,
      { cmd: 'list_qr_payments' },
      { status, businessId },
    );
  }

  @Patch('finance/qr-payments/:id/review')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'cashier')
  async reviewQrPayment(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const payments = await this.rpc(
      this.ordersClient,
      { cmd: 'list_qr_payments' },
      {},
    );
    const payment = payments.find((item: any) => item.id === id);
    if (!payment)
      throw new HttpException('Pago no encontrado', HttpStatus.NOT_FOUND);
    if (this.hasRole(request.user, 'cashier')) {
      this.assertBusinessAccess(request.user, payment.businessId, true);
      await this.assertCashierOperational(request.user, payment.businessId);
    }
    return this.rpc(
      this.ordersClient,
      { cmd: 'review_qr_payment' },
      {
        id,
        status: body.status,
        confirmedAmount: body.confirmedAmount,
        reviewNote: body.reviewNote,
        reviewedBy: request.user.cashierId ?? request.user.sub,
      },
    );
  }

  @Get('finance/hamui-qr')
  @UseGuards(JwtRolesGuard)
  getActiveHamuiQr() {
    return this.rpc(this.ordersClient, { cmd: 'get_active_hamui_qr' }, {});
  }

  @Post('finance/hamui-qr')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  configureHamuiQr(@Req() request: any, @Body() body: any) {
    return this.rpc(
      this.ordersClient,
      { cmd: 'configure_hamui_qr' },
      { ...body, createdBy: request.user.sub },
    );
  }

  @Get('finance/balance/:ownerType/:ownerId')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'business', 'delivery', 'deliveryCompany')
  getHamuiBalance(
    @Req() request: any,
    @Param('ownerType') ownerType: string,
    @Param('ownerId') ownerId: string,
  ) {
    this.assertFinanceOwnerAccess(request.user, ownerType, ownerId);
    return this.rpc(
      this.ordersClient,
      { cmd: 'get_hamui_balance' },
      { ownerType, ownerId },
    );
  }

  @Post('finance/payout-methods')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'delivery', 'deliveryCompany')
  createPayoutMethod(@Req() request: any, @Body() body: any) {
    this.assertFinanceOwnerAccess(request.user, body.ownerType, body.ownerId);
    return this.rpc(
      this.ordersClient,
      { cmd: 'create_payout_method' },
      { ...body, createdBy: request.user.sub },
    );
  }

  @Patch('finance/payout-methods/:id/review')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  reviewPayoutMethod(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.rpc(
      this.ordersClient,
      { cmd: 'review_payout_method' },
      { id, ...body, reviewedBy: request.user.sub },
    );
  }

  @Get('finance/payout-methods')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  listPayoutMethods(@Query('status') status?: string) {
    return this.rpc(
      this.ordersClient,
      { cmd: 'list_payout_methods' },
      { status },
    );
  }

  @Post('finance/withdrawals')
  @UseGuards(JwtRolesGuard)
  @Roles('business', 'delivery', 'deliveryCompany')
  requestWithdrawal(@Req() request: any, @Body() body: any) {
    this.assertFinanceOwnerAccess(request.user, body.ownerType, body.ownerId);
    return this.rpc(
      this.ordersClient,
      { cmd: 'request_withdrawal' },
      { ...body, requestedBy: request.user.sub },
    );
  }

  @Get('finance/withdrawals')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  listWithdrawals(@Query('status') status?: string) {
    return this.rpc(this.ordersClient, { cmd: 'list_withdrawals' }, { status });
  }

  @Patch('finance/withdrawals/:id/review')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  reviewWithdrawal(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.rpc(
      this.ordersClient,
      { cmd: 'review_withdrawal' },
      { id, ...body, actorId: request.user.sub },
    );
  }

  @Post('finance/orders/:id/dispute')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  openOrderDispute(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.rpc(
      this.ordersClient,
      { cmd: 'open_order_dispute' },
      { orderId: id, actorId: request.user.sub, reason: body.reason },
    );
  }

  @Patch('finance/orders/:id/dispute')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  resolveOrderDispute(
    @Req() request: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.rpc(
      this.ordersClient,
      { cmd: 'resolve_order_dispute' },
      { orderId: id, actorId: request.user.sub, action: body.action },
    );
  }

  @Post('orders/:id/delivered')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  markOrderDelivered(@Param('id') id: string) {
    return this.ordersClient.send({ cmd: 'mark_order_delivered' }, id);
  }

  @Post('orders/:id/status')
  @UseGuards(JwtRolesGuard)
  updateOrderStatus(@Param('id') id: string, @Body('status') status: string) {
    return this.ordersClient.send(
      { cmd: 'update_order_status' },
      { id, status },
    );
  }

  @Get('delivery/companies')
  findAllDeliveryCompanies() {
    return this.deliveryClient.send({ cmd: 'get_all_companies' }, {});
  }

  @Get('delivery/companies/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'deliveryCompany', 'delivery')
  findDeliveryCompanyById(@Req() request: any, @Param('id') id: string) {
    if (
      !this.hasRole(request.user, 'admin') &&
      request.user.deliveryCompanyId !== id
    ) {
      throw new ForbiddenException('You can only view your own company');
    }
    return this.deliveryClient.send({ cmd: 'get_company_by_id' }, id);
  }

  @Patch('delivery/companies/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'deliveryCompany')
  async updateDeliveryCompany(
    @Req() request: any,
    @Param('id') id: string,
    @Body() input: Record<string, any>,
  ) {
    this.assertDeliveryCompanyAccess(request.user, id);
    const isAdmin = this.hasRole(request.user, 'admin');
    const allowedForCompany = ['phone', 'email', 'address', 'logoPath'];
    const patch = isAdmin
      ? { ...input }
      : Object.fromEntries(
          Object.entries(input).filter(([key]) =>
            allowedForCompany.includes(key),
          ),
        );

    if (isAdmin && patch.paymentStatus === 'paid') {
      patch.isBlocked = false;
      patch.isActive = true;
      patch.lastPaymentDate = patch.lastPaymentDate ?? new Date();
    }

    const company = await this.rpc(
      this.deliveryClient,
      { cmd: 'update_company' },
      { id, patch },
    );
    if (!company) {
      throw new HttpException(
        'Delivery company not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (isAdmin && company.ownerUserId) {
      await this.safeRpc(
        this.authClient,
        { cmd: 'set_user_active' },
        {
          id: company.ownerUserId,
          isActive: company.isActive && !company.isBlocked,
        },
      );
    }
    return company;
  }

  @Post('delivery/companies')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  async createDeliveryCompany(@Body() input: any) {
    const companyId = input.id || randomUUID();
    const username = input.username?.trim();
    const temporaryPassword =
      input.temporaryPassword?.trim() || input.password?.trim();
    const email = input.email?.trim();

    if (!username || !temporaryPassword || temporaryPassword.length < 6) {
      throw new HttpException(
        'Username and a temporary password of at least 6 characters are required',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!email || !email.includes('@')) {
      throw new HttpException(
        'A valid company email is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const ownerNames = String(input.ownerName || input.companyName || username)
      .trim()
      .split(/\s+/);
    let account: any;
    try {
      account = await this.rpc(
        this.authClient,
        { cmd: 'register' },
        {
          username,
          email,
          password: temporaryPassword,
          firstName: ownerNames.shift() || username,
          lastName: ownerNames.join(' '),
          phone: input.phone || '',
          birthDate: '2000-01-01',
          roles: ['deliveryCompany'],
          deliveryCompanyId: companyId,
          deliveryCompanyName: input.companyName,
          mustChangePassword: true,
          isActive: input.isActive ?? true,
        },
      );

      const companyData = { ...input };
      for (const key of ['username', 'password', 'temporaryPassword']) {
        delete companyData[key];
      }
      const company = await this.rpc(
        this.deliveryClient,
        { cmd: 'create_company' },
        {
          ...companyData,
          id: companyId,
          ownerUserId: account.id,
        },
      );
      return {
        company,
        account: {
          userId: account.id,
          username,
          email,
          temporaryPassword,
          role: 'deliveryCompany',
          deliveryCompanyId: companyId,
        },
      };
    } catch (error) {
      if (account?.id) {
        await this.safeRpc(this.authClient, { cmd: 'delete_user' }, account.id);
      }
      throw this.httpError(
        error,
        'No se pudo crear la empresa delivery y su cuenta',
      );
    }
  }

  @Get('delivery/drivers')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  findAllDrivers() {
    return this.deliveryClient.send({ cmd: 'get_all_drivers' }, {});
  }

  @Get('delivery/companies/:id/drivers')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'deliveryCompany')
  findDriversByCompany(@Req() request: any, @Param('id') id: string) {
    this.assertDeliveryCompanyAccess(request.user, id);
    return this.deliveryClient.send({ cmd: 'get_drivers_by_company' }, id);
  }

  @Post('delivery/drivers')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'deliveryCompany')
  async createDriver(
    @Req() request: any,
    @Body() input: CreateDriverDto & Record<string, any>,
  ) {
    const deliveryId = input.id || randomUUID();
    const companyId = this.hasRole(request.user, 'deliveryCompany')
      ? request.user.deliveryCompanyId
      : input.companyId || null;
    if (this.hasRole(request.user, 'deliveryCompany') && !companyId) {
      throw new ForbiddenException('Your account is not linked to a company');
    }
    if (companyId) {
      this.assertDeliveryCompanyAccess(request.user, companyId);
      const company = await this.rpc(
        this.deliveryClient,
        { cmd: 'get_company_by_id' },
        companyId,
      );
      if (!company) {
        throw new HttpException(
          'Delivery company not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (
        this.hasRole(request.user, 'deliveryCompany') &&
        (!company.isActive ||
          company.isBlocked ||
          company.paymentStatus !== 'paid')
      ) {
        throw new ForbiddenException(
          'The company must be active and paid to register drivers',
        );
      }
    }
    const email = input.email?.trim() || `${input.username}@hamui.test`;
    let account: any;
    try {
      account = await this.rpc(
        this.authClient,
        { cmd: 'register' },
        {
          username: input.username,
          email,
          password: input.temporaryPassword,
          firstName: input.firstName,
          lastName: input.lastName || '',
          phone: input.phone,
          birthDate: '2000-01-01',
          roles: ['delivery'],
          deliveryId,
          deliveryCompanyId: companyId,
          canWorkAsDelivery: true,
          mustChangePassword: true,
          isActive: input.isActive ?? true,
        },
      );
      const driver = await this.rpc(
        this.deliveryClient,
        { cmd: 'create_driver' },
        {
          ...input,
          id: deliveryId,
          companyId,
          email,
          userId: account.id,
          status: input.isActive === false ? 'inactive' : 'active',
          documentNumber: input.documentNumber || '',
        },
      );
      return {
        driver,
        account: {
          userId: account.id,
          username: input.username,
          email,
          temporaryPassword: input.temporaryPassword,
          role: 'delivery',
          deliveryId,
        },
      };
    } catch (error) {
      if (account?.id) {
        await this.safeRpc(this.authClient, { cmd: 'delete_user' }, account.id);
      }
      throw this.httpError(error, 'No se pudo crear el delivery');
    }
  }

  @Patch('delivery/drivers/:id/status')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'deliveryCompany')
  async updateDriverStatus(
    @Req() request: any,
    @Param('id') id: string,
    @Body('status') status: string,
  ) {
    await this.assertDriverManagementAccess(request.user, id);
    const driver = await this.rpc(
      this.deliveryClient,
      { cmd: 'update_driver_status' },
      { id, status },
    );
    if (driver?.userId) {
      await this.rpc(
        this.authClient,
        { cmd: 'set_user_active' },
        {
          id: driver.userId,
          isActive: status === 'active',
        },
      );
    }
    return driver;
  }

  @Patch('delivery/drivers/:id/verification')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  updateDriverVerification(
    @Param('id') id: string,
    @Body('isVerified') isVerified: boolean,
  ) {
    return this.deliveryClient.send(
      { cmd: 'update_driver_verification' },
      { id, isVerified },
    );
  }

  @Delete('delivery/drivers/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'deliveryCompany')
  async deleteDriver(@Req() request: any, @Param('id') id: string) {
    await this.assertDriverManagementAccess(request.user, id);
    const result = await this.rpc(
      this.deliveryClient,
      { cmd: 'delete_driver' },
      id,
    );
    if (result?.userId) {
      await this.safeRpc(
        this.authClient,
        { cmd: 'set_user_active' },
        {
          id: result.userId,
          isActive: false,
        },
      );
    }
    return result;
  }

  @Patch('delivery/drivers/:id/availability')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'delivery')
  updateDriverAvailability(
    @Req() request: any,
    @Param('id') id: string,
    @Body('isAvailable') isAvailable: boolean,
  ) {
    this.assertDeliveryAccess(request.user, id);
    return this.deliveryClient.send(
      { cmd: 'update_driver_availability' },
      { id, isAvailable },
    );
  }

  @Post('delivery/drivers/:id/location')
  @UseGuards(JwtRolesGuard)
  @Roles('admin', 'delivery')
  updateDriverLocation(
    @Req() request: any,
    @Param('id') id: string,
    @Body() location: { lat: number; lng: number },
  ) {
    this.assertDeliveryAccess(request.user, id);
    return this.deliveryClient.send(
      { cmd: 'update_driver_location' },
      { id, ...location },
    );
  }

  @Get('seed')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  seed() {
    return this.businessClient.send({ cmd: 'seed' }, {});
  }

  private async assertOrderParticipantAccess(user: any, orderId: string) {
    const order = await this.rpc(
      this.ordersClient,
      { cmd: 'get_order_by_id' },
      orderId,
    );
    if (!order) {
      throw new HttpException('Order not found', HttpStatus.NOT_FOUND);
    }
    if (this.hasRole(user, 'admin')) return order;
    if (this.hasRole(user, 'user') && order.userId === user.sub) return order;
    if (
      this.hasRole(user, 'delivery') &&
      order.deliveryId === user.deliveryId
    ) {
      return order;
    }
    if (
      (this.hasRole(user, 'business') || this.hasRole(user, 'cashier')) &&
      [user.businessId, ...(user.businessIds ?? [])]
        .filter(Boolean)
        .includes(order.businessId)
    ) {
      return order;
    }
    throw new ForbiddenException('You cannot view this order');
  }

  private routeDestinationKind(order: any): 'business' | 'customer' {
    const pickedUpStages = ['pickedUp', 'onTheWay', 'arriving', 'delivered'];
    const pickedUpVerification = [
      'pickedUpByDelivery',
      'onTheWayToUser',
      'deliveredToUser',
      'closed',
    ];
    if (
      pickedUpStages.includes(order.trackingStage) ||
      pickedUpVerification.includes(order.verificationStatus) ||
      order.workflowStatus === 'pickedUp' ||
      order.workflowStatus === 'onTheWay'
    ) {
      return 'customer';
    }
    return 'business';
  }

  private validCoordinate(latitude: any, longitude: any) {
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return { latitude: lat, longitude: lng };
  }
  private async assertOrderBusinessAccess(user: any, orderId: string) {
    const order = await this.rpc(
      this.ordersClient,
      { cmd: 'get_order_by_id' },
      orderId,
    );
    if (!order)
      throw new HttpException('Order not found', HttpStatus.NOT_FOUND);
    if (!this.hasRole(user, 'admin')) {
      this.assertBusinessAccess(user, order.businessId, true);
    }
    return order;
  }

  private async assertCashierOperational(user: any, businessId?: string) {
    if (!this.hasRole(user, 'cashier')) return null;
    if (!businessId || user.businessId !== businessId || !user.cashierId) {
      throw new ForbiddenException(
        'El cajero solo puede operar pedidos de su negocio.',
      );
    }
    const status = await this.rpc(
      this.businessClient,
      { cmd: 'get_cashier_operational_status' },
      { businessId, cashierId: user.cashierId },
    );
    if (!status?.allowed) {
      throw new ForbiddenException(
        status?.reason ?? 'Necesitas un turno activo para operar.',
      );
    }
    return status;
  }

  private async auditCashierOperation(
    operation: any,
    actionType: string,
    orderId?: string,
  ) {
    if (!operation?.staff || !operation?.shift) return;
    await this.safeRpc(
      this.businessClient,
      { cmd: 'record_cashier_action' },
      {
        businessId: operation.staff.businessId,
        cashierId: operation.staff.id,
        shiftId: operation.shift.id,
        actionType,
        orderId,
        withinSchedule: operation.withinSchedule ?? true,
        partnerAuthorized: operation.shift.partnerAuthorized ?? false,
      },
    );
  }

  private assertBusinessAccess(user: any, businessId: string, cashier = false) {
    if (this.hasRole(user, 'admin')) return;
    const allowedRoles = cashier ? ['business', 'cashier'] : ['business'];
    const ids = [user.businessId, ...(user.businessIds ?? [])].filter(Boolean);
    if (
      !allowedRoles.some((role) => this.hasRole(user, role)) ||
      !ids.includes(businessId)
    ) {
      throw new ForbiddenException('You cannot manage this business');
    }
  }

  private assertDeliveryCompanyAccess(user: any, companyId: string) {
    if (this.hasRole(user, 'admin')) return;
    if (
      !this.hasRole(user, 'deliveryCompany') ||
      user.deliveryCompanyId !== companyId
    ) {
      throw new ForbiddenException(
        'You can only manage your own delivery company',
      );
    }
  }

  private async assertDriverManagementAccess(user: any, deliveryId: string) {
    if (this.hasRole(user, 'admin')) return;
    const driver = await this.rpc(
      this.deliveryClient,
      { cmd: 'get_driver_by_id' },
      deliveryId,
    );
    if (!driver) {
      throw new HttpException('Delivery not found', HttpStatus.NOT_FOUND);
    }
    this.assertDeliveryCompanyAccess(user, driver.companyId);
  }

  private assertDeliveryAccess(user: any, deliveryId: string) {
    if (this.hasRole(user, 'admin')) return;
    if (!this.hasRole(user, 'delivery') || user.deliveryId !== deliveryId) {
      throw new ForbiddenException(
        'You can only update your own delivery profile',
      );
    }
  }

  private assertFinanceOwnerAccess(
    user: any,
    ownerType: string,
    ownerId: string,
  ) {
    if (this.hasRole(user, 'admin')) return;
    const allowed =
      (ownerType === 'BUSINESS' &&
        this.hasRole(user, 'business') &&
        [user.businessId, ...(user.businessIds ?? [])].includes(ownerId)) ||
      (ownerType === 'DELIVERY' &&
        this.hasRole(user, 'delivery') &&
        user.deliveryId === ownerId) ||
      (ownerType === 'DELIVERY_COMPANY' &&
        this.hasRole(user, 'deliveryCompany') &&
        user.deliveryCompanyId === ownerId);
    if (!allowed)
      throw new ForbiddenException('No puedes administrar este Saldo HAMUI.');
  }

  private async getEligibleDeliveryContext(user: any) {
    const deliveryId = user.deliveryId;
    if (!deliveryId) {
      throw new ForbiddenException('Delivery profile is missing');
    }
    const context = await this.rpc(
      this.deliveryClient,
      { cmd: 'get_eligible_driver_context' },
      deliveryId,
    );
    if (!context) {
      throw new HttpException('Delivery not found', HttpStatus.NOT_FOUND);
    }
    return context;
  }

  private deliveryCoverage(context: any) {
    return {
      deliveryId: context.id,
      zone: context.zone,
      latitude: context.coverageLatitude,
      longitude: context.coverageLongitude,
      initialRadiusKm: 5,
      expandedRadiusKm: 10,
      expansionDelayMinutes: 5,
    };
  }

  private hasRole(user: any, role: string): boolean {
    return (user.roles ?? [user.role]).includes(role);
  }

  private loginAttemptKey(request: any, username?: string): string {
    const forwarded = String(request.headers?.['x-forwarded-for'] ?? '')
      .split(',')[0]
      .trim();
    const ip = forwarded || request.ip || request.socket?.remoteAddress || '';
    return `${ip}:${String(username ?? '')
      .trim()
      .toLowerCase()}`;
  }

  private assertLoginAttemptAllowed(key: string) {
    const now = Date.now();
    const attempt = this.loginAttempts.get(key);
    if (!attempt) return;
    if (attempt.blockedUntil && attempt.blockedUntil > now) {
      throw new HttpException(
        'Too many login attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (now - attempt.firstAttemptAt > 15 * 60 * 1000) {
      this.loginAttempts.delete(key);
    }
  }

  private recordFailedLoginAttempt(key: string) {
    const now = Date.now();
    const attempt = this.loginAttempts.get(key);
    if (!attempt || now - attempt.firstAttemptAt > 15 * 60 * 1000) {
      this.loginAttempts.set(key, { count: 1, firstAttemptAt: now });
      return;
    }
    const count = attempt.count + 1;
    this.loginAttempts.set(key, {
      count,
      firstAttemptAt: attempt.firstAttemptAt,
      blockedUntil: count >= 10 ? now + 5 * 60 * 1000 : attempt.blockedUntil,
    });
  }

  private clearLoginAttempts(key: string) {
    this.loginAttempts.delete(key);
  }

  private slug(value: string): string {
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24);
  }

  private isMenuCategory(category: string): boolean {
    const value = this.slug(category);
    return value.includes('restaurant') || value.includes('pasteler');
  }

  private async rpc(
    client: ClientProxy,
    pattern: any,
    data: any,
  ): Promise<any> {
    return firstValueFrom(client.send(pattern, data));
  }

  private async safeRpc(client: ClientProxy, pattern: any, data: any) {
    try {
      return await this.rpc(client, pattern, data);
    } catch {
      return null;
    }
  }

  private httpError(error: any, fallback: string): HttpException {
    const message =
      error?.response?.message || error?.message || error?.error || fallback;
    const status = this.httpStatus(error);
    return new HttpException(message, status, { cause: error });
  }

  private httpStatus(error: any): number {
    const candidates = [
      error?.response?.statusCode,
      error?.response?.status,
      error?.statusCode,
      error?.status,
      error?.error?.statusCode,
      error?.error?.status,
      error?.cause?.statusCode,
      error?.cause?.status,
    ];

    for (const candidate of candidates) {
      const numeric =
        typeof candidate === 'number'
          ? candidate
          : typeof candidate === 'string' && /^\d+$/.test(candidate.trim())
            ? Number(candidate)
            : null;
      if (numeric === null || !Number.isInteger(numeric)) continue;
      if (numeric === HttpStatus.NOT_FOUND) return HttpStatus.NOT_FOUND;
      if (numeric === HttpStatus.CONFLICT) return HttpStatus.CONFLICT;
      if (numeric >= 400 && numeric < 500) return HttpStatus.BAD_REQUEST;
      if (numeric >= 500 && numeric < 600) {
        return HttpStatus.INTERNAL_SERVER_ERROR;
      }
    }

    return HttpStatus.INTERNAL_SERVER_ERROR;
  }

  private errorDetails(error: any): string {
    if (error instanceof Error) return error.stack || error.message;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
}
