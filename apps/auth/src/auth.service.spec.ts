import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { UserRole } from './entities/user.entity';

describe('AuthService secure app login', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const makeService = (user: any = null) => {
    const userRepository = {
      findOne: jest.fn().mockResolvedValue(user),
    };
    const jwtService = {
      sign: jest.fn().mockReturnValue('signed-token'),
    };
    const service = new AuthService(userRepository as any, jwtService as any);
    return { service, userRepository, jwtService };
  };

  const user = (roles: UserRole[]) => ({
    id: 'user-1',
    username: 'demo',
    password: bcrypt.hashSync('secret', 10),
    roles,
    firstName: 'Demo',
    lastName: 'User',
    email: 'demo@hamui.test',
    phone: '',
    birthDate: '2000-01-01',
    isActive: true,
  });

  it('returns the same public error for a missing user', async () => {
    const { service } = makeService(null);

    await expect(
      service.validateLogin('missing', 'secret', 'customer'),
    ).resolves.toEqual({ error: 'Invalid credentials' });
  });

  it('returns the same public error for a wrong password', async () => {
    const { service } = makeService(user([UserRole.USER]));

    await expect(
      service.validateLogin('demo', 'wrong', 'customer'),
    ).resolves.toEqual({ error: 'Invalid credentials' });
  });

  it('rejects valid delivery credentials in the customer app without details', async () => {
    const { service } = makeService(user([UserRole.DELIVERY]));

    await expect(
      service.validateLogin('demo', 'secret', 'customer'),
    ).resolves.toEqual({ error: 'Invalid credentials' });
  });

  it('returns a safe user and signs a token with app audience for the right app', async () => {
    const { service, jwtService } = makeService(user([UserRole.USER]));

    const safeUser = await service.validateLogin('demo', 'secret', 'customer');
    expect(safeUser).toMatchObject({
      id: 'user-1',
      roles: [UserRole.USER],
    });
    expect(safeUser.password).toBeUndefined();

    const login = await service.login(safeUser, 'customer');
    expect(login).toMatchObject({
      access_token: 'signed-token',
      appType: 'customer',
      role: UserRole.USER,
    });
    expect(jwtService.sign).toHaveBeenCalledWith(
      expect.objectContaining({ appType: 'customer', roles: [UserRole.USER] }),
      { audience: 'customer' },
    );
  });
});
