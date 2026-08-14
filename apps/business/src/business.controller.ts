import { Controller, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { MessagePattern, Payload, RpcException } from '@nestjs/microservices';
import {
  BusinessService,
  type CashierActionInput,
  type CreateBusinessInput,
  type CreateBusinessStaffInput,
  type CreateCategoryInput,
  type ProductWriteInput,
  type UpdateBusinessInput,
  type UpdateBusinessStaffInput,
} from './business.service';
import { CashierMode } from './entities/business.entity';

type UpdateProductMessage = ProductWriteInput & {
  id: string;
  patch?: ProductWriteInput;
};

@Controller()
export class BusinessController {
  private readonly logger = new Logger(BusinessController.name);

  constructor(private readonly businessService: BusinessService) {}

  @MessagePattern({ cmd: 'get_all_businesses' })
  findAllBusinesses() {
    return this.businessService.findAllBusinesses();
  }

  @MessagePattern({ cmd: 'get_active_businesses' })
  findActiveBusinesses() {
    return this.businessService.findActiveBusinesses();
  }

  @MessagePattern({ cmd: 'get_business_by_id' })
  findBusinessById(@Payload() id: string) {
    return this.businessService.findBusinessById(id);
  }

  @MessagePattern({ cmd: 'create_business' })
  async createBusiness(@Payload() data: CreateBusinessInput) {
    try {
      return await this.businessService.createBusiness(data);
    } catch (error) {
      const rpcError = this.createBusinessRpcError(error);
      this.logger.error(
        `create_business failed (${rpcError.statusCode}): ${rpcError.cause}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new RpcException(rpcError);
    }
  }

  @MessagePattern({ cmd: 'update_business' })
  updateBusiness(@Payload() data: { id: string; patch: UpdateBusinessInput }) {
    return this.businessService.updateBusiness(data.id, data.patch);
  }

  @MessagePattern({ cmd: 'delete_business' })
  deleteBusiness(@Payload() id: string) {
    return this.businessService.deleteBusiness(id);
  }

  @MessagePattern({ cmd: 'create_business_staff' })
  createStaff(@Payload() data: CreateBusinessStaffInput) {
    return this.businessService.createStaff(data);
  }

  @MessagePattern({ cmd: 'get_business_staff' })
  findStaff(@Payload() businessId: string) {
    return this.businessService.findStaffByBusiness(businessId);
  }

  @MessagePattern({ cmd: 'update_business_staff' })
  updateStaff(
    @Payload() data: { id: string; patch: UpdateBusinessStaffInput },
  ) {
    return this.businessService.updateStaff(data.id, data.patch);
  }

  @MessagePattern({ cmd: 'delete_business_staff' })
  deleteStaff(@Payload() id: string) {
    return this.businessService.deleteStaff(id);
  }

  @MessagePattern({ cmd: 'get_business_staff_by_id' })
  findStaffById(@Payload() id: string) {
    return this.businessService.findStaffById(id);
  }

  @MessagePattern({ cmd: 'get_cashier_operational_status' })
  getCashierOperationalStatus(
    @Payload() data: { businessId: string; cashierId: string },
  ) {
    return this.businessService.getCashierOperationalStatus(
      data.businessId,
      data.cashierId,
    );
  }

  @MessagePattern({ cmd: 'start_cashier_shift' })
  startCashierShift(
    @Payload() data: { businessId: string; cashierId: string },
  ) {
    return this.businessService.startCashierShift(
      data.businessId,
      data.cashierId,
    );
  }

  @MessagePattern({ cmd: 'close_own_cashier_shift' })
  closeOwnCashierShift(
    @Payload() data: { businessId: string; cashierId: string; reason?: string },
  ) {
    return this.businessService.closeOwnCashierShift(
      data.businessId,
      data.cashierId,
      data.reason,
    );
  }

  @MessagePattern({ cmd: 'force_close_cashier_shift' })
  forceCloseCashierShift(
    @Payload()
    data: {
      businessId: string;
      shiftId: string;
      partnerId: string;
      reason?: string;
    },
  ) {
    return this.businessService.forceCloseCashierShift(
      data.businessId,
      data.shiftId,
      data.partnerId,
      data.reason,
    );
  }

  @MessagePattern({ cmd: 'extend_cashier_shift' })
  extendCashierShift(
    @Payload()
    data: {
      businessId: string;
      shiftId: string;
      partnerId: string;
      newEndAt: string;
    },
  ) {
    return this.businessService.extendCashierShift(
      data.businessId,
      data.shiftId,
      data.partnerId,
      data.newEndAt,
    );
  }

  @MessagePattern({ cmd: 'request_cashier_shift_action' })
  requestCashierShiftAction(
    @Payload()
    data: {
      businessId: string;
      cashierId: string;
      actionType: 'HANDOVER_REQUESTED' | 'EXTENSION_REQUESTED';
    },
  ) {
    return this.businessService.requestShiftAction(
      data.businessId,
      data.cashierId,
      data.actionType,
    );
  }

  @MessagePattern({ cmd: 'set_business_cashier_mode' })
  setCashierMode(@Payload() data: { businessId: string; mode: CashierMode }) {
    return this.businessService.setCashierMode(data.businessId, data.mode);
  }

  @MessagePattern({ cmd: 'get_cashier_shifts' })
  getCashierShifts(@Payload() businessId: string) {
    return this.businessService.getCashierShifts(businessId);
  }

  @MessagePattern({ cmd: 'get_cashier_events' })
  getCashierEvents(@Payload() businessId: string) {
    return this.businessService.getCashierEvents(businessId);
  }

  @MessagePattern({ cmd: 'record_cashier_action' })
  recordCashierAction(@Payload() data: CashierActionInput) {
    return this.businessService.recordCashierAction(data);
  }

  @MessagePattern({ cmd: 'get_all_categories' })
  findAllCategories() {
    return this.businessService.findAllCategories();
  }

  @MessagePattern({ cmd: 'create_category' })
  createCategory(@Payload() data: CreateCategoryInput) {
    return this.businessService.createCategory(data);
  }

  @MessagePattern({ cmd: 'get_products_by_business' })
  findProductsByBusiness(@Payload() businessId: string) {
    return this.businessService.findProductsByBusiness(businessId);
  }

  @MessagePattern({ cmd: 'get_product_by_id' })
  findProductById(@Payload() id: string) {
    return this.businessService.findProductById(id);
  }

  @MessagePattern({ cmd: 'create_product' })
  createProduct(@Payload() data: ProductWriteInput) {
    return this.businessService.createProduct(data);
  }

  @MessagePattern({ cmd: 'update_product' })
  updateProduct(@Payload() data: UpdateProductMessage) {
    return this.businessService.updateProduct(data.id, data.patch ?? data);
  }

  @MessagePattern({ cmd: 'delete_product' })
  deleteProduct(@Payload() id: string) {
    return this.businessService.deleteProduct(id);
  }

  @MessagePattern({ cmd: 'seed' })
  seed() {
    return this.businessService.seed();
  }

  private createBusinessRpcError(error: unknown): {
    statusCode: number;
    message: string;
    cause: string;
  } {
    const response =
      error instanceof HttpException ? error.getResponse() : undefined;
    const responseMessage =
      response && typeof response === 'object'
        ? (response as { message?: string | string[] }).message
        : response;
    const originalMessage =
      Array.isArray(responseMessage) && responseMessage.length > 0
        ? responseMessage.join(', ')
        : typeof responseMessage === 'string' && responseMessage.trim()
          ? responseMessage
          : error instanceof Error && error.message
            ? error.message
            : 'No se pudo crear el negocio.';
    const errorRecord = this.asRecord(error);
    const driverError = this.asRecord(errorRecord.driverError);
    const databaseCode = this.scalarString(
      driverError.code ?? errorRecord.code,
    );
    const statusCode =
      error instanceof HttpException
        ? error.getStatus()
        : databaseCode === '23505'
          ? HttpStatus.CONFLICT
          : ['23502', '23503', '22P02'].includes(databaseCode)
            ? HttpStatus.BAD_REQUEST
            : HttpStatus.INTERNAL_SERVER_ERROR;
    const cause =
      this.scalarString(
        driverError.detail ?? driverError.message ?? errorRecord.detail,
      ) || originalMessage;

    return { statusCode, message: originalMessage, cause };
  }

  private asRecord(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : {};
  }

  private scalarString(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      typeof value === 'boolean' ||
      typeof value === 'symbol'
    ) {
      return String(value);
    }
    return '';
  }
}
