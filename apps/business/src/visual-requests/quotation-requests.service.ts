import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { DataSource, In, LessThanOrEqual } from 'typeorm';
import { Business, Category, Product } from '../entities/business.entity';
import {
  BusinessSpecialty,
  CatalogImage,
  CatalogOption,
  GlobalProduct,
  ProductCode,
  QuotationBusinessMatchDiagnostic,
  VehicleBrand,
  VehicleModel,
} from '../catalog/entities/catalog.entity';
import {
  evaluateSpecialty,
  normalizeCatalogText,
} from '../catalog/catalog.util';
import {
  BusinessQuotation,
  BusinessQuotationStatus,
  DynamicCategoryField,
  QuotationRecipientStatus,
  QuotationRequest,
  QuotationRequestAttribute,
  QuotationRequestEvent,
  QuotationRequestRecipient,
  QuotationRequestStatus,
  RecognitionExclusionRule,
  UncoveredDemandReport,
  UncoveredDemandStatus,
  UncoveredDemandSubscription,
  VisualAnalysisStatus,
  VisualRecognitionAnalysis,
} from './entities/visual-request.entity';
import { normalizeRecognitionText } from './recognition/visual-recognition.provider';
import { QuotationRealtimePublisher } from './quotation-realtime.publisher';
import { VisualRecognitionService } from './visual-recognition.service';

