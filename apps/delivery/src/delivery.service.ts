import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  DeliveryCompany,
  DeliveryDriver,
  DeliveryDriverStatus,
} from './entities/delivery.entity';

@Injectable()
export class DeliveryService implements OnModuleInit {
  constructor(
    @InjectRepository(DeliveryCompany)
    private companyRepository: Repository<DeliveryCompany>,

    @InjectRepository(DeliveryDriver)
    private driverRepository: Repository<DeliveryDriver>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.pruneOrphans();
  }

  async findAllCompanies(): Promise<DeliveryCompany[]> {
    await this.pruneOrphans();
    return this.companyRepository.find();
  }

  async findCompanyById(id: string): Promise<DeliveryCompany | null> {
    await this.pruneOrphans();
    return this.companyRepository.findOneBy({ id });
  }

  async createCompany(data: any): Promise<DeliveryCompany> {
    if (!(await this.userExists(data.ownerUserId))) {
      throw new BadRequestException(
        'La empresa delivery requiere una cuenta propietaria existente.',
      );
    }
    const company: DeliveryCompany = Object.assign(new DeliveryCompany(), data);

    return this.companyRepository.save(company);
  }

  async updateCompany(id: string, data: any): Promise<DeliveryCompany | null> {
    const allowed = [
      'companyName',
      'ownerName',
      'phone',
      'email',
      'address',
      'zone',
      'documentNumber',
      'logoPath',
      'paymentStatus',
      'planId',
      'monthlyFee',
      'paymentDueDate',
      'lastPaymentDate',
      'isActive',
      'isBlocked',
      'latitude',
      'longitude',
    ];
    const patch = Object.fromEntries(
      Object.entries(data).filter(([key]) => allowed.includes(key)),
    );

    await this.companyRepository.update(id, patch);
    return this.findCompanyById(id);
  }

  async deleteCompany(id: string): Promise<{ deleted: boolean }> {
    const result = await this.companyRepository.delete(id);
    return { deleted: (result.affected ?? 0) > 0 };
  }

  async findAllDrivers(): Promise<any[]> {
    await this.pruneOrphans();
    const drivers = await this.driverRepository.find({
      relations: { company: true },
    });

    return drivers.map((driver) => this.serializeDriver(driver));
  }

  async findDriversByCompany(companyId: string): Promise<any[]> {
    await this.pruneOrphans();
    const drivers = await this.driverRepository.find({
      where: { company: { id: companyId } },
      relations: { company: true },
    });

    return drivers.map((driver) => this.serializeDriver(driver));
  }

  async createDriver(data: any): Promise<any> {
    if (!(await this.userExists(data.userId))) {
      throw new BadRequestException(
        'El delivery requiere una cuenta de usuario existente.',
      );
    }
    const company = data.companyId
      ? await this.companyRepository.findOneBy({ id: data.companyId })
      : null;

    const driver: DeliveryDriver = Object.assign(new DeliveryDriver(), {
      ...data,
      company: company ?? undefined,
      status: data.status ?? DeliveryDriverStatus.ACTIVE,
      isActive: data.isActive ?? true,
      isAvailable: data.isAvailable ?? false,
      isVerified: data.isVerified ?? true,
      isConnected: false,
      isBlocked: data.isBlocked ?? false,
      zone: data.zone ?? company?.zone ?? null,
      vehiclePlate: data.vehiclePlate ?? '',
    });

    const saved = await this.driverRepository.save(driver);
    return this.serializeDriver(saved);
  }

  private async userExists(userId: unknown): Promise<boolean> {
    if (!userId) return false;
    const rows: Array<{ exists: boolean }> = await this.driverRepository.query(
      'SELECT EXISTS(SELECT 1 FROM users WHERE id::text = $1) AS exists',
      [String(userId)],
    );
    return rows[0]?.exists === true;
  }

