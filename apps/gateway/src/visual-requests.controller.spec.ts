import { VisualRequestsController } from './visual-requests.controller';

describe('VisualRequestsController quotation acceptance', () => {
  it('validates delivery details before mutating the quotation', async () => {
    const business = { send: jest.fn() };
    const orders = { send: jest.fn() };
    const controller = new VisualRequestsController(
      business as any,
      orders as any,
    );

    await expect(
      controller.accept(
        { user: { sub: 'customer-1' } },
        'request-1',
        'offer-1',
        { fulfillment: 'delivery' },
      ),
    ).rejects.toThrow('Confirma la direccion y ubicacion de entrega.');

    expect(business.send).not.toHaveBeenCalled();
    expect(orders.send).not.toHaveBeenCalled();
  });
});
