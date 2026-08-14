import { BusinessService } from './business.service';

describe('BusinessService cashier shifts', () => {
  it('does not authorize a cashier without an active shift', async () => {
    const staffRepository = {
      findOneBy: jest.fn().mockResolvedValue({
        id: 'cashier-1',
        businessId: 'business-1',
        status: 'active',
      }),
    };
    const shiftRepository = {
      findBy: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
    };
    const service = new BusinessService(
      {} as any,
      {} as any,
      {} as any,
      staffRepository as any,
      shiftRepository as any,
      {} as any,
    );

    await expect(
      service.getCashierOperationalStatus('business-1', 'cashier-1'),
    ).resolves.toMatchObject({
      allowed: false,
      reason: 'Debes entrar en servicio con un turno vigente.',
    });
  });
});
