import { Injectable, ConflictException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { User, UserRole } from './entities/user.entity';

const INVALID_CREDENTIALS_MESSAGE = 'Invalid credentials';
const DUMMY_PASSWORD_HASH =
  '$2b$10$C6UzMDM.H6dfI/f/IKcEeOQd5ZRZDbY.8bYAh5cpYkPj7fQxqO6mS';

type HamuiLoginApp = 'admin' | 'partners' | 'customer' | 'delivery' | 'cashier';

interface LoginRejection {
  error: typeof INVALID_CREDENTIALS_MESSAGE;
}

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    private jwtService: JwtService,
  ) {}

  async register(userData: any): Promise<any> {
    const { username, password, email } = userData;

    const existingUser = await this.userRepository.findOne({
      where: [{ username }, { email }],
    });

    if (existingUser) {
      throw new ConflictException('Could not create account');
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const roles = this.normalizeRoles(userData.roles ?? userData.role);

    const user: User = Object.assign(new User(), {
      ...userData,
      password: hashedPassword,
      roles,
      businessIds:
        userData.businessIds ??
        (userData.businessId ? [userData.businessId] : undefined),
      businessId: userData.businessId ?? userData.businessIds?.[0],
      firstName: userData.firstName?.trim() || username,
      lastName: userData.lastName?.trim() || '',
      phone: userData.phone?.trim() || '',
      birthDate: userData.birthDate || '2000-01-01',
      zoneId: this.normalizeZoneId(userData.zoneId),
      isActive: userData.isActive ?? true,
      mustChangePassword: userData.mustChangePassword ?? false,
    });

    const saved = await this.userRepository.save(user);
    return this.toSafeUser(saved);
  }

  async validateUser(username: string, pass: string): Promise<any> {
    const user = await this.userRepository.findOne({ where: { username } });

    if (
      user &&
      user.isActive !== false &&
      (await bcrypt.compare(pass, user.password))
    ) {
      return this.toSafeUser(user);
    }

    return null;
  }

  async validateLogin(
    username: string,
    pass: string,
    appType: unknown,
  ): Promise<any | LoginRejection> {
    const loginApp = this.normalizeLoginApp(appType);
    const user = await this.userRepository.findOne({ where: { username } });
    const passwordHash = user?.password ?? DUMMY_PASSWORD_HASH;
    const passwordMatches = await bcrypt.compare(pass ?? '', passwordHash);

    if (!user || !passwordMatches) {
      this.auditLoginRejection('invalid_credentials');
      return { error: INVALID_CREDENTIALS_MESSAGE };
    }

    if (user.isActive === false) {
      this.auditLoginRejection('inactive_account');
      return { error: INVALID_CREDENTIALS_MESSAGE };
    }

    if (!loginApp || !this.isRoleAllowedForApp(user.roles, loginApp)) {
      this.auditLoginRejection('app_role_mismatch');
      return { error: INVALID_CREDENTIALS_MESSAGE };
    }

    return this.toSafeUser(user);
  }

  async login(user: any, appType?: unknown) {
    const loginApp = this.normalizeLoginApp(appType);
    const primaryRole = user.roles?.[0] ?? UserRole.USER;
    const businessId = user.businessId ?? user.businessIds?.[0] ?? null;

    const payload = {
      username: user.username,
      sub: user.id,
      roles: user.roles,
      role: primaryRole,
      businessIds: user.businessIds,
      businessId,
      cashierId: user.cashierId ?? null,
      deliveryId: user.deliveryId ?? null,
      deliveryCompanyId: user.deliveryCompanyId ?? null,
      appType: loginApp,
    };

    return {
      access_token: this.jwtService.sign(
        payload,
        loginApp ? { audience: loginApp } : undefined,
      ),
      user: {
        ...user,
        role: primaryRole,
        businessId,
      },
      userId: user.id,
      role: primaryRole,
      businessId,
      cashierId: user.cashierId ?? null,
      deliveryId: user.deliveryId ?? null,
      deliveryCompanyId: user.deliveryCompanyId ?? null,
      appType: loginApp,
    };
  }

  async setUserActive(id: string, isActive: boolean): Promise<any> {
    await this.userRepository.update(id, { isActive });
    const user = await this.userRepository.findOneBy({ id });
    return user ? this.toSafeUser(user) : null;
  }

  async updateUserZone(id: string, zoneId: unknown): Promise<any> {
    await this.userRepository.update(id, {
      zoneId: this.normalizeZoneId(zoneId),
    });
    const user = await this.userRepository.findOneBy({ id });
    return user ? this.toSafeUser(user) : null;
  }

  async deleteUser(id: string): Promise<{ deleted: boolean }> {
    return this.userRepository.manager.transaction(async (manager) => {
      const result = await manager.delete(User, id);
      if ((result.affected ?? 0) === 0) return { deleted: false };

      await manager.query(`
        DELETE FROM cashier_shift_events e
        WHERE NOT EXISTS (SELECT 1 FROM businesses b WHERE b.id::text = e."businessId"::text)
           OR NOT EXISTS (SELECT 1 FROM business_staff s WHERE s.id::text = e."cashierId"::text)
      `);
      await manager.query(`
        DELETE FROM cashier_shifts s
        WHERE NOT EXISTS (SELECT 1 FROM businesses b WHERE b.id::text = s."businessId"::text)
           OR NOT EXISTS (SELECT 1 FROM business_staff st WHERE st.id::text = s."cashierId"::text)
      `);
      await manager.query(`
        DELETE FROM business_staff s
        WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = s."userId")
      `);
      await manager.query(`
        DELETE FROM products p
        WHERE EXISTS (
          SELECT 1 FROM businesses b
          WHERE b.id = p."businessId"
            AND (
              NULLIF(BTRIM(b."ownerUserIds"), '') IS NULL
              OR NOT EXISTS (
                SELECT 1
                FROM unnest(string_to_array(b."ownerUserIds", ',')) owner_id
                JOIN users u ON u.id::text = BTRIM(owner_id)
              )
            )
        )
      `);
      await manager.query(`
        DELETE FROM business_schedules s
        WHERE EXISTS (
          SELECT 1 FROM businesses b
          WHERE b.id = s."businessId"
            AND (
              NULLIF(BTRIM(b."ownerUserIds"), '') IS NULL
              OR NOT EXISTS (
                SELECT 1
                FROM unnest(string_to_array(b."ownerUserIds", ',')) owner_id
                JOIN users u ON u.id::text = BTRIM(owner_id)
              )
            )
        )
      `);
      await manager.query(`
        DELETE FROM businesses b
        WHERE NULLIF(BTRIM(b."ownerUserIds"), '') IS NULL
           OR NOT EXISTS (
             SELECT 1
             FROM unnest(string_to_array(b."ownerUserIds", ',')) owner_id
             JOIN users u ON u.id::text = BTRIM(owner_id)
           )
      `);
      await manager.query(`
        DELETE FROM cashier_shift_events e
        WHERE NOT EXISTS (SELECT 1 FROM businesses b WHERE b.id::text = e."businessId"::text)
           OR NOT EXISTS (SELECT 1 FROM business_staff s WHERE s.id::text = e."cashierId"::text)
      `);
      await manager.query(`
        DELETE FROM cashier_shifts s
        WHERE NOT EXISTS (SELECT 1 FROM businesses b WHERE b.id::text = s."businessId"::text)
           OR NOT EXISTS (SELECT 1 FROM business_staff st WHERE st.id::text = s."cashierId"::text)
      `);
      await manager.query(`
        DELETE FROM business_staff s
        WHERE NOT EXISTS (SELECT 1 FROM businesses b WHERE b.id::text = s."businessId"::text)
           OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = s."userId")
      `);
      await manager.query(`
        DELETE FROM delivery_offers o
        WHERE EXISTS (
          SELECT 1 FROM delivery_drivers d
          WHERE d.id::text = o."deliveryId"::text
            AND (
              NULLIF(BTRIM(d."userId"), '') IS NULL
              OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = d."userId")
            )
        )
      `);
      await manager.query(`
        DELETE FROM delivery_drivers d
        WHERE NULLIF(BTRIM(d."userId"), '') IS NULL
           OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = d."userId")
      `);
      await manager.query(`
        UPDATE delivery_drivers d
        SET "companyId" = NULL
        WHERE EXISTS (
          SELECT 1 FROM delivery_companies c
          WHERE c.id = d."companyId"
            AND (
              NULLIF(BTRIM(c."ownerUserId"), '') IS NULL
              OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = c."ownerUserId")
            )
        )
      `);
      await manager.query(`
        DELETE FROM delivery_companies c
        WHERE NULLIF(BTRIM(c."ownerUserId"), '') IS NULL
           OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = c."ownerUserId")
      `);

      return { deleted: true };
    });
  }

  private normalizeRoles(value: unknown): UserRole[] {
    const raw = Array.isArray(value) ? value : value ? [value] : [];

    const aliases: Record<string, UserRole> = {
      customer: UserRole.USER,
      user: UserRole.USER,
      admin: UserRole.ADMIN,
      business_owner: UserRole.BUSINESS,
      business: UserRole.BUSINESS,
      cashier: UserRole.CASHIER,
      delivery: UserRole.DELIVERY,
      deliveryCompany: UserRole.DELIVERY_COMPANY,
      delivery_company: UserRole.DELIVERY_COMPANY,
    };

    const roles = raw
      .map((role) => aliases[String(role)])
      .filter((role): role is UserRole => Boolean(role));

    return roles.length > 0 ? [...new Set(roles)] : [UserRole.USER];
  }

  private normalizeLoginApp(value: unknown): HamuiLoginApp | null {
    const raw = String(value ?? '').trim();
    const aliases: Record<string, HamuiLoginApp> = {
      admin: 'admin',
      partners: 'partners',
      partner: 'partners',
      business: 'partners',
      customer: 'customer',
      user: 'customer',
      delivery: 'delivery',
      cashier: 'cashier',
    };
    return aliases[raw] ?? null;
  }

  private normalizeZoneId(value: unknown): string | null {
    const zoneId = String(value ?? '').trim();
    return zoneId || null;
  }

  private isRoleAllowedForApp(
    roles: UserRole[] | undefined,
    appType: HamuiLoginApp,
  ): boolean {
    const matrix: Record<HamuiLoginApp, UserRole[]> = {
      admin: [UserRole.ADMIN],
      partners: [UserRole.BUSINESS, UserRole.DELIVERY_COMPANY],
      customer: [UserRole.USER],
      delivery: [UserRole.DELIVERY],
      cashier: [UserRole.CASHIER],
    };
    const userRoles = roles?.length ? roles : [UserRole.USER];
    return userRoles.some((role) => matrix[appType].includes(role));
  }

  private auditLoginRejection(reason: string) {
    // Public responses stay generic; logs keep only coarse, non-sensitive reason.
    console.warn(`[AUTH_LOGIN_REJECTED] ${reason}`);
  }

  private toSafeUser(user: User): Omit<User, 'password'> {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password, ...safeUser } = user;
    return safeUser;
  }
}
