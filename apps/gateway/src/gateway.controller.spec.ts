import { HttpException, Logger } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { GatewayController } from './gateway.controller';

describe('GatewayController', () => {
  it('requests only active businesses for the public endpoint', (done) => {
    const businessClient = {
      send: jest.fn().mockReturnValue(of([{ id: 'business-1' }])),
    };
    const emptyClient = { send: jest.fn() };
    const controller = new GatewayController(
      {} as any,
      {} as any,
      emptyClient as any,
      emptyClient as any,
      businessClient as any,
      emptyClient as any,
      emptyClient as any,
    );

    controller.findActiveBusinesses().subscribe((result) => {
      expect(result).toEqual([{ id: 'business-1' }]);
      expect(businessClient.send).toHaveBeenCalledWith(
        { cmd: 'get_active_businesses' },
        {},
      );
      done();
    });
  });

  it('lets a partner update only its assigned business fields', async () => {
    const businessClient = {
      send: jest.fn().mockReturnValue(of({ id: 'business-1', isOpen: false })),
    };
    const emptyClient = { send: jest.fn() };
    const controller = new GatewayController(
      {} as any,
      {} as any,
      emptyClient as any,
      emptyClient as any,
      businessClient as any,
      emptyClient as any,
      emptyClient as any,
    );

    await controller.updateAssignedBusiness(
      { user: { roles: ['business'], businessIds: ['business-1'] } },
      'business-1',
      { isOpen: false, isActive: false } as any,
    );

    expect(businessClient.send).toHaveBeenCalledWith(
      { cmd: 'update_business' },
      { id: 'business-1', patch: { isOpen: false } },
    );
  });

  it('rejects a partner trying to update another business', async () => {
    const client = { send: jest.fn() };
    const controller = new GatewayController(
      {} as any,
      {} as any,
      client as any,
      client as any,
      client as any,
      client as any,
      client as any,
    );

    await expect(
      controller.updateAssignedBusiness(
        { user: { roles: ['business'], businessIds: ['business-1'] } },
        'business-2',
        { isOpen: false },
      ),
    ).rejects.toThrow('You cannot manage this business');
  });

  it('returns a numeric 500 and logs the original business creation error', async () => {
    const rpcError = {
      status: 'error',
      message: 'No se pudo guardar el negocio',
      error: { code: '23505', detail: 'duplicate key' },
    };
    const authClient = {
      send: jest
        .fn()
        .mockReturnValueOnce(of({ id: 'owner-1' }))
        .mockReturnValueOnce(of(true)),
    };
    const businessClient = {
      send: jest.fn().mockReturnValue(throwError(() => rpcError)),
    };
    const emptyClient = { send: jest.fn() };
    const logger = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const controller = new GatewayController(
      {} as any,
      {} as any,
      {} as any,
      authClient as any,
      businessClient as any,
      emptyClient as any,
      emptyClient as any,
    );

    let thrown: HttpException | undefined;
    try {
      await controller.createBusiness({
        name: 'Negocio de prueba',
        category: 'other',
      } as any);
    } catch (error) {
      thrown = error as HttpException;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect(thrown?.getStatus()).toBe(500);
    expect(thrown?.getResponse()).toBe('No se pudo guardar el negocio');
    expect(logger).toHaveBeenCalledWith(
      expect.stringContaining('"detail":"duplicate key"'),
    );
    logger.mockRestore();
  });

  it.each([
    [{ statusCode: 400 }, 400],
    [{ response: { statusCode: 404 } }, 404],
    [{ status: 'error', statusCode: 409 }, 409],
    [{ status: 503 }, 500],
  ])('normalizes RPC status %# to an allowed HTTP code', (rpcError, status) => {
    const controller = new GatewayController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const exception = (controller as any).httpError(rpcError, 'fallback');

    expect(exception.getStatus()).toBe(status);
  });
});
