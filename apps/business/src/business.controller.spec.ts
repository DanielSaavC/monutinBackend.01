import { BadRequestException, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { BusinessController } from './business.controller';

describe('BusinessController', () => {
  it('returns active businesses for the public query', async () => {
    const service = {
      findActiveBusinesses: jest.fn().mockResolvedValue([{ id: 'business-1' }]),
    };
    const controller = new BusinessController(service as any);
    await expect(controller.findActiveBusinesses()).resolves.toEqual([
      { id: 'business-1' },
    ]);
  });

  it('preserves the real create_business error for the gateway', async () => {
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const service = {
      createBusiness: jest
        .fn()
        .mockRejectedValue(
          new BadRequestException(
            'El tipo de negocio no existe o está inactivo.',
          ),
        ),
    };
    const controller = new BusinessController(service as any);

    let thrown: RpcException | undefined;
    try {
      await controller.createBusiness({ businessTypeCode: 'INVALID' });
    } catch (error) {
      thrown = error as RpcException;
    }

    expect(thrown).toBeInstanceOf(RpcException);
    expect(thrown?.getError()).toEqual({
      statusCode: 400,
      message: 'El tipo de negocio no existe o está inactivo.',
      cause: 'El tipo de negocio no existe o está inactivo.',
    });
    expect(logger).toHaveBeenCalledWith(
      expect.stringContaining('El tipo de negocio no existe o está inactivo.'),
      expect.any(String),
    );
    logger.mockRestore();
  });
});