@Injectable()
export class QuotationRequestsService implements OnModuleInit, OnModuleDestroy {
  private expiryTimer?: NodeJS.Timeout;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly recognition: VisualRecognitionService,
    private readonly realtime: QuotationRealtimePublisher,
  ) {}

  onModuleInit() {
    const intervalMs = Math.max(
      15_000,
      Number(
        this.config.get<string>('QUOTATION_EXPIRY_SWEEP_INTERVAL_MS', '60000'),
      ),
    );
    this.expiryTimer = setInterval(() => {
      void this.expireStaleRequests().catch(() => undefined);
    }, intervalMs);
    this.expiryTimer.unref();
    void this.expireStaleRequests().catch(() => undefined);
  }

  onModuleDestroy() {
    if (this.expiryTimer) clearInterval(this.expiryTimer);
  }

  async create(customerId: string, input: any) {
    let analysis: VisualRecognitionAnalysis | null = null;
    if (input.analysisId) {
      analysis = await this.dataSource
        .getRepository(VisualRecognitionAnalysis)
        .findOneBy({ id: input.analysisId, customerId });
      if (!analysis) throw new NotFoundException('Analisis no encontrado.');
    }
    const confirmed = input.confirmedResult ?? analysis?.confirmedResult ?? {};
    const submittedBarcode = String(
      input.barcode ?? (confirmed as any).barcode?.value ?? '',
    )
      .trim()
      .replace(/[\s-]+/g, '');
    let globalProduct = input.globalProductId
      ? await this.dataSource.getRepository(GlobalProduct).findOneBy({
          id: String(input.globalProductId),
          status: 'approved',
          isActive: true,
        })
      : null;
    if (input.globalProductId && !globalProduct) {
      throw new BadRequestException('El producto seleccionado no existe.');
    }
    if (!globalProduct && submittedBarcode) {
      const code = await this.dataSource.getRepository(ProductCode).findOne({
        where: { normalizedCode: submittedBarcode, isActive: true },
        relations: { product: true },
      });
      if (code?.product?.status === 'approved' && code.product.isActive) {
        globalProduct = code.product;
      }
    }
    const selection = await this.canonicalCategories(
      globalProduct?.categoryId ??
        input.categoryId ??
        (confirmed as any).categoryId ??
        null,
      globalProduct?.subcategoryId ??
        input.subcategoryId ??
        (confirmed as any).subcategoryId ??
        null,
    );
    const title = String(
      input.title ?? globalProduct?.name ?? (confirmed as any).title ?? '',
    ).trim();
    if (!title)
      throw new BadRequestException('La solicitud requiere un titulo.');
    const request = await this.requests.save(
      Object.assign(new QuotationRequest(), {
        customerId,
        analysisId: analysis?.id,
        globalProductId: globalProduct?.id ?? null,
        status: QuotationRequestStatus.DRAFT,
        confirmedResult: confirmed,
        barcode: submittedBarcode || null,
        detectedTexts: this.stringList(
          input.detectedTexts ?? (confirmed as any).detectedTexts,
        ),
        categoryId: selection.category?.id ?? null,
        categoryName: selection.category?.name ?? null,
        subcategoryId: selection.subcategory?.id ?? null,
        subcategoryName: selection.subcategory?.name ?? null,
        title: title.slice(0, 180),
        description: String(
          input.description ?? (confirmed as any).description ?? '',
        )
          .trim()
          .slice(0, 4000),
        quantity: this.positive(input.quantity, 1),
        desiredCondition: String(input.desiredCondition ?? 'any').slice(0, 30),
        initialFulfillment: this.fulfillment(
          input.initialFulfillment ?? 'either',
        ),
        approximateZone: String(input.approximateZone ?? '')
          .trim()
          .slice(0, 120),
        privateLatitude: this.coordinate(input.latitude, -90, 90),
        privateLongitude: this.coordinate(input.longitude, -180, 180),
        radiusKm: this.allowedRadius(input.radiusKm),
        recipientCount: 0,
        offerCount: 0,
      }),
    );
    await this.replaceAttributes(request.id, input.attributes);
    await this.event(request.id, customerId, 'user', 'REQUEST_CREATED');
    if (submittedBarcode && !globalProduct) {
      await this.flagUnknownProductCode(request);
    }
    return this.customerDetail(customerId, request.id);
  }

  async listMine(customerId: string, query: any = {}) {
    const requests = await this.requests.find({
      where: {
        customerId,
        ...(query.status ? { status: query.status } : {}),
      },
      order: { createdAt: 'DESC' },
      skip: this.offset(query),
      take: this.limit(query),
      relations: { attributes: true },
    });
    return Promise.all(
      requests.map(async (request) => ({
        ...request,
        images: await this.recognition.signedRequestImages(
          request.id,
          'customer',
        ),
      })),
    );
  }

  async customerDetail(customerId: string, id: string) {
    const request = await this.requests.findOne({
      where: { id, customerId },
      relations: { attributes: true, recipients: true },
    });
    if (!request) throw new NotFoundException('Solicitud no encontrada.');
    return {
      ...request,
      images: await this.recognition.signedRequestImages(id, 'customer'),
    };
  }

  async update(customerId: string, id: string, input: any) {
    const request = await this.owned(customerId, id);
    if (
      ![
        QuotationRequestStatus.DRAFT,
        QuotationRequestStatus.NEEDS_CONFIRMATION,
        QuotationRequestStatus.UNMATCHED,
      ].includes(request.status)
    ) {
      throw new ConflictException(
        'La solicitud publicada ya no se puede editar.',
      );
    }
    const allowed = [
      'title',
      'description',
      'desiredCondition',
      'approximateZone',
    ];
    const patch: any = Object.fromEntries(
      Object.entries(input).filter(([key]) => allowed.includes(key)),
    );
    const categoryTouched = Object.prototype.hasOwnProperty.call(
      input,
      'categoryId',
    );
    const subcategoryTouched = Object.prototype.hasOwnProperty.call(
      input,
      'subcategoryId',
    );
    if (categoryTouched || subcategoryTouched) {
      const selection = await this.canonicalCategories(
        categoryTouched ? input.categoryId : request.categoryId,
        subcategoryTouched
          ? input.subcategoryId
          : categoryTouched
            ? null
            : request.subcategoryId,
      );
      patch.categoryId = selection.category?.id ?? null;
      patch.categoryName = selection.category?.name ?? null;
      patch.subcategoryId = selection.subcategory?.id ?? null;
      patch.subcategoryName = selection.subcategory?.name ?? null;
    }
    if ('quantity' in input) patch.quantity = this.positive(input.quantity, 1);
    if ('radiusKm' in input)
      patch.radiusKm = this.allowedRadius(input.radiusKm);
    if ('initialFulfillment' in input)
      patch.initialFulfillment = this.fulfillment(input.initialFulfillment);
    if ('latitude' in input)
      patch.privateLatitude = this.coordinate(input.latitude, -90, 90);
    if ('longitude' in input)
      patch.privateLongitude = this.coordinate(input.longitude, -180, 180);
    await this.requests.update(id, patch);
    if (input.attributes) await this.replaceAttributes(id, input.attributes);
    await this.event(id, customerId, 'user', 'REQUEST_UPDATED');
    return this.customerDetail(customerId, id);
  }

  async publish(customerId: string, id: string, input: any = {}) {
    const request = await this.privateOwned(customerId, id);
    if (
      ![
        QuotationRequestStatus.DRAFT,
        QuotationRequestStatus.UNMATCHED,
        QuotationRequestStatus.NEEDS_CONFIRMATION,
        QuotationRequestStatus.EXPIRED,
      ].includes(request.status)
    ) {
      return this.customerDetail(customerId, id);
    }
    await this.assertPublishable(request);
    if (!request.categoryName && !request.categoryId) {
      await this.markUnmatched(request, 'no_category');
      return this.customerDetail(customerId, id);
    }
    const hours = this.allowedExpiryHours(input.expiresInHours ?? 24);
    request.expiresAt = new Date(Date.now() + hours * 3_600_000);
    request.publishedAt = new Date();
    request.status = QuotationRequestStatus.PUBLISHED;
    await this.requests.save(request);
    const matches = await this.matchBusinesses(request);
    if (!matches.length) {
      await this.markUnmatched(request, 'no_compatible_businesses');
      return this.customerDetail(customerId, id);
    }
    await this.recipients.delete({ requestId: id });
    await this.recipients.save(
      matches.map((match) =>
        Object.assign(new QuotationRequestRecipient(), {
          requestId: id,
          businessId: match.business.id,
          matchScore: match.score,
          matchReasons: match.reasons,
          approximateDistanceKm: match.distanceKm,
          status: QuotationRecipientStatus.NEW,
          deliveredAt: new Date(),
        }),
      ),
    );
    request.recipientCount = matches.length;
    request.status = QuotationRequestStatus.RECEIVING_OFFERS;
    await this.requests.save(request);
    const notificationEvent = await this.event(
      id,
      customerId,
      'user',
      'REQUEST_PUBLISHED',
      {
        recipientCount: matches.length,
      },
    );
    await this.realtime.publish({
      event: 'quotationPublished',
      eventId: `${notificationEvent.id}:quotationPublished`,
      userId: customerId,
      businessIds: matches.map((match) => match.business.id),
      payload: {
        requestId: id,
        status: request.status,
        recipientCount: matches.length,
      },
    });
    return this.customerDetail(customerId, id);
  }

  async cancel(customerId: string, id: string, reason?: string) {
    const request = await this.owned(customerId, id);
    if (
      request.acceptedOfferId ||
      [
        QuotationRequestStatus.OFFER_SELECTED,
        QuotationRequestStatus.CONVERTING_TO_ORDER,
        QuotationRequestStatus.CONVERTED_TO_ORDER,
      ].includes(request.status)
    ) {
      throw new ConflictException(
        'La oferta ya fue aceptada y la solicitud no se puede cancelar.',
      );
    }
    request.status = QuotationRequestStatus.CANCELLED;
    request.cancellationReason = String(reason ?? '').slice(0, 500);
    await this.requests.save(request);
    await this.recipients.update(
      { requestId: id },
      { status: QuotationRecipientStatus.CLOSED },
    );
    const notificationEvent = await this.event(
      id,
      customerId,
      'user',
      'REQUEST_CANCELLED',
    );
    await this.realtime.publish({
      event: 'quotationClosed',
      eventId: `${notificationEvent.id}:quotationClosed`,
      userId: customerId,
      businessIds: await this.recipientBusinessIds(id),
      payload: { requestId: id, status: request.status },
    });
    return this.customerDetail(customerId, id);
  }

  async republish(customerId: string, id: string, input: any) {
    const request = await this.owned(customerId, id);
    if (
      ![
        QuotationRequestStatus.EXPIRED,
        QuotationRequestStatus.UNMATCHED,
        QuotationRequestStatus.CANCELLED,
      ].includes(request.status)
    ) {
      throw new ConflictException('Esta solicitud no se puede republicar.');
    }
    if (input.radiusKm) request.radiusKm = this.allowedRadius(input.radiusKm);
    request.status = QuotationRequestStatus.DRAFT;
    request.acceptedOfferId = null as any;
    request.orderId = null as any;
    await this.requests.save(request);
    return this.publish(customerId, id, input);
  }

  async offersForCustomer(
    customerId: string,
    requestId: string,
    query: any = {},
  ) {
    const request = await this.owned(customerId, requestId);
    const offers = await this.offers.find({
      where: {
        requestId,
        status: In([
          BusinessQuotationStatus.PUBLISHED,
          BusinessQuotationStatus.ACCEPTED,
        ]),
      },
      order: this.offerOrder(query.sort),
    });
    if (!offers.length) return [];
    const [businesses, recipients] = await Promise.all([
      this.dataSource.getRepository(Business).findBy({
        id: In(offers.map((offer) => offer.businessId)),
      }),
      this.recipients.findBy({ requestId }),
    ]);
    const businessById = new Map(
      businesses.map((business) => [business.id, business]),
    );
    const distanceByBusiness = new Map(
      recipients.map((recipient) => [
        recipient.businessId,
        recipient.approximateDistanceKm,
      ]),
    );
    const minimumPrice = Math.min(...offers.map((offer) => offer.totalPrice));
    return offers.map((offer) => {
      const business = businessById.get(offer.businessId);
      const distanceKm = distanceByBusiness.get(offer.businessId) ?? null;
      const matchScore =
        (
          {
            exact: 0.4,
            different_presentation: 0.3,
            compatible: 0.24,
            alternative: 0.18,
          } as Record<string, number>
        )[offer.matchType] ?? 0.1;
      const priceScore =
        offer.totalPrice > 0
          ? 0.25 * Math.min(1, minimumPrice / offer.totalPrice)
          : 0;
      const ratingScore = 0.15 * Math.min(1, Number(business?.rating ?? 0) / 5);
      const distanceScore =
        distanceKm == null ? 0 : 0.1 * Math.max(0, 1 - distanceKm / 30);
      const speedScore = 0.1 * Math.max(0, 1 - offer.preparationMinutes / 1440);
      return {
        ...offer,
        quantity: request.quantity,
        image: this.offerImageView(offer),
        businessLogoUrl:
          business?.mainImagePath || business?.imageUrl || undefined,
        businessRating: business?.rating,
        distanceKm,
        recommendationScore: Number(
          (
            matchScore +
            priceScore +
            ratingScore +
            distanceScore +
            speedScore
          ).toFixed(4),
        ),
        recommendationReasons: [
          `coincidencia:${offer.matchType}`,
          ...(offer.totalPrice === minimumPrice ? ['menor_precio'] : []),
          ...(Number(business?.rating ?? 0) >= 4 ? ['buena_calificacion'] : []),
          ...(distanceKm != null && distanceKm <= 5 ? ['cercano'] : []),
        ],
      };
    });
  }

  async acceptOffer(
    customerId: string,
    requestId: string,
    offerId: string,
    fulfillment: string,
  ) {
    const method = this.fulfillment(fulfillment);
    if (method === 'either')
      throw new BadRequestException('Elige recojo o delivery.');
    const result = await this.dataSource.transaction(async (manager) => {
      const requests = manager.getRepository(QuotationRequest);
      const offers = manager.getRepository(BusinessQuotation);
      const request = await requests
        .createQueryBuilder('request')
        .addSelect(['request.privateLatitude', 'request.privateLongitude'])
        .setLock('pessimistic_write')
        .where('request.id = :requestId', { requestId })
        .andWhere('request.customerId = :customerId', { customerId })
        .getOne();
      if (!request) throw new NotFoundException('Solicitud no encontrada.');
      if (request.orderId) {
        const accepted = await offers.findOneBy({
          id: request.acceptedOfferId,
        });
        return { request, offer: accepted, alreadyConverted: true };
      }
      if (request.acceptedOfferId && request.acceptedOfferId !== offerId) {
        throw new ConflictException(
          'La solicitud ya tiene una oferta aceptada.',
        );
      }
      if (request.acceptedOfferId === offerId) {
        if (request.initialFulfillment !== method) {
          throw new ConflictException(
            'El metodo de entrega ya fue confirmado.',
          );
        }
        const accepted = await offers.findOneBy({ id: offerId, requestId });
        if (!accepted || accepted.status !== BusinessQuotationStatus.ACCEPTED) {
          throw new ConflictException('La oferta aceptada no esta disponible.');
        }
        const acceptedBusiness = await manager
          .getRepository(Business)
          .findOneBy({ id: accepted.businessId });
        if (!acceptedBusiness) {
          throw new ConflictException('El negocio ya no esta disponible.');
        }
        return {
          request: this.withoutPrivateLocation(request),
          offer: accepted,
          alreadyConverted: false,
          orderInput: this.toOrderInput(request, accepted, acceptedBusiness),
        };
      }
      if (!request.expiresAt || request.expiresAt <= new Date()) {
        throw new ConflictException('La solicitud ya vencio.');
      }
      const offer = await offers.findOneBy({ id: offerId, requestId });
      if (
        !offer ||
        offer.status !== BusinessQuotationStatus.PUBLISHED ||
        offer.expiresAt <= new Date()
      ) {
        throw new ConflictException('La oferta ya no esta disponible.');
      }
      if (method === 'pickup' && !offer.pickupAvailable)
        throw new ConflictException('La oferta no permite recojo.');
      if (method === 'delivery' && !offer.deliveryAvailable)
        throw new ConflictException('La oferta no permite delivery.');
      const total = Number((offer.unitPrice * request.quantity).toFixed(2));
      if (
        !Number.isFinite(total) ||
        total <= 0 ||
        total !== Number(offer.totalPrice.toFixed(2))
      ) {
        throw new ConflictException('El total de la oferta ya no es valido.');
      }
      await offers.update(
        { requestId, status: BusinessQuotationStatus.PUBLISHED },
        { status: BusinessQuotationStatus.NOT_SELECTED },
      );
      offer.status = BusinessQuotationStatus.ACCEPTED;
      offer.acceptedAt = new Date();
      await offers.save(offer);
      request.acceptedOfferId = offer.id;
      request.initialFulfillment = method;
      request.status = QuotationRequestStatus.CONVERTING_TO_ORDER;
      await requests.save(request);
      await manager.getRepository(QuotationRequestEvent).save({
        requestId,
        actorId: customerId,
        actorRole: 'user',
        action: 'OFFER_ACCEPTED',
        metadata: { offerId, fulfillment: method },
      });
      const business = await manager
        .getRepository(Business)
        .findOneBy({ id: offer.businessId });
      if (!business)
        throw new ConflictException('El negocio ya no esta disponible.');
      return {
        request: this.withoutPrivateLocation(request),
        offer,
        alreadyConverted: false,
        orderInput: this.toOrderInput(request, offer, business),
      };
    });
    await this.recipients.update(
      { requestId },
      { status: QuotationRecipientStatus.CLOSED },
    );
    const selectedBusinessId = result.offer?.businessId;
    const recipientBusinessIds = await this.recipientBusinessIds(requestId);
    await this.realtime.publish({
      event: 'quotationOfferAccepted',
      eventId: `quotation:offer-accepted:${result.offer?.id ?? offerId}`,
      userId: customerId,
      businessIds: selectedBusinessId ? [selectedBusinessId] : [],
      payload: {
        requestId,
        offerId: result.offer?.id,
        businessId: selectedBusinessId,
        status: result.request.status,
      },
    });
    const closedBusinessIds = recipientBusinessIds.filter(
      (businessId) => businessId !== selectedBusinessId,
    );
    if (closedBusinessIds.length) {
      await this.realtime.publish({
        event: 'quotationClosed',
        eventId: `quotation:offer-closed:${result.offer?.id ?? offerId}`,
        businessIds: closedBusinessIds,
        payload: { requestId, status: result.request.status },
      });
    }
    return result;
  }

  async markConverted(customerId: string, requestId: string, orderId: string) {
    const request = await this.owned(customerId, requestId);
    if (request.orderId && request.orderId !== orderId) {
      throw new ConflictException('La solicitud ya tiene un pedido.');
    }
    request.orderId = orderId;
    request.status = QuotationRequestStatus.CONVERTED_TO_ORDER;
    await this.requests.save(request);
    await this.event(requestId, customerId, 'user', 'ORDER_CREATED', {
      orderId,
    });
    const acceptedOffer = request.acceptedOfferId
      ? await this.offers.findOneBy({ id: request.acceptedOfferId })
      : null;
    await this.realtime.publish({
      event: 'quotationOfferAccepted',
      eventId: `quotation:offer-accepted:${acceptedOffer?.id ?? request.acceptedOfferId}`,
      userId: customerId,
      businessIds: acceptedOffer?.businessId ? [acceptedOffer.businessId] : [],
      payload: {
        requestId,
        offerId: acceptedOffer?.id,
        businessId: acceptedOffer?.businessId,
        orderId,
        status: request.status,
      },
    });
    return request;
  }

  async partnerList(businessIds: string[], query: any = {}) {
    this.assertBusinessIds(businessIds);
    const selectedBusinessIds = query.businessId
      ? [this.ownedBusinessId(businessIds, query.businessId)]
      : businessIds;
    const rows = await this.recipients.find({
      where: {
        businessId: In(selectedBusinessIds),
        ...(query.recipientStatus ? { status: query.recipientStatus } : {}),
      },
      relations: { request: { attributes: true } },
      order: { deliveredAt: 'DESC' },
    });
    const ownOffers = rows.length
      ? await this.offers.find({
          where: {
            requestId: In(rows.map((row) => row.requestId)),
            businessId: In(selectedBusinessIds),
          },
        })
      : [];
    const offerByRecipient = new Map(
      ownOffers.map((offer) => [
        `${offer.requestId}:${offer.businessId}`,
        offer,
      ]),
    );
    const signedImages = new Map(
      await Promise.all(
        rows.map(
          async (row) =>
            [
              row.requestId,
              await this.recognition.signedRequestImages(
                row.requestId,
                'partner',
              ),
            ] as const,
        ),
      ),
    );
    const search = normalizeRecognitionText(query.q);
    const hasOwnOffer =
      query.hasOwnOffer === true || String(query.hasOwnOffer) === 'true';
    const filtered = rows
      .map((row) => ({
        ...this.partnerView(row.request, row),
        images: signedImages.get(row.requestId) ?? [],
        ownOffer: this.offerWithImage(
          offerByRecipient.get(`${row.requestId}:${row.businessId}`),
        ),
      }))
      .filter((item) => !hasOwnOffer || item.ownOffer)
      .filter(
        (item) =>
          !query.requestStatus ||
          String(item.status).toLowerCase() ===
            String(query.requestStatus).toLowerCase(),
      )
      .filter(
        (item) =>
          !search ||
          normalizeRecognitionText(
            `${item.title} ${item.categoryName} ${item.subcategoryName}`,
          ).includes(search),
      );
    const pageSize = this.limit(query);
    const page = Math.max(1, Number(query.page ?? 1));
    const offset =
      query.offset === undefined ? (page - 1) * pageSize : this.offset(query);
    return {
      items: filtered.slice(offset, offset + pageSize),
      total: filtered.length,
      page,
      pageSize,
      limit: pageSize,
      offset,
    };
  }

  async partnerDetail(
    businessIds: string[],
    requestId: string,
    businessId?: string,
  ) {
    const recipient = await this.recipientFor(
      businessIds,
      requestId,
      businessId,
    );
    if (!recipient.readAt) {
      recipient.readAt = new Date();
      recipient.status = QuotationRecipientStatus.VIEWED;
      await this.recipients.save(recipient);
    }
    const ownOffer = await this.offers.findOneBy({
      requestId,
      businessId: recipient.businessId,
    });
    return {
      ...this.partnerView(recipient.request, recipient),
      images: await this.recognition.signedRequestImages(requestId, 'partner'),
      ownOffer: this.offerWithImage(ownOffer),
    };
  }

  async createPartnerOffer(
    businessIds: string[],
    requestId: string,
    businessId: string | undefined,
    input: any,
  ) {
    const recipient = await this.recipientFor(
      businessIds,
      requestId,
      businessId,
    );
    const request = recipient.request;
    if (
      ![
        QuotationRequestStatus.PUBLISHED,
        QuotationRequestStatus.RECEIVING_OFFERS,
      ].includes(request.status) ||
      !request.expiresAt ||
      request.expiresAt <= new Date()
    ) {
      throw new ConflictException('La solicitud ya no acepta ofertas.');
    }
    const business = await this.dataSource.getRepository(Business).findOneBy({
      id: recipient.businessId,
      isActive: true,
      isApproved: true,
      acceptsRequests: true,
    });
    if (!business)
      throw new ForbiddenException(
        'El negocio no puede ofertar en este momento.',
      );
    if (
      (await this.isPharmacyRequest(request)) &&
      !business.isPharmacyAuthorized
    ) {
      throw new ForbiddenException(
        'Solo una farmacia autorizada puede responder esta solicitud.',
      );
    }
    const responseType = this.offerResponseType(input.responseType);
    const productName = String(input.productName ?? '')
      .trim()
      .slice(0, 180);
    if (!productName) {
      throw new BadRequestException('Indica el producto ofrecido.');
    }
    const unitPrice = this.positive(input.unitPrice);
    const quantity = this.positive(input.availableQuantity);
    if (quantity < request.quantity)
      throw new BadRequestException('La cantidad disponible es insuficiente.');
    const totalPrice = Number((unitPrice * request.quantity).toFixed(2));
    const expiresAt = new Date(
      input.expiresAt ??
        Math.min(request.expiresAt.getTime(), Date.now() + 6 * 3_600_000),
    );
    if (
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt <= new Date() ||
      expiresAt > request.expiresAt
    ) {
      throw new BadRequestException('La vigencia de la oferta no es valida.');
    }
    const existing = await this.offers.findOneBy({
      requestId,
      businessId: business.id,
    });
    if (existing?.status === BusinessQuotationStatus.ACCEPTED)
      throw new ConflictException('La oferta aceptada no se puede editar.');
    const status =
      input.publish === false
        ? BusinessQuotationStatus.DRAFT
        : BusinessQuotationStatus.PUBLISHED;
    const offer = await this.offers.save(
      this.offers.create({
        ...(existing ?? {}),
        requestId,
        businessId: business.id,
        businessName: business.name,
        productName,
        // Only a dedicated authenticated upload may assign a private key.
        imageStorageKey: existing?.imageStorageKey ?? null,
        brand: this.optional(input.brand),
        model: this.optional(input.model),
        code: this.optional(input.code),
        presentation: this.optional(input.presentation),
        condition: String(input.condition ?? 'new').slice(0, 40),
        compatibility: this.optional(input.compatibility),
        unitPrice,
        availableQuantity: quantity,
        totalPrice,
        preparationMinutes: Math.max(
          0,
          Math.min(1440, Number(input.preparationMinutes ?? 0)),
        ),
        pickupAvailable: input.pickupAvailable !== false,
        deliveryAvailable: input.deliveryAvailable !== false,
        notes: String(input.notes ?? '').slice(0, 2000),
        warranty: this.optional(input.warranty),
        matchType: this.matchType(input.matchType),
        responseType,
        status,
        expiresAt,
      }),
    );
    recipient.status = QuotationRecipientStatus.RESPONDED;
    recipient.responseType = responseType;
    recipient.responseMessage = this.optional(input.notes);
    recipient.respondedAt = new Date();
    await this.recipients.save(recipient);
    request.offerCount = await this.offers.countBy({
      requestId,
      status: BusinessQuotationStatus.PUBLISHED,
    });
    await this.requests.save(request);
    const notificationEvent = await this.event(
      requestId,
      business.id,
      'business',
      existing ? 'OFFER_UPDATED' : 'OFFER_CREATED',
    );
    if (offer.status === BusinessQuotationStatus.PUBLISHED) {
      await this.realtime.publish({
        event: existing ? 'quotationResponseUpdated' : 'quotationOfferCreated',
        eventId: `${notificationEvent.id}:${existing ? 'quotationResponseUpdated' : 'quotationOfferCreated'}`,
        userId: request.customerId,
        businessIds: [business.id],
        payload: {
          requestId,
          offerId: offer.id,
          businessId: business.id,
          responseType: offer.responseType,
          status: offer.status,
        },
      });
    }
    return offer;
  }

  async updatePartnerOffer(
    businessIds: string[],
    offerId: string,
    businessId: string | undefined,
    input: any,
  ) {
    const selectedBusinessId = this.ownedBusinessId(businessIds, businessId);
    const offer = await this.offers.findOne({
      where: { id: offerId },
      relations: { request: true },
    });
    if (!offer || offer.businessId !== selectedBusinessId)
      throw new NotFoundException('Oferta no encontrada.');
    return this.createPartnerOffer(
      businessIds,
      offer.requestId,
      selectedBusinessId,
      input,
    );
  }

  async withdrawPartnerOffer(
    businessIds: string[],
    offerId: string,
    businessId?: string,
    reason?: string,
  ) {
    this.assertBusinessIds(businessIds);
    const selectedBusinessId = this.ownedBusinessId(businessIds, businessId);
    const safeReason = String(reason ?? '')
      .trim()
      .slice(0, 1000);
    const result = await this.dataSource.transaction(async (manager) => {
      const offers = manager.getRepository(BusinessQuotation);
      const offer = await offers
        .createQueryBuilder('offer')
        .setLock('pessimistic_write')
        .where('offer.id = :offerId', { offerId })
        .getOne();
      if (!offer || offer.businessId !== selectedBusinessId) {
        throw new NotFoundException('Oferta no encontrada.');
      }
      if (offer.status === BusinessQuotationStatus.ACCEPTED) {
        throw new ConflictException('La oferta aceptada no se puede retirar.');
      }
      if (offer.status === BusinessQuotationStatus.WITHDRAWN) {
        const request = await manager
          .getRepository(QuotationRequest)
          .findOneBy({ id: offer.requestId });
        return { offer, request };
      }
      if (
        ![
          BusinessQuotationStatus.DRAFT,
          BusinessQuotationStatus.PUBLISHED,
        ].includes(offer.status)
      ) {
        throw new ConflictException('La oferta ya no se puede retirar.');
      }
      offer.status = BusinessQuotationStatus.WITHDRAWN;
      await offers.save(offer);
      const recipients = manager.getRepository(QuotationRequestRecipient);
      const recipient = await recipients.findOneBy({
        requestId: offer.requestId,
        businessId: offer.businessId,
      });
      if (recipient) {
        recipient.status = QuotationRecipientStatus.VIEWED;
        recipient.responseType = 'withdrawn';
        recipient.responseMessage = safeReason || null;
        recipient.respondedAt = new Date();
        await recipients.save(recipient);
      }
      const requests = manager.getRepository(QuotationRequest);
      const request = await requests.findOneBy({ id: offer.requestId });
      if (request) {
        request.offerCount = await offers.countBy({
          requestId: offer.requestId,
          status: BusinessQuotationStatus.PUBLISHED,
        });
        await requests.save(request);
      }
      return { offer, request };
    });
    const notificationEvent = await this.event(
      result.offer.requestId,
      result.offer.businessId,
      'business',
      'OFFER_WITHDRAWN',
      { reason: safeReason },
    );
    await this.realtime.publish({
      event: 'quotationResponseUpdated',
      eventId: `${notificationEvent.id}:quotationResponseUpdated`,
      userId: result.request?.customerId,
      businessIds: [result.offer.businessId],
      payload: {
        requestId: result.offer.requestId,
        offerId: result.offer.id,
        businessId: result.offer.businessId,
        status: result.offer.status,
      },
    });
    return result.offer;
  }

  async markRecipient(
    businessIds: string[],
    requestId: string,
    businessId: string | undefined,
    action: 'unavailable' | 'report' | 'needs_more_info',
    reason?: string,
  ) {
    this.assertBusinessIds(businessIds);
    const selectedBusinessId = this.ownedBusinessId(businessIds, businessId);
    const safeReason = String(reason ?? '')
      .trim()
      .slice(0, 1000);
    const recipient = await this.dataSource.transaction(async (manager) => {
      const recipients = manager.getRepository(QuotationRequestRecipient);
      const locked = await recipients
        .createQueryBuilder('recipient')
        .innerJoinAndSelect('recipient.request', 'request')
        .setLock('pessimistic_write')
        .where('recipient.requestId = :requestId', { requestId })
        .andWhere('recipient.businessId = :businessId', {
          businessId: selectedBusinessId,
        })
        .getOne();
      if (!locked) throw new NotFoundException('Solicitud no encontrada.');
      if (
        ![
          QuotationRequestStatus.PUBLISHED,
          QuotationRequestStatus.RECEIVING_OFFERS,
        ].includes(locked.request.status) ||
        !locked.request.expiresAt ||
        locked.request.expiresAt <= new Date()
      ) {
        throw new ConflictException('La solicitud ya no admite respuestas.');
      }
      const offers = manager.getRepository(BusinessQuotation);
      const ownOffer = await offers.findOneBy({
        requestId,
        businessId: locked.businessId,
      });
      if (ownOffer?.status === BusinessQuotationStatus.ACCEPTED) {
        throw new ConflictException(
          'La oferta aceptada ya no se puede cambiar.',
        );
      }
      if (
        action !== 'needs_more_info' &&
        ownOffer &&
        [
          BusinessQuotationStatus.DRAFT,
          BusinessQuotationStatus.PUBLISHED,
        ].includes(ownOffer.status)
      ) {
        ownOffer.status = BusinessQuotationStatus.WITHDRAWN;
        await offers.save(ownOffer);
        locked.request.offerCount = await offers.countBy({
          requestId,
          status: BusinessQuotationStatus.PUBLISHED,
        });
        await manager.getRepository(QuotationRequest).save(locked.request);
      }
      locked.status =
        action === 'report'
          ? QuotationRecipientStatus.REPORTED
          : action === 'unavailable'
            ? QuotationRecipientStatus.UNAVAILABLE
            : QuotationRecipientStatus.RESPONDED;
      locked.responseType = action;
      locked.responseMessage = safeReason || null;
      locked.respondedAt = new Date();
      return recipients.save(locked);
    });
    const notificationEvent = await this.event(
      requestId,
      recipient.businessId,
      'business',
      action.toUpperCase(),
      { reason: safeReason.slice(0, 500) },
    );
    await this.realtime.publish({
      event: 'quotationResponseUpdated',
      eventId: `${notificationEvent.id}:quotationResponseUpdated`,
      userId: recipient.request.customerId,
      businessIds: [recipient.businessId],
      payload: {
        requestId,
        businessId: recipient.businessId,
        responseType: action,
        status: recipient.status,
      },
    });
    return recipient;
  }

  async adminDemand(query: any = {}) {
    const pageSize = this.limit(query);
    const page = Math.max(1, Number(query.page ?? 1));
    const offset =
      query.offset === undefined ? (page - 1) * pageSize : this.offset(query);
    const qb = this.demands
      .createQueryBuilder('report')
      .orderBy('report.lastRequestedAt', 'DESC')
      .skip(offset)
      .take(pageSize);
    if (query.status) {
      qb.andWhere('report.status = :status', { status: query.status });
    }
    if (String(query.zone ?? '').trim()) {
      qb.andWhere('report.approximateZone ILIKE :zone', {
        zone: `%${String(query.zone).trim()}%`,
      });
    }
    if (String(query.q ?? '').trim()) {
      qb.andWhere(
        '(report.groupingKey ILIKE :search OR report.reason ILIKE :search OR report.suggestedCategoryName ILIKE :search)',
        { search: `%${String(query.q).trim()}%` },
      );
    }
    const [items, total] = await qb.getManyAndCount();
    return { items, total, page, pageSize };
  }

  async adminDemandDetail(id: string) {
    const report = await this.demands.findOneBy({ id });
    if (!report) throw new NotFoundException('Informe no encontrado.');
    const request = await this.requests.findOne({
      where: { id: report.requestId },
      relations: { attributes: true },
    });
    const matchDiagnostics = request
      ? await this.dataSource
          .getRepository(QuotationBusinessMatchDiagnostic)
          .find({
            where: { requestId: request.id },
            order: { included: 'DESC', score: 'DESC' },
          })
      : [];
    return {
      requestId: report.requestId,
      report,
      matchDiagnostics,
      request: request
        ? {
            ...request,
            images: await this.recognition.signedRequestImages(
              request.id,
              'admin',
            ),
          }
        : null,
    };
  }

  async adminDemandStats() {
    const withoutOffers = this.requests
      .createQueryBuilder('request')
      .leftJoin('request.offers', 'offer')
      .where('request.publishedAt IS NOT NULL')
      .andWhere('offer.id IS NULL')
      .getCount();
    const withoutResponses = this.requests
      .createQueryBuilder('request')
      .leftJoin(
        'request.recipients',
        'response',
        'response.responseType IS NOT NULL',
      )
      .where('request.publishedAt IS NOT NULL')
      .andWhere('request.recipientCount > 0')
      .andWhere('response.id IS NULL')
      .getCount();
    const [
      total,
      open,
      unmatched,
      converted,
      requestsWithoutOffers,
      requestsWithoutResponses,
      unavailableResponses,
    ] = await Promise.all([
      this.requests.count(),
      this.demands.countBy({ status: UncoveredDemandStatus.NEW }),
      this.requests.countBy({ status: QuotationRequestStatus.UNMATCHED }),
      this.requests.countBy({
        status: QuotationRequestStatus.CONVERTED_TO_ORDER,
      }),
      withoutOffers,
      withoutResponses,
      // responseType remains available after a request closes, while the
      // recipient row is unique per request and business. This avoids
      // inflating demand statistics when an audited action is retried.
      this.recipients.countBy({ responseType: 'unavailable' }),
    ]);
    return {
      totalRequests: total,
      openReports: open,
      unmatchedRequests: unmatched,
      requestsWithoutOffers,
      requestsWithoutResponses,
      convertedRequests: converted,
      unavailableResponses,
      conversionRate: total ? converted / total : 0,
    };
  }

  async updateDemand(id: string, action: string, input: any) {
    const report = await this.demands.findOneBy({ id });
    if (!report) throw new NotFoundException('Informe no encontrado.');
    input ??= {};
    if (action === 'assign-category') {
      report.suggestedCategoryId = input.categoryId;
      report.suggestedCategoryName = input.categoryName;
      report.suggestedSubcategoryId = input.subcategoryId ?? null;
      report.suggestedSubcategoryName = input.subcategoryName ?? null;
      report.status = UncoveredDemandStatus.ASSIGNED;
      await this.requests.update(report.requestId, {
        categoryId: report.suggestedCategoryId,
        categoryName: report.suggestedCategoryName,
        subcategoryId: report.suggestedSubcategoryId,
        subcategoryName: report.suggestedSubcategoryName,
        status: QuotationRequestStatus.UNDER_ADMIN_REVIEW,
      });
    } else if (action === 'reject') {
      report.status = UncoveredDemandStatus.REJECTED;
    } else if (action === 'reprocess') {
      report.status = UncoveredDemandStatus.REVIEWING;
    } else {
      throw new BadRequestException('Accion no valida.');
    }
    report.adminNotes = this.optional(input.notes);
    await this.demands.save(report);
    if (action !== 'reprocess') return report;

    if (!report.suggestedCategoryId && !report.suggestedCategoryName) {
      throw new BadRequestException(
        'Asigna una categoria antes de reprocesar la demanda.',
      );
    }
    const request = await this.requests.findOneBy({ id: report.requestId });
    if (!request) throw new NotFoundException('Solicitud no encontrada.');
    request.categoryId = report.suggestedCategoryId;
    request.categoryName = report.suggestedCategoryName;
    request.subcategoryId = report.suggestedSubcategoryId;
    request.subcategoryName = report.suggestedSubcategoryName;
    request.status = QuotationRequestStatus.DRAFT;
    await this.requests.save(request);
    const result = await this.publish(request.customerId, request.id, {
      expiresInHours: 24,
      radiusKm: request.radiusKm,
    });
    report.status =
      result.status === QuotationRequestStatus.UNMATCHED
        ? UncoveredDemandStatus.NEW
        : UncoveredDemandStatus.RESOLVED;
    return this.demands.save(report);
  }

  private async matchBusinesses(request: QuotationRequest) {
    const businesses = await this.dataSource.getRepository(Business).find({
      where: { isActive: true, isApproved: true, acceptsRequests: true },
      relations: { products: true, schedules: true },
    });
    const categoryEntity = request.categoryId
      ? await this.dataSource
          .getRepository(Category)
          .findOneBy({ id: request.categoryId })
      : null;
    const subcategoryEntity = request.subcategoryId
      ? await this.dataSource
          .getRepository(Category)
          .findOneBy({ id: request.subcategoryId })
      : null;
    const category = normalizeRecognitionText(
      categoryEntity?.name ?? request.categoryName,
    );
    const pharmacyRequest = await this.isPharmacyRequest(request);
    const subcategory = normalizeRecognitionText(request.subcategoryName);
    const title = normalizeRecognitionText(request.title);
    const requestAttributes = await this.attributes.findBy({
      requestId: request.id,
    });
    const specialtyAttributes: Record<string, unknown> = {};
    for (const attribute of requestAttributes) {
      const value =
        attribute.value && typeof attribute.value === 'object'
          ? ((attribute.value as any).id ??
            (attribute.value as any).value ??
            attribute.value)
          : attribute.value;
      specialtyAttributes[attribute.fieldKey] = value;
    }
    specialtyAttributes.vehicleBrand ??=
      specialtyAttributes.brandId ?? specialtyAttributes.brand;
    specialtyAttributes.vehicleModel ??=
      specialtyAttributes.modelId ?? specialtyAttributes.model;
    specialtyAttributes.vehicleType ??= specialtyAttributes.vehicle_type;
    specialtyAttributes.fuelType ??=
      specialtyAttributes.fuel ?? specialtyAttributes.fuel_type;
    specialtyAttributes.vehicleYear ??=
      specialtyAttributes.year ?? specialtyAttributes.vehicle_year;
    const businessTypeCode = categoryEntity?.businessTypeCode ?? null;
    const repairsRequest = businessTypeCode === 'REPAIRS_TOOLS';
    const areaCode = this.requestAreaCode(
      categoryEntity?.code,
      request.categoryName,
      request.subcategoryName,
    );
    const specialties = businesses.length
      ? await this.dataSource.getRepository(BusinessSpecialty).findBy({
          businessId: In(businesses.map((business) => business.id)),
          isActive: true,
        })
      : [];
    const specialtyByBusiness = new Map<string, BusinessSpecialty[]>();
    for (const specialty of specialties) {
      specialtyByBusiness.set(specialty.businessId, [
        ...(specialtyByBusiness.get(specialty.businessId) ?? []),
        specialty,
      ]);
    }
    const maxRecipients = Number(
      this.config.get<string>('QUOTATION_MAX_RECIPIENTS', '20'),
    );
    const minimumScore = Number(
      this.config.get<string>('QUOTATION_MIN_BUSINESS_MATCH_SCORE', '0.45'),
    );
    const decisions = businesses.map((business) => {
      const reasons: string[] = [];
      const exclusions: string[] = [];
      let score = 0;
      if (pharmacyRequest && !business.isPharmacyAuthorized) {
        exclusions.push('pharmacy_authorization_required');
      }
      const businessCategory = normalizeRecognitionText(business.category);
      if (businessTypeCode) {
        if (business.businessTypeCode === businessTypeCode) {
          score += 0.5;
          reasons.push('business_type');
        } else {
          exclusions.push('business_type');
        }
      } else if (
        category &&
        (businessCategory.includes(category) ||
          category.includes(businessCategory))
      ) {
        score += 0.5;
        reasons.push('category');
      } else {
        exclusions.push('category');
      }

      const distanceKm = this.distanceKm(
        request.privateLatitude,
        request.privateLongitude,
        business.latitude,
        business.longitude,
      );
      if (distanceKm != null && distanceKm > request.radiusKm) {
        exclusions.push('request_radius');
      }

      if (repairsRequest && !exclusions.includes('business_type')) {
        const candidates = (specialtyByBusiness.get(business.id) ?? []).filter(
          (specialty) =>
            !areaCode || normalizeCatalogText(specialty.areaCode) === areaCode,
        );
        if (!candidates.length) {
          exclusions.push('specialty_missing');
        } else {
          const evaluated = candidates.map((specialty) => {
            const result = evaluateSpecialty(specialty, specialtyAttributes);
            const outsideCoverage =
              distanceKm != null &&
              distanceKm > Number(specialty.coverageRadiusKm);
            const requestedCategories = [
              categoryEntity?.id,
              categoryEntity?.code,
              categoryEntity?.name,
              subcategoryEntity?.id,
              subcategoryEntity?.code,
              subcategoryEntity?.name,
            ]
              .filter(Boolean)
              .map(normalizeCatalogText);
            const specialtyCategories = (specialty.productCategories ?? [])
              .map(normalizeCatalogText)
              .filter(Boolean);
            const categoryCovered =
              specialtyCategories.length === 0 ||
              specialtyCategories.some((entry) =>
                requestedCategories.includes(entry),
              );
            const fulfillmentCovered =
              request.initialFulfillment === 'pickup'
                ? specialty.pickupAvailable
                : request.initialFulfillment === 'delivery'
                  ? specialty.deliveryAvailable
                  : specialty.pickupAvailable || specialty.deliveryAvailable;
            return {
              ...result,
              specialty,
              reasons: [
                ...result.reasons,
                ...(specialtyCategories.length && categoryCovered
                  ? ['product_category']
                  : []),
                ...(fulfillmentCovered ? ['fulfillment'] : []),
              ],
              exclusions: [
                ...result.exclusions,
                ...(outsideCoverage ? ['specialty_radius'] : []),
                ...(!categoryCovered ? ['product_category'] : []),
                ...(!fulfillmentCovered ? ['fulfillment'] : []),
              ],
              compatible:
                result.compatible &&
                !outsideCoverage &&
                categoryCovered &&
                fulfillmentCovered,
            };
          });
          const compatible = evaluated.find((entry) => entry.compatible);
          if (compatible) {
            score += 0.25;
            reasons.push('specialty', ...compatible.reasons);
          } else {
            exclusions.push(
              ...new Set(evaluated.flatMap((entry) => entry.exclusions)),
            );
          }
        }
      }
      const relatedProducts = (business.products ?? []).filter(
        (product: Product) => {
          const text = normalizeRecognitionText(
            `${product.name} ${product.categoryName} ${product.subcategoryName}`,
          );
          return (
            (subcategory && text.includes(subcategory)) ||
            title
              .split(' ')
              .some((token) => token.length >= 4 && text.includes(token))
          );
        },
      );
      if (relatedProducts.length) {
        score += repairsRequest ? 0.08 : subcategory ? 0.25 : 0.15;
        reasons.push('catalog');
      }
      if (business.isOpen) {
        score += 0.05;
        reasons.push('open');
      }
      if (distanceKm != null && distanceKm <= request.radiusKm) {
        score += 0.1 * (1 - distanceKm / Math.max(request.radiusKm, 0.1));
        reasons.push('distance');
      } else if (
        request.approximateZone &&
        normalizeRecognitionText(request.approximateZone) ===
          normalizeRecognitionText(business.zone)
      ) {
        score += 0.08;
        reasons.push('zone');
      }
      const boundedScore = Math.min(1, score);
      const included = exclusions.length === 0 && boundedScore >= minimumScore;
      if (!included && !exclusions.length) exclusions.push('minimum_score');
      return {
        business,
        score: boundedScore,
        reasons: [...new Set(reasons)],
        exclusions: [...new Set(exclusions)],
        distanceKm,
        included,
      };
    });
    const ranked = decisions
      .filter((entry) => entry.included)
      .sort((a, b) => b.score - a.score);
    const chosen = ranked.slice(0, maxRecipients);
    const chosenIds = new Set(chosen.map((entry) => entry.business.id));
    for (const decision of ranked) {
      if (!chosenIds.has(decision.business.id)) {
        decision.included = false;
        decision.exclusions.push('recipient_limit');
      }
    }
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(
        QuotationBusinessMatchDiagnostic,
      );
      await repository.delete({ requestId: request.id });
      if (decisions.length) {
        await repository.save(
          decisions.map((decision) =>
            repository.create({
              requestId: request.id,
              businessId: decision.business.id,
              included: decision.included,
              score: decision.score,
              reasons: decision.reasons,
              exclusions: decision.exclusions,
              distanceKm: decision.distanceKm,
            }),
          ),
        );
      }
    });
    return chosen;
  }

  private async markUnmatched(request: QuotationRequest, reason: string) {
    request.status = QuotationRequestStatus.UNMATCHED;
    request.recipientCount = 0;
    await this.requests.save(request);
    const terms = this.stringList([
      request.title,
      request.categoryName,
      request.subcategoryName,
    ]);
    const groupingKey = normalizeRecognitionText(
      [request.barcode, request.categoryName, request.subcategoryName, ...terms]
        .filter(Boolean)
        .join('|'),
    ).slice(0, 300);
    const sameRequest = await this.demands.findOneBy({ requestId: request.id });
    const existing =
      sameRequest ??
      (await this.demands.findOne({
        where: {
          groupingKey,
          approximateZone: request.approximateZone,
        },
        order: { lastRequestedAt: 'DESC' },
      }));
    const isSimilarNewRequest = Boolean(
      existing && existing.requestId !== request.id,
    );
    await this.demands.save(
      this.demands.create({
        ...(existing ?? {}),
        requestId: existing?.requestId ?? request.id,
        reason,
        groupingKey,
        suggestedCategoryId: request.categoryId,
        suggestedCategoryName: request.categoryName,
        suggestedSubcategoryId: request.subcategoryId,
        suggestedSubcategoryName: request.subcategoryName,
        approximateZone: request.approximateZone,
        frequentTerms: this.stringList([
          ...(existing?.frequentTerms ?? []),
          ...terms,
        ]),
        similarRequestCount:
          (existing?.similarRequestCount ?? 1) + (isSimilarNewRequest ? 1 : 0),
        firstRequestedAt: existing?.firstRequestedAt ?? new Date(),
        lastRequestedAt: new Date(),
        status: existing?.status ?? UncoveredDemandStatus.NEW,
      }),
    );
    const subscriptions = this.dataSource.getRepository(
      UncoveredDemandSubscription,
    );
    const subscription = await subscriptions.findOneBy({
      customerId: request.customerId,
      groupingKey,
    });
    if (!subscription) {
      await subscriptions.save(
        subscriptions.create({
          customerId: request.customerId,
          groupingKey,
          active: true,
        }),
      );
    }
    const notificationEvent = await this.event(
      request.id,
      request.customerId,
      'system',
      'REQUEST_UNMATCHED',
      { reason },
    );
    await this.realtime.publish({
      event: 'quotationClosed',
      eventId: `${notificationEvent.id}:quotationClosed`,
      userId: request.customerId,
      businessIds: await this.recipientBusinessIds(request.id),
      admin: true,
      payload: { requestId: request.id, status: request.status },
    });
  }

  private async flagUnknownProductCode(request: QuotationRequest) {
    if (!request.barcode) return;
    const existing = await this.demands.findOneBy({ requestId: request.id });
    if (existing) return;
    const now = new Date();
    await this.demands.save(
      this.demands.create({
        requestId: request.id,
        reason: 'unknown_product_code',
        groupingKey: `code:${request.barcode}`.slice(0, 300),
        suggestedCategoryId: request.categoryId,
        suggestedCategoryName: request.categoryName,
        suggestedSubcategoryId: request.subcategoryId,
        suggestedSubcategoryName: request.subcategoryName,
        approximateZone: request.approximateZone,
        frequentTerms: [request.barcode, request.title].filter(Boolean),
        similarRequestCount: 1,
        firstRequestedAt: now,
        lastRequestedAt: now,
        status: UncoveredDemandStatus.NEW,
      }),
    );
    await this.event(
      request.id,
      request.customerId,
      'system',
      'UNKNOWN_PRODUCT_CODE_REVIEW_CREATED',
      { barcode: request.barcode },
    );
  }

  private async replaceAttributes(requestId: string, values: any) {
    if (!Array.isArray(values)) return;
    if (values.length > 80) {
      throw new BadRequestException('Demasiados atributos en la solicitud.');
    }
    const request = await this.requests.findOneBy({ id: requestId });
    if (!request) throw new NotFoundException('Solicitud no encontrada.');
    const selection = await this.canonicalCategories(
      request.categoryId,
      request.subcategoryId,
    );
    const fields = await this.dynamicFieldsFor(
      selection.category,
      selection.subcategory,
    );
    const byKey = new Map(fields.map((field) => [field.fieldKey, field]));
    const byId = new Map(fields.map((field) => [field.id, field]));
    const rowsByKey = new Map<string, QuotationRequestAttribute>();
    for (const raw of values) {
      const entry = raw && typeof raw === 'object' ? raw : {};
      const suppliedKey = String(entry.fieldKey ?? '').trim();
      const suppliedId = String(entry.fieldId ?? '').trim();
      const field = suppliedKey
        ? byKey.get(suppliedKey)
        : suppliedId
          ? byId.get(suppliedId)
          : undefined;
      if (fields.length && !field) {
        throw new BadRequestException(
          `El atributo ${suppliedKey || suppliedId || 'sin clave'} no pertenece al formulario.`,
        );
      }
      const fieldKey = field?.fieldKey ?? this.safeFieldKey(suppliedKey);
      if (!fieldKey) {
        throw new BadRequestException(
          'Cada atributo requiere una clave válida.',
        );
      }
      rowsByKey.set(
        fieldKey,
        this.attributes.create({
          requestId,
          fieldKey,
          label: (field?.label ?? fieldKey).slice(0, 120),
          value: entry.value,
          source: String(entry.source ?? 'manual').slice(0, 30),
          confirmed: entry.confirmed !== false,
        }),
      );
    }
    const rows = [...rowsByKey.values()];
    await this.attributes.delete({ requestId });
    if (rows.length) await this.attributes.save(rows);
  }

  private async assertPublishable(request: QuotationRequest) {
    const analysis = request.analysisId
      ? await this.dataSource
          .getRepository(VisualRecognitionAnalysis)
          .findOneBy({ id: request.analysisId, customerId: request.customerId })
      : null;
    if (analysis?.status === VisualAnalysisStatus.BLOCKED) {
      await this.blockRequest(request, 'blocked_visual_analysis');
      throw new ForbiddenException(
        'La solicitud requiere revision y no puede publicarse.',
      );
    }

    if (!String(request.title ?? '').trim()) {
      throw new BadRequestException('La solicitud requiere un título.');
    }
    const selection = await this.canonicalCategories(
      request.categoryId,
      request.subcategoryId,
    );
    request.categoryId = selection.category?.id ?? (null as any);
    request.categoryName = selection.category?.name ?? (null as any);
    request.subcategoryId = selection.subcategory?.id ?? (null as any);
    request.subcategoryName = selection.subcategory?.name ?? (null as any);
    await this.requests.save(request);

    const attributes = await this.attributes.findBy({ requestId: request.id });
    const fields = await this.dynamicFieldsFor(
      selection.category,
      selection.subcategory,
    );
    if (fields.length) {
      const byKey = new Map(fields.map((field) => [field.fieldKey, field]));
      const unknown = attributes.filter((entry) => !byKey.has(entry.fieldKey));
      if (unknown.length) {
        throw new BadRequestException({
          message: 'Hay atributos que no pertenecen al formulario actual.',
          errors: unknown.map((entry) => ({
            fieldKey: entry.fieldKey,
            message: 'Atributo no permitido.',
          })),
        });
      }
      const values = new Map(
        attributes.map((entry) => [entry.fieldKey, entry.value]),
      );
      const errors: Array<{ fieldKey: string; message: string }> = [];
      for (const field of fields) {
        if (!this.dependencySatisfied(field.dependencies, values)) continue;
        const value = values.get(field.fieldKey);
        for (const message of await this.validateDynamicValue(
          field,
          value,
          values,
        )) {
          errors.push({ fieldKey: field.fieldKey, message });
        }
      }
      if (errors.length) {
        throw new BadRequestException({
          message: 'Completa correctamente los campos del formulario.',
          errors,
        });
      }
      const changed = attributes.filter(
        (entry) => entry.label !== byKey.get(entry.fieldKey)?.label,
      );
      if (changed.length) {
        await this.attributes.save(
          changed.map((entry) => {
            entry.label = byKey.get(entry.fieldKey)!.label;
            return entry;
          }),
        );
      }
    }
    const searchableText = normalizeRecognitionText(
      [
        request.title,
        request.description,
        request.categoryName,
        request.subcategoryName,
        ...request.detectedTexts,
        ...attributes.flatMap((entry) => [
          entry.label,
          String(entry.value ?? ''),
        ]),
      ].join(' '),
    );
    const exclusions = await this.dataSource
      .getRepository(RecognitionExclusionRule)
      .findBy({ isActive: true });
    const blocked = exclusions.some(
      (rule) =>
        rule.action === 'block' && searchableText.includes(rule.normalizedText),
    );
    if (blocked) {
      await this.blockRequest(request, 'blocked_manual_content');
      throw new ForbiddenException(
        'La solicitud contiene contenido que no puede publicarse.',
      );
    }
  }

  private async canonicalCategories(
    categoryId: unknown,
    subcategoryId: unknown,
  ): Promise<{ category: Category | null; subcategory: Category | null }> {
    const categoryKey = String(categoryId ?? '').trim();
    const subcategoryKey = String(subcategoryId ?? '').trim();
    const categories = this.dataSource.getRepository(Category);
    const category = categoryKey
      ? await categories.findOneBy({ id: categoryKey, isActive: true })
      : null;
    if (categoryKey && !category) {
      throw new BadRequestException(
        'La categoría seleccionada no existe o está inactiva.',
      );
    }
    if (subcategoryKey && !category) {
      throw new BadRequestException(
        'Selecciona una categoría antes de la subcategoría.',
      );
    }
    const subcategory = subcategoryKey
      ? await categories.findOneBy({ id: subcategoryKey, isActive: true })
      : null;
    if (subcategoryKey && !subcategory) {
      throw new BadRequestException(
        'La subcategoría seleccionada no existe o está inactiva.',
      );
    }
    if (subcategory) {
      const visited = new Set<string>();
      let cursor: Category | null = subcategory;
      let belongsToCategory = cursor.id === category!.id;
      while (
        !belongsToCategory &&
        cursor?.parentId &&
        !visited.has(cursor.id)
      ) {
        visited.add(cursor.id);
        if (cursor.parentId === category!.id) {
          belongsToCategory = true;
          break;
        }
        cursor = await categories.findOneBy({ id: cursor.parentId });
      }
      if (!belongsToCategory) {
        throw new BadRequestException(
          'La subcategoría no pertenece a la categoría seleccionada.',
        );
      }
    }
    return { category, subcategory };
  }

  private async dynamicFieldsFor(
    category: Category | null,
    subcategory: Category | null,
  ): Promise<DynamicCategoryField[]> {
    if (!category) return [];
    const categories = this.dataSource.getRepository(Category);
    const lineage: Category[] = [];
    const visited = new Set<string>();
    let cursor: Category | null = subcategory ?? category;
    while (cursor && !visited.has(cursor.id)) {
      if (!cursor.isActive) {
        throw new BadRequestException(
          'La categoría seleccionada pertenece a una rama inactiva.',
        );
      }
      visited.add(cursor.id);
      lineage.unshift(cursor);
      cursor = cursor.parentId
        ? await categories.findOneBy({ id: cursor.parentId })
        : null;
    }
    if (!lineage.some((entry) => entry.id === category.id)) {
      throw new BadRequestException(
        'La jerarquía de la categoría seleccionada no es válida.',
      );
    }
    const ids = lineage.map((entry) => entry.id);
    const fields = await this.dataSource
      .getRepository(DynamicCategoryField)
      .find({
        where: [{ categoryId: In(ids) }, { subcategoryId: In(ids) }],
        order: { sortOrder: 'ASC' },
      });
    const byKey = new Map<string, DynamicCategoryField>();
    for (const ancestor of lineage) {
      for (const field of fields) {
        if (
          field.categoryId === ancestor.id ||
          field.subcategoryId === ancestor.id
        ) {
          byKey.set(field.fieldKey, field);
        }
      }
    }
    return [...byKey.values()]
      .filter((field) => field.visible)
      .sort((left, right) => left.sortOrder - right.sortOrder);
  }

  private async validateDynamicValue(
    field: DynamicCategoryField,
    value: unknown,
    values: Map<string, unknown>,
  ): Promise<string[]> {
    if (this.emptyDynamicValue(value)) {
      return field.required ? ['Este campo es obligatorio.'] : [];
    }
    const errors: string[] = [];
    const type = String(field.fieldType ?? 'text').toLowerCase();
    if (type === 'number' || type === 'year') {
      const number = Number(value);
      if (
        !Number.isFinite(number) ||
        (type === 'year' && !Number.isInteger(number))
      ) {
        errors.push(
          type === 'year'
            ? 'Ingresa un año válido.'
            : 'Ingresa un número válido.',
        );
      } else {
        const minimum = field.minValue ?? (type === 'year' ? 1886 : null);
        const maximum =
          field.maxValue ??
          (type === 'year' ? new Date().getFullYear() + 2 : null);
        if (minimum != null && number < minimum) {
          errors.push(`El valor mínimo es ${minimum}.`);
        }
        if (maximum != null && number > maximum) {
          errors.push(`El valor máximo es ${maximum}.`);
        }
      }
    } else if (type === 'boolean') {
      if (
        ![true, false, 'true', 'false', 1, 0, '1', '0'].includes(value as any)
      ) {
        errors.push('Selecciona una opción válida de sí o no.');
      }
    } else if (
      type === 'single_select' ||
      type === 'brand' ||
      type === 'model'
    ) {
      const scalar = this.dynamicScalar(value);
      if (scalar == null || Array.isArray(value)) {
        errors.push('Selecciona una sola opción válida.');
      } else {
        const allowed = await this.dynamicAllowedValues(field, values);
        if (allowed.size && !allowed.has(this.optionValue(scalar))) {
          errors.push('La opción seleccionada no pertenece al catálogo.');
        }
      }
    } else if (type === 'multi_select') {
      if (!Array.isArray(value)) {
        errors.push('Selecciona una o más opciones válidas.');
      } else {
        const allowed = await this.dynamicAllowedValues(field, values);
        const invalid = value.some((entry) => {
          const scalar = this.dynamicScalar(entry);
          return (
            scalar == null ||
            (allowed.size > 0 && !allowed.has(this.optionValue(scalar)))
          );
        });
        if (invalid)
          errors.push('Una o más opciones no pertenecen al catálogo.');
      }
    } else if (type === 'date') {
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        Number.isNaN(Date.parse(value))
      ) {
        errors.push('Ingresa una fecha válida.');
      }
    } else if (type === 'additional_photo') {
      if (
        !Array.isArray(value) ||
        value.length > 4 ||
        value.some((entry) => typeof entry !== 'string' || !entry.trim())
      ) {
        errors.push('Adjunta como máximo cuatro fotografías válidas.');
      }
    } else if (type === 'measurement') {
      const validString = typeof value === 'string' && value.trim().length > 0;
      const validObject =
        value != null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Number.isFinite(Number((value as any).value));
      if (!validString && !validObject) {
        errors.push('Ingresa una medida válida.');
      }
    } else if (
      !['text', 'code', 'color', 'material'].includes(type) ||
      (typeof value !== 'string' && typeof value !== 'number')
    ) {
      errors.push('El valor no tiene el formato esperado.');
    }

    const text =
      typeof value === 'string' || typeof value === 'number'
        ? String(value)
        : null;
    if (
      text != null &&
      field.maxLength != null &&
      text.length > field.maxLength
    ) {
      errors.push(`Usa como máximo ${field.maxLength} caracteres.`);
    }
    if (text != null && field.allowedRegex) {
      try {
        if (!new RegExp(field.allowedRegex).test(text)) {
          errors.push('El valor no cumple el formato requerido.');
        }
      } catch {
        errors.push('La configuración de validación del campo no es válida.');
      }
    }
    return [...new Set(errors)];
  }

  private dependencySatisfied(
    dependencies: Record<string, unknown> | null,
    values: Map<string, unknown>,
  ) {
    if (!dependencies || typeof dependencies !== 'object') return true;
    const config: any = dependencies;
    const rawDependsOn = config.dependsOn ?? config.fieldKey;
    const dependencyKeys = Array.isArray(rawDependsOn)
      ? rawDependsOn.map(String)
      : rawDependsOn
        ? [
            String(
              typeof rawDependsOn === 'object'
                ? (rawDependsOn.fieldKey ?? rawDependsOn.key ?? '')
                : rawDependsOn,
            ),
          ]
        : [];
    for (const key of dependencyKeys.filter(Boolean)) {
      const actual = values.get(key);
      if (this.emptyDynamicValue(actual)) return false;
      const nested =
        rawDependsOn &&
        typeof rawDependsOn === 'object' &&
        !Array.isArray(rawDependsOn)
          ? rawDependsOn
          : {};
      const expected =
        config.equals ??
        config.value ??
        config.values ??
        config.in ??
        nested.equals ??
        nested.value ??
        nested.values ??
        nested.in;
      if (expected !== undefined && !this.dynamicMatches(actual, expected)) {
        return false;
      }
      const excluded = config.notEquals ?? nested.notEquals;
      if (excluded !== undefined && this.dynamicMatches(actual, excluded)) {
        return false;
      }
    }
    const controls = new Set([
      'dependsOn',
      'fieldKey',
      'equals',
      'value',
      'values',
      'in',
      'notEquals',
    ]);
    for (const [key, expected] of Object.entries(dependencies)) {
      if (controls.has(key)) continue;
      if (!this.dynamicMatches(values.get(key), expected)) return false;
    }
    return true;
  }

  private async dynamicAllowedValues(
    field: DynamicCategoryField,
    values: Map<string, unknown>,
  ) {
    const explicit = (Array.isArray(field.options) ? field.options : [])
      .map((entry: any) =>
        this.dynamicScalar(
          entry && typeof entry === 'object'
            ? (entry.value ?? entry.id ?? entry.code ?? entry.label)
            : entry,
        ),
      )
      .filter((entry) => entry != null)
      .map((entry) => this.optionValue(entry));
    if (explicit.length) return new Set(explicit);
    const source = this.dynamicFieldDataSource(field);
    if (source === 'vehicle-brands') {
      const brands = await this.dataSource.getRepository(VehicleBrand).findBy({
        isActive: true,
      });
      return new Set(
        brands.length
          ? brands.flatMap((brand) => [
              this.optionValue(brand.id),
              this.optionValue(brand.code),
            ])
          : ['__no_active_vehicle_brands__'],
      );
    }
    if (source === 'vehicle-models') {
      const brandValue = this.dynamicScalar(
        values.get('vehicleBrand') ?? values.get('brand'),
      );
      let brandId: string | undefined;
      if (brandValue != null) {
        const needle = this.optionValue(brandValue);
        const brand = await this.dataSource
          .getRepository(VehicleBrand)
          .findOne({
            where: [
              { id: String(brandValue), isActive: true },
              { code: String(brandValue).toUpperCase(), isActive: true },
            ],
          });
        if (brand) brandId = brand.id;
        else if (needle) return new Set(['__invalid_vehicle_brand__']);
      }
      const models = await this.dataSource.getRepository(VehicleModel).find({
        where: brandId ? { brandId, isActive: true } : { isActive: true },
      });
      return new Set(
        models.length
          ? models.map((model) => this.optionValue(model.id))
          : ['__no_active_vehicle_models__'],
      );
    }
    if (source) {
      const options = await this.dataSource
        .getRepository(CatalogOption)
        .findBy({
          catalogType: source,
          isActive: true,
        });
      return new Set(
        options.length
          ? options.map((option) => this.optionValue(option.code))
          : ['__no_active_catalog_options__'],
      );
    }
    return new Set<string>();
  }

  private dynamicFieldDataSource(field: DynamicCategoryField): string | null {
    if (field.fieldType === 'brand') return 'vehicle-brands';
    if (field.fieldType === 'model') return 'vehicle-models';
    const map: Record<string, string> = {
      vehicleType: 'vehicle_type',
      vehicle_type: 'vehicle_type',
      fuelType: 'fuel',
      fuel_type: 'fuel',
      vehicleBrand: 'vehicle-brands',
      vehicleModel: 'vehicle-models',
      condition: 'condition',
      side: 'part_side',
      transmission: 'transmission',
      toolType: 'tool_type',
      unit: 'unit',
    };
    return map[field.fieldKey] ?? null;
  }

  private dynamicMatches(actual: unknown, expected: unknown) {
    const actualValues = (Array.isArray(actual) ? actual : [actual])
      .map((entry) => this.dynamicScalar(entry))
      .filter((entry) => entry != null)
      .map((entry) => this.optionValue(entry));
    const expectedValues = (Array.isArray(expected) ? expected : [expected])
      .map((entry) => this.dynamicScalar(entry))
      .filter((entry) => entry != null)
      .map((entry) => this.optionValue(entry));
    return expectedValues.some((entry) => actualValues.includes(entry));
  }

  private emptyDynamicValue(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value === 'string') return !value.trim();
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value === 'object') {
      const scalar = this.dynamicScalar(value);
      return scalar === value
        ? Object.keys(value as Record<string, unknown>).length === 0
        : this.emptyDynamicValue(scalar);
    }
    return false;
  }

  private dynamicScalar(value: unknown): any {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      return record.value ?? record.id ?? record.code ?? value;
    }
    return value;
  }

  private optionValue(value: unknown) {
    return String(value ?? '')
      .trim()
      .toLowerCase();
  }

  private safeFieldKey(value: unknown) {
    const key = String(value ?? '').trim();
    return /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(key) ? key : '';
  }

  private async isPharmacyRequest(request: QuotationRequest) {
    const canonical = request.categoryId
      ? await this.dataSource
          .getRepository(Category)
          .findOneBy({ id: request.categoryId })
      : null;
    const text = normalizeRecognitionText(
      [
        canonical?.name,
        request.categoryName,
        request.subcategoryName,
        request.title,
        ...request.detectedTexts,
      ].join(' '),
    );
    return [
      'farmac',
      'medicamento',
      'medicine',
      'jarabe',
      'pastilla',
      'tableta',
      'capsula',
      'receta',
    ].some((term) => text.includes(term));
  }

  private async blockRequest(request: QuotationRequest, reason: string) {
    request.status = QuotationRequestStatus.BLOCKED;
    await this.requests.save(request);
    await this.recipients.update(
      { requestId: request.id },
      { status: QuotationRecipientStatus.CLOSED },
    );
    const notificationEvent = await this.event(
      request.id,
      request.customerId,
      'system',
      'REQUEST_BLOCKED',
      {
        reason,
      },
    );
    await this.realtime.publish({
      event: 'quotationClosed',
      eventId: `${notificationEvent.id}:quotationClosed`,
      userId: request.customerId,
      businessIds: await this.recipientBusinessIds(request.id),
      payload: { requestId: request.id, status: request.status },
    });
  }

  private async expireStaleRequests() {
    const stale = await this.requests.find({
      where: {
        status: In([
          QuotationRequestStatus.PUBLISHED,
          QuotationRequestStatus.RECEIVING_OFFERS,
        ]),
        expiresAt: LessThanOrEqual(new Date()),
      },
      select: { id: true, customerId: true, expiresAt: true },
      take: 500,
    });
    const requestIds = stale.map((request) => request.id);
    if (!requestIds.length) return;
    const recipientRows = await this.recipients.find({
      where: { requestId: In(requestIds) },
      select: { requestId: true, businessId: true },
    });
    const businessIdsByRequest = new Map<string, string[]>();
    for (const row of recipientRows) {
      const ids = businessIdsByRequest.get(row.requestId) ?? [];
      ids.push(row.businessId);
      businessIdsByRequest.set(row.requestId, ids);
    }
    await this.dataSource.transaction(async (manager) => {
      await manager
        .getRepository(QuotationRequest)
        .update(
          { id: In(requestIds) },
          { status: QuotationRequestStatus.EXPIRED },
        );
      await manager
        .getRepository(QuotationRequestRecipient)
        .update(
          { requestId: In(requestIds) },
          { status: QuotationRecipientStatus.CLOSED },
        );
      await manager.getRepository(BusinessQuotation).update(
        {
          requestId: In(requestIds),
          status: In([
            BusinessQuotationStatus.DRAFT,
            BusinessQuotationStatus.PUBLISHED,
          ]),
        },
        { status: BusinessQuotationStatus.EXPIRED },
      );
    });
    for (const request of stale) {
      await this.realtime.publish({
        event: 'quotationExpired',
        eventId: `quotation:${request.id}:expired:${request.expiresAt?.toISOString() ?? 'unknown'}`,
        userId: request.customerId,
        businessIds: businessIdsByRequest.get(request.id) ?? [],
        payload: {
          requestId: request.id,
          status: QuotationRequestStatus.EXPIRED,
        },
      });
    }
  }

  private async recipientFor(
    businessIds: string[],
    requestId: string,
    businessId?: string,
  ) {
    const selectedBusinessId = this.ownedBusinessId(businessIds, businessId);
    const recipient = await this.recipients.findOne({
      where: { requestId, businessId: selectedBusinessId },
      relations: { request: { attributes: true } },
    });
    if (!recipient) throw new NotFoundException('Solicitud no encontrada.');
    return recipient;
  }

  private async recipientBusinessIds(requestId: string): Promise<string[]> {
    const rows = await this.recipients.find({
      where: { requestId },
      select: { businessId: true },
    });
    return [...new Set(rows.map((row) => row.businessId).filter(Boolean))];
  }

  private partnerView(
    request: QuotationRequest,
    recipient: QuotationRequestRecipient,
  ) {
    return {
      id: request.id,
      businessId: recipient.businessId,
      status: request.status,
      title: request.title,
      description: request.description,
      categoryId: request.categoryId,
      categoryName: request.categoryName,
      subcategoryId: request.subcategoryId,
      subcategoryName: request.subcategoryName,
      quantity: request.quantity,
      desiredCondition: request.desiredCondition,
      fulfillmentPreference: request.initialFulfillment,
      approximateZone: request.approximateZone,
      approximateDistanceKm: recipient.approximateDistanceKm,
      compatibilityScore: recipient.matchScore,
      compatibilityReasons: recipient.matchReasons,
      publishedAt: request.publishedAt,
      expiresAt: request.expiresAt,
      attributes: request.attributes,
      recipientStatus: recipient.status,
      recipientResponseType: recipient.responseType,
      recipientResponseMessage: recipient.responseMessage,
    };
  }

  private withoutPrivateLocation(request: QuotationRequest) {
    const { privateLatitude: _, privateLongitude: __, ...safe } = request;
    return safe;
  }

  private toOrderInput(
    request: QuotationRequest,
    offer: BusinessQuotation,
    business: Business,
  ) {
    const method = request.initialFulfillment;
    return {
      quotationRequestId: request.id,
      quotationOfferId: offer.id,
      userId: request.customerId,
      businessId: business.id,
      businessName: business.name,
      businessAddress: business.address,
      businessZone: business.zone,
      businessLatitude: business.latitude,
      businessLongitude: business.longitude,
      userLatitude: method === 'delivery' ? request.privateLatitude : null,
      userLongitude: method === 'delivery' ? request.privateLongitude : null,
      deliveryAddress: null,
      fulfillmentMethod: method,
      subtotal: offer.totalPrice,
      total: offer.totalPrice,
      preparationMinutes: offer.preparationMinutes,
      items: [
        {
          productId: null,
          productName: offer.productName,
          price: offer.unitPrice,
          quantity: request.quantity,
          notes: offer.notes,
          sourceQuotationOfferId: offer.id,
        },
      ],
    };
  }

  private async owned(customerId: string, id: string) {
    const request = await this.requests.findOneBy({ id, customerId });
    if (!request) throw new NotFoundException('Solicitud no encontrada.');
    return request;
  }

  private async privateOwned(customerId: string, id: string) {
    const request = await this.requests
      .createQueryBuilder('request')
      .addSelect(['request.privateLatitude', 'request.privateLongitude'])
      .where('request.id = :id', { id })
      .andWhere('request.customerId = :customerId', { customerId })
      .getOne();
    if (!request) throw new NotFoundException('Solicitud no encontrada.');
    return request;
  }

  private event(
    requestId: string,
    actorId: string,
    actorRole: string,
    action: string,
    metadata?: Record<string, unknown>,
  ) {
    return this.events.save(
      this.events.create({ requestId, actorId, actorRole, action, metadata }),
    );
  }

  private assertBusinessIds(ids: string[]) {
    if (!ids?.length)
      throw new ForbiddenException('No tienes un negocio asignado.');
  }

  private ownedBusinessId(ids: string[], requested?: unknown) {
    this.assertBusinessIds(ids);
    const businessId = String(requested ?? '').trim();
    if (!businessId) {
      if (ids.length === 1) return ids[0];
      throw new BadRequestException('Selecciona el negocio que responderá.');
    }
    if (!ids.includes(businessId)) {
      throw new ForbiddenException('No puedes administrar este negocio.');
    }
    return businessId;
  }

  private positive(value: any, fallback?: number) {
    const number = Number(value ?? fallback);
    if (!Number.isFinite(number) || number <= 0)
      throw new BadRequestException('El valor debe ser mayor que cero.');
    return number;
  }
  private coordinate(value: any, min: number, max: number) {
    if (value === undefined || value === null || value === '')
      return null as any;
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max)
      throw new BadRequestException('Coordenada no valida.');
    return number;
  }
  private allowedRadius(value: any) {
    const radius = Number(value ?? 5);
    if (![3, 5, 10, 30].includes(radius))
      throw new BadRequestException('Radio no permitido.');
    return radius;
  }
  private allowedExpiryHours(value: any) {
    const hours = Number(value);
    if (![2, 6, 12, 24, 48].includes(hours))
      throw new BadRequestException('Vigencia no permitida.');
    return hours;
  }
  private fulfillment(value: any) {
    const method = String(value ?? 'either');
    if (!['pickup', 'delivery', 'either'].includes(method))
      throw new BadRequestException('Metodo de entrega no valido.');
    return method;
  }
  private matchType(value: any) {
    const type = String(value ?? 'exact');
    if (
      ![
        'exact',
        'alternative',
        'different_presentation',
        'compatible',
      ].includes(type)
    )
      throw new BadRequestException('Tipo de oferta no valido.');
    return type;
  }
  private requestAreaCode(...values: unknown[]) {
    const text = normalizeCatalogText(values.filter(Boolean).join(' '));
    if (text.includes('auto') || text.includes('repuesto')) return 'autoparts';
    if (text.includes('herramient')) return 'tools';
    if (text.includes('construccion') || text.includes('material')) {
      return 'construction';
    }
    return '';
  }
  private offerResponseType(value: any) {
    const raw = String(value ?? 'available').toLowerCase();
    const type = ['ordered', 'on_order', 'under_order'].includes(raw)
      ? 'backorder'
      : raw;
    if (!['available', 'backorder', 'alternative'].includes(type)) {
      throw new BadRequestException('Tipo de respuesta no válido.');
    }
    return type;
  }
  private offerWithImage(offer?: BusinessQuotation | null) {
    return offer ? { ...offer, image: this.offerImageView(offer) } : null;
  }
  private offerImageView(offer: BusinessQuotation) {
    if (!offer.imageStorageKey) return null;
    const ttlSeconds = Math.max(
      30,
      Number(this.config.get<string>('SIGNED_URL_TTL_SECONDS', '300')),
    );
    const expiresAt = Date.now() + ttlSeconds * 1000;
    return {
      id: offer.imageStorageKey,
      expiresAt,
      thumbnailUrl: this.catalogImageUrl(
        offer.imageStorageKey,
        expiresAt,
        true,
      ),
      readUrl: this.catalogImageUrl(offer.imageStorageKey, expiresAt, false),
    };
  }
  private catalogImageUrl(
    imageId: string,
    expires: number,
    thumbnail: boolean,
  ) {
    const secret =
      this.config.get<string>('PRIVATE_IMAGE_SIGNING_SECRET') ||
      this.config.get<string>('JWT_SECRET');
    if (!secret) throw new Error('PRIVATE_IMAGE_SIGNING_SECRET_MISSING');
    const signature = createHmac('sha256', secret)
      .update(`${imageId}|${expires}|${thumbnail}`)
      .digest('hex');
    const base = this.config
      .get<string>('PUBLIC_API_BASE_URL', 'http://localhost:3000/api')
      .replace(/\/$/, '');
    return `${base}/private/catalog-images/${encodeURIComponent(imageId)}?expires=${expires}&thumbnail=${thumbnail}&signature=${signature}`;
  }
  private optional(value: any) {
    const text = String(value ?? '').trim();
    return text ? text.slice(0, 500) : (null as any);
  }
  private stringList(value: any) {
    return [
      ...new Set(
        (Array.isArray(value) ? value : [])
          .map((entry: any) => String(entry?.value ?? entry ?? '').trim())
          .filter(Boolean),
      ),
    ].slice(0, 100);
  }
  private limit(query: any) {
    return Math.max(
      1,
      Math.min(100, Number(query.limit ?? query.pageSize ?? 20)),
    );
  }
  private offset(query: any) {
    return Math.max(0, Number(query.offset ?? 0));
  }
  private offerOrder(sort: string) {
    if (sort === 'price') return { totalPrice: 'ASC' as const };
    if (sort === 'distance') return { createdAt: 'DESC' as const };
    if (sort === 'preparation') return { preparationMinutes: 'ASC' as const };
    return { matchType: 'ASC' as const, totalPrice: 'ASC' as const };
  }
  private distanceKm(
    lat1?: number | null,
    lon1?: number | null,
    lat2?: number | null,
    lon2?: number | null,
  ) {
    if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
    const rad = (degrees: number) => (degrees * Math.PI) / 180;
    const dLat = rad(lat2! - lat1!);
    const dLon = rad(lon2! - lon1!);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(lat1!)) * Math.cos(rad(lat2!)) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  private get requests() {
    return this.dataSource.getRepository(QuotationRequest);
  }
  private get attributes() {
    return this.dataSource.getRepository(QuotationRequestAttribute);
  }
  private get recipients() {
    return this.dataSource.getRepository(QuotationRequestRecipient);
  }
  private get offers() {
    return this.dataSource.getRepository(BusinessQuotation);
  }
  private get demands() {
    return this.dataSource.getRepository(UncoveredDemandReport);
  }
  private get events() {
    return this.dataSource.getRepository(QuotationRequestEvent);
  }
}
