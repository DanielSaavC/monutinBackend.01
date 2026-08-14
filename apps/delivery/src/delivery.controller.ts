import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { DeliveryService } from './delivery.service';

@Controller()
export class DeliveryController {
  constructor(private readonly deliveryService: DeliveryService) {}

  @MessagePattern({ cmd: 'get_all_companies' })
  findAllCompanies() {
    return this.deliveryService.findAllCompanies();
  }

  @MessagePattern({ cmd: 'get_company_by_id' })
  findCompanyById(@Payload() id: string) {
    return this.deliveryService.findCompanyById(id);
  }

  @MessagePattern({ cmd: 'create_company' })
  createCompany(@Payload() data: any) {
    return this.deliveryService.createCompany(data);
  }

  @MessagePattern({ cmd: 'update_company' })
  updateCompany(@Payload() data: { id: string; patch: any }) {
    return this.deliveryService.updateCompany(data.id, data.patch);
  }

  @MessagePattern({ cmd: 'delete_company' })
  deleteCompany(@Payload() id: string) {
    return this.deliveryService.deleteCompany(id);
  }

  @MessagePattern({ cmd: 'get_all_drivers' })
  findAllDrivers() {
    return this.deliveryService.findAllDrivers();
  }

  @MessagePattern({ cmd: 'get_drivers_by_company' })
  findDriversByCompany(@Payload() companyId: string) {
    return this.deliveryService.findDriversByCompany(companyId);
  }

  @MessagePattern({ cmd: 'create_driver' })
  createDriver(@Payload() data: any) {
    return this.deliveryService.createDriver(data);
  }

  @MessagePattern({ cmd: 'update_driver_location' })
  updateLocation(@Payload() data: { id: string; lat: number; lng: number }) {
    return this.deliveryService.updateDriverLocation(
      data.id,
      data.lat,
      data.lng,
    );
  }

  @MessagePattern({ cmd: 'get_driver_by_id' })
  findDriverById(@Payload() id: string) {
    return this.deliveryService.findDriverById(id);
  }

  @MessagePattern({ cmd: 'get_eligible_driver_context' })
  getEligibleDriverContext(@Payload() id: string) {
    return this.deliveryService.getEligibleDriverContext(id);
  }

  @MessagePattern({ cmd: 'update_driver_availability' })
  updateAvailability(@Payload() data: { id: string; isAvailable: boolean }) {
    return this.deliveryService.updateAvailability(data.id, data.isAvailable);
  }

  @MessagePattern({ cmd: 'update_driver_status' })
  updateStatus(@Payload() data: { id: string; status: any }) {
    return this.deliveryService.updateStatus(data.id, data.status);
  }

  @MessagePattern({ cmd: 'update_driver_verification' })
  updateVerification(@Payload() data: { id: string; isVerified: boolean }) {
    return this.deliveryService.updateVerification(data.id, data.isVerified);
  }

  @MessagePattern({ cmd: 'delete_driver' })
  deleteDriver(@Payload() id: string) {
    return this.deliveryService.deleteDriver(id);
  }
}
