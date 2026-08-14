import { OrdersController } from './orders.controller';

describe('OrdersController', () => {
  it('delegates the ready transition', async () => {
    const service = {
      markReady: jest.fn().mockResolvedValue({ preparationStage: 'ready' }),
    };
    const controller = new OrdersController(service as any, {} as any);
    await expect(controller.markReady('order-1')).resolves.toEqual({
      preparationStage: 'ready',
    });
    expect(service.markReady).toHaveBeenCalledWith('order-1');
  });
});
