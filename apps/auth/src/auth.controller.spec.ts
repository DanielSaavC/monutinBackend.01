import { AuthController } from './auth.controller';

describe('AuthController', () => {
  it('delegates registration to the auth service', async () => {
    const service = { register: jest.fn().mockResolvedValue({ id: 'user-1' }) };
    const controller = new AuthController(service as any);
    await expect(
      controller.register({ username: 'test', password: 'secret' }),
    ).resolves.toEqual({ id: 'user-1' });
    expect(service.register).toHaveBeenCalledWith({
      username: 'test',
      password: 'secret',
    });
  });
});