  private async pruneOrphans(): Promise<void> {
    await this.driverRepository.manager.transaction(async (manager) => {
      const orphanDrivers: Array<{ id: string }> = await manager.query(`
        SELECT d.id
        FROM delivery_drivers d
        WHERE NULLIF(BTRIM(d."userId"), '') IS NULL
           OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = d."userId")
      `);
      const driverIds = orphanDrivers.map((row) => row.id);
      if (driverIds.length > 0) {
        await manager.query(
          'DELETE FROM delivery_offers WHERE "deliveryId"::text = ANY($1::text[])',
          [driverIds],
        );
        await manager.query(
          'DELETE FROM delivery_drivers WHERE id::text = ANY($1::text[])',
          [driverIds],
        );
      }

      const orphanCompanies: Array<{ id: string }> = await manager.query(`
        SELECT c.id
        FROM delivery_companies c
        WHERE NULLIF(BTRIM(c."ownerUserId"), '') IS NULL
           OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = c."ownerUserId")
      `);
      const companyIds = orphanCompanies.map((row) => row.id);
      if (companyIds.length > 0) {
        await manager.query(
          'UPDATE delivery_drivers SET "companyId" = NULL WHERE "companyId"::text = ANY($1::text[])',
          [companyIds],
        );
        await manager.query(
          'DELETE FROM delivery_companies WHERE id::text = ANY($1::text[])',
          [companyIds],
        );
      }
    });
  }

  async updateDriverLocation(id: string, lat: number, lng: number) {
    await this.driverRepository.update(id, {
      latitude: lat,
      longitude: lng,
      locationUpdatedAt: new Date(),
    });

    return this.findDriverById(id);
  }

  async updateAvailability(id: string, isAvailable: boolean) {
    const driver = await this.driverRepository.findOneBy({ id });

    if (!driver) return null;

    driver.isAvailable =
      driver.isActive && driver.isVerified && !driver.isBlocked && isAvailable;
    driver.isConnected = true;
    driver.lastSeenAt = new Date();

    const saved = await this.driverRepository.save(driver);
    return this.serializeDriver(saved);
  }

  async getEligibleDriverContext(id: string): Promise<any | null> {
    const driver = await this.driverRepository.findOne({
      where: { id },
      relations: { company: true },
    });
    if (!driver) return null;

    driver.isConnected = true;
    driver.lastSeenAt = new Date();
    await this.driverRepository.save(driver);

    const companyEligible =
      !driver.company ||
      (driver.company.isActive && !driver.company.isBlocked);
    const eligible =
      driver.status === DeliveryDriverStatus.ACTIVE &&
      driver.isActive &&
      driver.isVerified &&
      driver.isConnected &&
      driver.isAvailable &&
      !driver.isBlocked &&
      companyEligible;

    return {
      ...this.serializeDriver(driver),
      eligible,
      zone: driver.company?.zone ?? driver.zone,
      coverageLatitude: driver.company?.latitude ?? driver.latitude,
      coverageLongitude: driver.company?.longitude ?? driver.longitude,
      isIndependent: !driver.company,
    };
  }

  async updateStatus(id: string, status: DeliveryDriverStatus) {
    const isActive = status === DeliveryDriverStatus.ACTIVE;

    await this.driverRepository.update(id, {
      status,
      isActive,
      ...(isActive ? {} : { isAvailable: false }),
      ...(isActive ? {} : { isConnected: false }),
    });

    return this.findDriverById(id);
  }

  async updateVerification(id: string, isVerified: boolean) {
    await this.driverRepository.update(id, {
      isVerified,
      ...(!isVerified ? { isAvailable: false } : {}),
    });
    return this.findDriverById(id);
  }

  async deleteDriver(
    id: string,
  ): Promise<{ deleted: boolean; userId?: string }> {
    const driver = await this.driverRepository.findOneBy({ id });

    if (!driver) return { deleted: false };

    await this.driverRepository.update(id, {
      status: DeliveryDriverStatus.REMOVED,
      isActive: false,
      isAvailable: false,
      isConnected: false,
    });

    return { deleted: true, userId: driver.userId };
  }

  async findDriverById(id: string): Promise<any | null> {
    const driver = await this.driverRepository.findOne({
      where: { id },
      relations: { company: true },
    });

    return driver ? this.serializeDriver(driver) : null;
  }

  private serializeDriver(driver: DeliveryDriver): any {
    return {
      ...driver,
      companyId: driver.company?.id ?? null,
      companyName: driver.company?.companyName ?? 'Independiente',
    };
  }
}
