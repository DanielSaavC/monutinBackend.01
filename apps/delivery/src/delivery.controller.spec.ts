import { DeliveryController } from './delivery.controller';

describe('DeliveryController', () => {
  it('delegates availability updates', async () => {
    const service = {
      updateAvailability: jest.fn().mockResolvedValue({ isAvailable: true }),
    };
    const controller = new DeliveryController(service as any);
    await expect(
      controller.updateAvailability({ id: 'driver-1', isAvailable: true }),
    ).resolves.toEqual({ isAvailable: true });
    expect(service.updateAvailability).toHaveBeenCalledWith('driver-1', true);
  });
});
