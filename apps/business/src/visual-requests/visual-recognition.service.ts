import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { DataSource, LessThanOrEqual, MoreThanOrEqual, Not } from 'typeorm';
import { Category, Product } from '../entities/business.entity';
import { GlobalProduct, ProductCode } from '../catalog/entities/catalog.entity';
import {
  CategoryRecognitionAlias,
  DynamicCategoryField,
  RecognitionExclusionRule,
  RecognitionKeywordRule,
  QuotationRequest,
  VisualAnalysisStatus,
  VisualRecognitionAnalysis,
  VisualRecognitionImage,
} from './entities/visual-request.entity';
import {
  normalizeRecognitionText,
  VISUAL_RECOGNITION_PROVIDER,
  VisualRecognitionResult,
} from './recognition/visual-recognition.provider';
import type { VisualRecognitionProvider } from './recognition/visual-recognition.provider';
import { PRIVATE_IMAGE_STORAGE } from './storage/private-image.storage';
import type { PrivateImageStorage } from './storage/private-image.storage';
import { VISUAL_RECOGNITION_QUEUE } from './queue/visual-recognition.queue';
import type { VisualRecognitionQueue } from './queue/visual-recognition.queue';

@Injectable()
export class VisualRecognitionService implements OnModuleInit, OnModuleDestroy {
  private retentionTimer?: NodeJS.Timeout;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    @Inject(VISUAL_RECOGNITION_PROVIDER)
    private readonly provider: VisualRecognitionProvider,
    @Inject(PRIVATE_IMAGE_STORAGE)
    private readonly storage: PrivateImageStorage,
    @Inject(VISUAL_RECOGNITION_QUEUE)
    private readonly queue: VisualRecognitionQueue,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queue.setHandler(({ analysisId }) => this.process(analysisId));
    await this.seedDefaultRules();
    await this.seedDefaultDynamicFields();
    const intervalMs = Math.max(
      60_000,
      Number(
        this.config.get<string>(
          'VISION_RETENTION_SWEEP_INTERVAL_MS',
          '21600000',
        ),
      ),
    );
    this.retentionTimer = setInterval(() => {
      void this.cleanupExpiredAnalyses().catch(() => undefined);
    }, intervalMs);
    this.retentionTimer.unref();
    void this.cleanupExpiredAnalyses().catch(() => undefined);
  }

  onModuleDestroy() {
    if (this.retentionTimer) clearInterval(this.retentionTimer);
  }

  private async cleanupExpiredAnalyses() {
    const expired = await this.analyses.find({
      where: { expiresAt: LessThanOrEqual(new Date()) },
      relations: { images: true },
      take: 100,
    });
    for (const analysis of expired) {
      await Promise.allSettled(
        (analysis.images ?? []).flatMap((image) => [
          this.storage.delete(image.storageKey),
          this.storage.delete(image.thumbnailKey),
        ]),
      );
    }
    if (expired.length) await this.analyses.remove(expired);
  }

  private async seedDefaultRules() {
    if ((await this.keywords.count()) === 0) {
      const defaults = [
        ['medicine', 'Farmacia'],
        ['pharmaceutical', 'Farmacia'],
        ['syrup', 'Farmacia'],
        ['medicamento', 'Farmacia'],
        ['jarabe', 'Farmacia'],
        ['auto part', 'Repuestos'],
        ['automotive', 'Repuestos'],
        ['bearing', 'Repuestos'],
        ['repuesto', 'Repuestos'],
        ['rodamiento', 'Repuestos'],
        ['hardware', 'Ferretería'],
        ['tool', 'Ferretería'],
        ['herramienta', 'Ferretería'],
        ['pet supplies', 'Mascotas'],
        ['electronics', 'Electrónica'],
        ['electronic device', 'Electrónica'],
        ['cake', 'Pastelería'],
        ['liquor bottle', 'Licorería'],
      ];
      await this.keywords.save(
        defaults.map(([text, categoryName]) =>
          this.keywords.create({
            text,
            normalizedText: normalizeRecognitionText(text),
            language: /^[\x00-\x7F]+$/.test(text) ? 'en' : 'es',
            categoryName,
            source: 'any',
            weight: 0.55,
            minimumConfidence: 0.35,
            excludedWords: [],
            isActive: true,
          }),
        ),
      );
    }
    if ((await this.exclusions.count()) === 0) {
      const blockedTerms = [
        'arma',
        'weapon',
        'explosivo',
        'explosive',
        'droga ilegal',
        'tarjeta bancaria',
        'documento de identidad',
      ];
      await this.exclusions.save(
        blockedTerms.map((text) =>
          this.exclusions.create({
            text,
            normalizedText: normalizeRecognitionText(text),
            source: 'any',
            action: 'block',
            isActive: true,
          }),
        ),
      );
    }
  }

  private async seedDefaultDynamicFields() {
    if ((await this.fields.count()) > 0) return;
    const templates: Record<
      string,
      Array<[string, string, string, boolean]>
    > = {
      repuesto: [
        ['vehicle_type', 'Tipo de vehículo', 'text', false],
        ['brand', 'Marca visible', 'text', false],
        ['model', 'Modelo', 'text', false],
        ['year', 'Año', 'number', false],
        ['engine', 'Motor', 'text', false],
        ['part_number', 'Número de pieza', 'code', false],
        ['measurements', 'Medidas visibles', 'measurement', false],
        ['quantity', 'Cantidad', 'number', true],
      ],
      farmacia: [
        ['visible_name', 'Nombre visible', 'text', true],
        ['brand', 'Marca visible', 'text', false],
        ['presentation', 'Presentación visible', 'text', false],
        ['concentration', 'Concentración impresa', 'text', false],
        ['content', 'Contenido', 'text', false],
        ['quantity', 'Cantidad', 'number', true],
      ],
      ferreter: [
        ['piece_type', 'Tipo de pieza', 'text', true],
        ['material', 'Material visible o confirmado', 'text', false],
        ['diameter', 'Diámetro', 'measurement', false],
        ['length', 'Longitud', 'measurement', false],
        ['thread', 'Rosca', 'text', false],
        ['quantity', 'Cantidad', 'number', true],
      ],
      electron: [
        ['brand', 'Marca visible', 'text', false],
        ['model', 'Modelo', 'text', false],
        ['voltage', 'Voltaje impreso', 'measurement', false],
        ['power', 'Potencia impresa', 'measurement', false],
        ['connector', 'Tipo de conector', 'text', false],
        ['quantity', 'Cantidad', 'number', true],
      ],
    };
    const categories = await this.dataSource.getRepository(Category).find();
    const fields: DynamicCategoryField[] = [];
    for (const category of categories) {
      const normalized = normalizeRecognitionText(category.name);
      const template = Object.entries(templates).find(([key]) =>
        normalized.includes(key),
      )?.[1];
      if (!template) continue;
      fields.push(
        ...template.map(([fieldKey, label, fieldType, required], index) =>
          this.fields.create({
            categoryId: category.id,
            fieldKey,
            label,
            fieldType,
            required,
            options: [],
            sortOrder: index,
            visible: true,
          }),
        ),
      );
    }
    if (fields.length) await this.fields.save(fields);
  }

  async createAnalysis(customerId: string, input: any) {
    if (this.config.get<string>('VISUAL_REQUESTS_ENABLED', 'true') !== 'true') {
      throw new BadRequestException('La busqueda visual no esta habilitada.');
    }
    await this.assertDailyLimit(customerId);
    return this.analyses.save(
      this.analyses.create({
        customerId,
        status: VisualAnalysisStatus.PENDING,
        provider: this.provider.name,
        localBarcode: this.cleanBarcode(input.localBarcode),
        localTexts: this.cleanLocalTexts(input.localTexts),
        allowWebDetection: Boolean(input.allowWebDetection),
        consentConfirmed: Boolean(input.consentConfirmed),
        warnings: [],
        expiresAt: new Date(
          Date.now() +
            Number(
              this.config.get<string>('VISION_ANALYSIS_RETENTION_DAYS', '30'),
            ) *
              86_400_000,
        ),
      }),
    );
  }

  async addImage(customerId: string, analysisId: string, input: any) {
    const analysis = await this.ownedAnalysis(customerId, analysisId);
    if (!analysis.consentConfirmed) {
      throw new ForbiddenException(
        'Confirma el procesamiento privado antes de subir imagenes.',
      );
    }
    if (
      ![VisualAnalysisStatus.PENDING, VisualAnalysisStatus.FAILED].includes(
        analysis.status,
      )
    ) {
      throw new BadRequestException('El analisis ya fue iniciado.');
    }
    const count = await this.images.countBy({ analysisId });
    const max = Number(
      this.config.get<string>('VISION_MAX_IMAGES_PER_REQUEST', '4'),
    );
    if (count >= max) {
      throw new BadRequestException(
        `Solo puedes agregar hasta ${max} imagenes.`,
      );
    }
    const stored = await this.storage.upload({
      buffer: Buffer.isBuffer(input.buffer)
        ? input.buffer
        : Buffer.from(input.buffer?.data ?? input.buffer ?? []),
      declaredMimeType: input.mimeType,
    });
    if (input.isPrimary) {
      await this.images.update({ analysisId }, { isPrimary: false });
    }
    return this.images.save(
      this.images.create({
        analysisId,
        ...stored,
        sortOrder: Number.isInteger(input.sortOrder) ? input.sortOrder : count,
        isPrimary: Boolean(input.isPrimary) || count === 0,
      }),
    );
  }

  async start(
    customerId: string,
    analysisId: string,
    allowExpandedWebSearch?: boolean,
  ) {
    const analysis = await this.ownedAnalysis(customerId, analysisId, true);
    if (analysis.status === VisualAnalysisStatus.PROCESSING) return analysis;
    if (
      [
        VisualAnalysisStatus.COMPLETED,
        VisualAnalysisStatus.LOW_CONFIDENCE,
        VisualAnalysisStatus.BLOCKED,
      ].includes(analysis.status)
    ) {
      return analysis;
    }
    if (!analysis.images?.length && !analysis.localBarcode) {
      throw new BadRequestException('Agrega una imagen o un codigo valido.');
    }
    analysis.status = VisualAnalysisStatus.PENDING;
    if (allowExpandedWebSearch === true) analysis.allowWebDetection = true;
    analysis.errorCode = null as any;
    await this.analyses.save(analysis);
    await this.queue.enqueue({ analysisId });
    return analysis;
  }

  async get(customerId: string, analysisId: string) {
    return this.publicAnalysis(
      await this.ownedAnalysis(customerId, analysisId, true),
    );
  }

  async confirm(customerId: string, analysisId: string, confirmed: any) {
    const analysis = await this.ownedAnalysis(customerId, analysisId, true);
    if (
      ![
        VisualAnalysisStatus.COMPLETED,
        VisualAnalysisStatus.LOW_CONFIDENCE,
      ].includes(analysis.status)
    ) {
      throw new BadRequestException('El resultado aun no se puede confirmar.');
    }
    analysis.confirmedResult = this.sanitizeConfirmedResult(confirmed);
    analysis.consentConfirmed = true;
    await this.analyses.save(analysis);
    return this.publicAnalysis(analysis);
  }

  async readOwnedImage(customerId: string, imageId: string, thumbnail = false) {
    const image = await this.images.findOne({
      where: { id: imageId },
      relations: { analysis: true },
    });
    if (!image || image.analysis.customerId !== customerId) {
      throw new NotFoundException('Imagen no encontrada.');
    }
    return {
      buffer: await this.storage.read(
        thumbnail ? image.thumbnailKey : image.storageKey,
      ),
      mimeType: image.mimeType,
    };
  }

  async signedRequestImages(requestId: string, audience: string) {
    const request = await this.dataSource
      .getRepository(QuotationRequest)
      .findOneBy({ id: requestId });
    if (!request?.analysisId) return [];
    const images = await this.images.find({
      where: { analysisId: request.analysisId },
      order: { sortOrder: 'ASC' },
    });
    return images.map((image) => ({
      id: image.id,
      isPrimary: image.isPrimary,
      thumbnailUrl: this.signedImageUrl(requestId, image.id, audience, true),
      readUrl: this.signedImageUrl(requestId, image.id, audience, false),
    }));
  }

  async readSignedRequestImage(input: {
    requestId: string;
    imageId: string;
    audience: string;
    expires: number;
    signature: string;
    thumbnail: boolean;
  }) {
    if (!Number.isFinite(input.expires) || input.expires <= Date.now()) {
      throw new ForbiddenException('El enlace de imagen expiro.');
    }
    const expected = this.imageSignature(input);
    const received = Buffer.from(String(input.signature ?? ''), 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (
      received.length !== expectedBuffer.length ||
      !timingSafeEqual(received, expectedBuffer)
    ) {
      throw new ForbiddenException('Enlace de imagen invalido.');
    }
    const request = await this.dataSource
      .getRepository(QuotationRequest)
      .findOneBy({ id: input.requestId });
    if (!request?.analysisId)
      throw new NotFoundException('Imagen no encontrada.');
    const image = await this.images.findOneBy({
      id: input.imageId,
      analysisId: request.analysisId,
    });
    if (!image) throw new NotFoundException('Imagen no encontrada.');
    return {
      buffer: await this.storage.read(
        input.thumbnail ? image.thumbnailKey : image.storageKey,
      ),
      mimeType: image.mimeType,
    };
  }

  private signedImageUrl(
    requestId: string,
    imageId: string,
    audience: string,
    thumbnail: boolean,
  ) {
    const ttlSeconds = Math.max(
      30,
      Number(this.config.get<string>('SIGNED_URL_TTL_SECONDS', '300')),
    );
    const expires = Date.now() + ttlSeconds * 1000;
    const signature = this.imageSignature({
      requestId,
      imageId,
      audience,
      expires,
      thumbnail,
    });
    const base = this.config
      .get<string>('PUBLIC_API_BASE_URL', 'http://localhost:3000/api')
      .replace(/\/$/, '');
    return `${base}/private/quotation-images/${encodeURIComponent(imageId)}?requestId=${encodeURIComponent(requestId)}&audience=${encodeURIComponent(audience)}&expires=${expires}&thumbnail=${thumbnail}&signature=${signature}`;
  }

  private imageSignature(input: {
    requestId: string;
    imageId: string;
    audience: string;
    expires: number;
    thumbnail: boolean;
  }) {
    const secret =
      this.config.get<string>('PRIVATE_IMAGE_SIGNING_SECRET') ||
      this.config.get<string>('JWT_SECRET');
    if (!secret) throw new Error('PRIVATE_IMAGE_SIGNING_SECRET_MISSING');
    return createHmac('sha256', secret)
      .update(
        [
          input.requestId,
          input.imageId,
          input.audience,
          input.expires,
          input.thumbnail,
        ].join(':'),
      )
      .digest('hex');
  }

  listDynamicFields(categoryId?: string, subcategoryId?: string) {
    return this.fields.find({
      where: {
        ...(categoryId ? { categoryId } : {}),
        ...(subcategoryId ? { subcategoryId } : {}),
        visible: true,
      },
      order: { sortOrder: 'ASC' },
    });
  }

  listRules(kind: string) {
    return this.ruleRepo(kind).find({ order: { createdAt: 'DESC' } as any });
  }

  async createRule(kind: string, input: any) {
    const repo = this.ruleRepo(kind);
    const text = String(input.text ?? input.alias ?? '').trim();
    if (!text) throw new BadRequestException('La regla requiere texto.');
    const entity = repo.create({
      ...input,
      ...(kind === 'alias'
        ? { alias: text, normalizedAlias: normalizeRecognitionText(text) }
        : {}),
      ...(kind !== 'alias'
        ? { text, normalizedText: normalizeRecognitionText(text) }
        : {}),
    });
    return repo.save(entity as any);
  }

  async updateRule(kind: string, id: string, input: any) {
    const repo = this.ruleRepo(kind);
    const current = await repo.findOneBy({ id } as any);
    if (!current) throw new NotFoundException('Regla no encontrada.');
    const text = String(input.text ?? input.alias ?? '').trim();
    const patch = {
      ...input,
      ...(text && kind === 'alias'
        ? { alias: text, normalizedAlias: normalizeRecognitionText(text) }
        : {}),
      ...(text && kind !== 'alias'
        ? { text, normalizedText: normalizeRecognitionText(text) }
        : {}),
    };
    await repo.update(id, patch);
    return repo.findOneBy({ id } as any);
  }

  async deleteRule(kind: string, id: string) {
    const result = await this.ruleRepo(kind).softDelete(id);
    return { deleted: Boolean(result.affected) };
  }

  async saveDynamicField(input: any, id?: string) {
    if (id) {
      const current = await this.fields.findOneBy({ id });
      if (!current) throw new NotFoundException('Campo no encontrado.');
      await this.fields.update(id, input);
      return this.fields.findOneBy({ id });
    }
    return this.fields.save(this.fields.create(input));
  }

  private async process(analysisId: string): Promise<void> {
    const started = Date.now();
    const analysis = await this.analyses.findOne({
      where: { id: analysisId },
      relations: { images: true },
    });
    if (!analysis) return;
    analysis.status = VisualAnalysisStatus.PROCESSING;
    analysis.attempts += 1;
    await this.analyses.save(analysis);
    try {
      const cacheKey = createHash('sha256')
        .update(
          [
            ...analysis.images.map((image) => image.sha256).sort(),
            JSON.stringify(analysis.localBarcode ?? {}),
            JSON.stringify(analysis.localTexts ?? []),
          ].join('|'),
        )
        .digest('hex');
      analysis.cacheKey = cacheKey;
      const cached = await this.analyses.findOne({
        where: {
          customerId: analysis.customerId,
          cacheKey,
          id: Not(analysis.id),
          status: VisualAnalysisStatus.COMPLETED,
        },
        order: { createdAt: 'DESC' },
      });
      if (cached?.normalizedResult) {
        analysis.normalizedResult = cached.normalizedResult;
        analysis.warnings = cached.warnings;
        analysis.status = cached.status;
        analysis.processingTimeMs = Date.now() - started;
        await this.analyses.save(analysis);
        return;
      }

      const cloudResults: VisualRecognitionResult[] = [];
      const localCatalogMatches = await this.matchCatalog(
        analysis.localTexts.map((entry: any) => String(entry.value ?? '')),
        analysis.localBarcode as any,
      );
      const exactInternalBarcodeMatch = Boolean(
        (analysis.localBarcode as any)?.value &&
        Number(localCatalogMatches[0]?.score ?? 0) >= 0.95,
      );
      if (
        this.provider.enabled &&
        analysis.consentConfirmed &&
        !exactInternalBarcodeMatch
      ) {
        for (const image of analysis.images) {
          cloudResults.push(
            await this.provider.analyze({
              image: await this.storage.read(image.storageKey),
              mimeType: image.mimeType,
              localBarcode: analysis.localBarcode as any,
              localTexts: analysis.localTexts as any,
              allowWebDetection: analysis.allowWebDetection,
            }),
          );
        }
      }
      const result = await this.normalize(analysis, cloudResults);
      analysis.normalizedResult = result;
      analysis.warnings = result.warnings as string[];
      analysis.status = result.blocked
        ? VisualAnalysisStatus.BLOCKED
        : Number(result.confidence ?? 0) < 0.55
          ? VisualAnalysisStatus.LOW_CONFIDENCE
          : VisualAnalysisStatus.COMPLETED;
      analysis.processingTimeMs = Date.now() - started;
      await this.analyses.save(analysis);
    } catch (error) {
      analysis.status = VisualAnalysisStatus.FAILED;
      analysis.errorCode = this.safeErrorCode(error);
      analysis.processingTimeMs = Date.now() - started;
      await this.analyses.save(analysis);
      throw error;
    }
  }

  private async normalize(
    analysis: VisualRecognitionAnalysis,
    cloudResults: VisualRecognitionResult[],
  ) {
    const detectedTexts = this.unique([
      ...analysis.localTexts.map((entry: any) => String(entry.value ?? '')),
      ...cloudResults.flatMap((result) =>
        result.detectedTexts.map((entry) => entry.value),
      ),
    ]);
    const labels = this.uniqueObjects(
      cloudResults.flatMap((result) => result.labels),
      'normalizedName',
    );
    const objects = this.uniqueObjects(
      cloudResults.flatMap((result) => result.objects),
      'normalizedName',
    );
    const logos = this.uniqueObjects(
      cloudResults.flatMap((result) => result.logos),
      'name',
    );
    const webEntities = this.uniqueObjects(
      cloudResults.flatMap((result) => result.webEntities),
      'description',
    );
    const signals = [
      ...detectedTexts.map((value) => ({
        value,
        source: 'ocr',
        confidence: 0.75,
      })),
      ...labels.map((entry: any) => ({
        value: entry.name,
        source: 'label',
        confidence: entry.confidence,
      })),
      ...objects.map((entry: any) => ({
        value: entry.name,
        source: 'object',
        confidence: entry.confidence,
      })),
      ...logos.map((entry: any) => ({
        value: entry.name,
        source: 'logo',
        confidence: entry.confidence,
      })),
      ...webEntities.map((entry: any) => ({
        value: entry.description,
        source: 'web',
        confidence: entry.score ?? 0.3,
      })),
    ];
    const moderation = await this.moderate(signals, cloudResults);
    const suggestion = await this.suggestCategory(signals);
    const matchedCatalogProducts = await this.matchCatalog(
      detectedTexts,
      analysis.localBarcode as any,
    );
    const confidence = Math.min(
      1,
      Math.max(
        Number(suggestion?.score ?? 0),
        Number(matchedCatalogProducts[0]?.score ?? 0),
        analysis.localBarcode ? 0.65 : 0,
      ),
    );
    const warnings = this.unique([
      ...cloudResults.flatMap((result) => result.warnings),
      ...moderation.warnings,
      ...(this.provider.enabled
        ? analysis.consentConfirmed
          ? []
          : [
              'No se envio ninguna imagen a la nube porque no se confirmo el consentimiento.',
            ]
        : [
            'No pudimos reconocer el producto automaticamente. Puedes completar la solicitud manualmente.',
          ]),
      ...(confidence < 0.55
        ? ['Confirma los datos antes de enviar la solicitud.']
        : []),
      ...(normalizeRecognitionText(suggestion?.name ?? '').includes('farmacia')
        ? [
            'Para medicamentos, confirma nombre, presentacion y concentracion. HAMUI no realiza diagnosticos ni recomendaciones medicas.',
          ]
        : []),
    ]);
    return {
      analysisId: analysis.id,
      barcode: analysis.localBarcode ?? undefined,
      detectedTexts: detectedTexts.map((value) => ({ value })),
      labels,
      objects,
      logos,
      webEntities,
      matchedCatalogProducts,
      suggestedCategory: suggestion,
      extractedAttributes: this.extractVisibleAttributes(detectedTexts, logos),
      confidence,
      matchLevel:
        confidence >= 0.9
          ? 'exact'
          : confidence >= 0.7
            ? 'probable'
            : confidence >= 0.45
              ? 'weak'
              : 'review_required',
      blocked: moderation.blocked,
      warnings,
    };
  }

  private async suggestCategory(signals: any[]) {
    const [rules, aliases] = await Promise.all([
      this.keywords.findBy({ isActive: true }),
      this.aliases.findBy({ isActive: true }),
    ]);
    const scores = new Map<string, any>();
    for (const signal of signals) {
      const normalized = normalizeRecognitionText(signal.value);
      for (const rule of rules) {
        if (rule.source !== 'any' && rule.source !== signal.source) continue;
        if (signal.confidence < rule.minimumConfidence) continue;
        if (!normalized.includes(rule.normalizedText)) continue;
        if (
          rule.excludedWords.some((word) =>
            normalized.includes(normalizeRecognitionText(word)),
          )
        )
          continue;
        this.addCategoryScore(
          scores,
          rule,
          rule.weight * signal.confidence,
          `${signal.source}:${rule.text}`,
        );
      }
      for (const alias of aliases) {
        if (!normalized.includes(alias.normalizedAlias)) continue;
        this.addCategoryScore(
          scores,
          alias,
          alias.weight * signal.confidence,
          `${signal.source}:${alias.alias}`,
        );
      }
    }
    const best = [...scores.values()].sort((a, b) => b.score - a.score)[0];
    if (!best) return undefined;
    best.score = Math.min(1, best.score);
    return best;
  }

  private extractVisibleAttributes(texts: string[], logos: any[]) {
    const joined = texts.join('\n').slice(0, 20_000);
    const attributes: Record<
      string,
      { value: string; confidence: number; source: string }
    > = {};
    const capture = (key: string, pattern: RegExp, confidence = 0.78) => {
      const match = joined.match(pattern);
      const value = String(match?.[1] ?? '')
        .trim()
        .slice(0, 120);
      if (value) attributes[key] = { value, confidence, source: 'ocr' };
    };
    capture(
      'model',
      /(?:modelo?|model)\s*[:#-]?\s*([a-z0-9][a-z0-9._/-]{2,})/i,
    );
    capture(
      'partNumber',
      /(?:n(?:u|ú)mero\s+de\s+(?:pieza|parte)|part\s*(?:number|no\.?|#)|p\/?n)\s*[:#-]?\s*([a-z0-9][a-z0-9._/-]{2,})/i,
      0.86,
    );
    capture(
      'concentration',
      /\b(\d+(?:[.,]\d+)?\s*(?:mg\/?ml|mg|mcg|g|ml|%))\b/i,
      0.82,
    );
    capture('voltage', /\b(\d+(?:[.,]\d+)?\s*(?:v|volt(?:ios?)?))\b/i);
    capture('power', /\b(\d+(?:[.,]\d+)?\s*(?:w|watts?))\b/i);
    const logo = String(logos[0]?.name ?? '').trim();
    if (logo) {
      attributes.brand = {
        value: logo.slice(0, 120),
        confidence: Number(logos[0]?.confidence ?? 0.7),
        source: 'logo',
      };
    }
    return attributes;
  }

  private addCategoryScore(
    scores: Map<string, any>,
    rule: any,
    score: number,
    reason: string,
  ) {
    const key = rule.categoryId || normalizeRecognitionText(rule.categoryName);
    const current = scores.get(key) ?? {
      categoryId: rule.categoryId,
      name: rule.categoryName,
      subcategoryId: rule.subcategoryId,
      subcategoryName: rule.subcategoryName,
      score: 0,
      matchReasons: [],
    };
    current.score = Math.min(1, current.score + Math.min(score, 0.75));
    current.matchReasons.push(reason);
    scores.set(key, current);
  }

  private async matchCatalog(texts: string[], barcode?: { value?: string }) {
    const barcodeValue = String(barcode?.value ?? '').trim();
    const normalizedBarcode = /^[\d\s-]+$/.test(barcodeValue)
      ? barcodeValue.replace(/[\s-]+/g, '')
      : barcodeValue.toUpperCase().replace(/\s+/g, '');
    if (normalizedBarcode) {
      const exactCode = await this.dataSource
        .getRepository(ProductCode)
        .findOne({
          where: { normalizedCode: normalizedBarcode, isActive: true },
          relations: { product: true },
        });
      const globalProduct: GlobalProduct | undefined = exactCode?.product;
      if (globalProduct?.isActive && globalProduct.status === 'approved') {
        return [
          {
            productId: globalProduct.id,
            globalProductId: globalProduct.id,
            name: globalProduct.name,
            score: 1,
            matchReasons: ['código de barras exacto'],
          },
        ];
      }
    }
    const tokens = this.unique(
      [...texts, barcode?.value ?? '']
        .flatMap((value) => normalizeRecognitionText(value).split(' '))
        .filter((value) => value.length >= 3),
    ).slice(0, 12);
    if (!tokens.length) return [];
    const products = await this.dataSource.getRepository(Product).find({
      where: { isActive: true, isAvailable: true },
      take: 500,
      relations: { business: true },
    });
    return products
      .map((product) => {
        if (
          normalizedBarcode &&
          String(product.barcode ?? '').replace(/[\s-]+/g, '') ===
            normalizedBarcode
        ) {
          return {
            productId: product.id,
            name: product.name,
            businessId: product.business?.id,
            score: 1,
            matchReasons: ['codigo de barras exacto'],
          };
        }
        const haystack = normalizeRecognitionText(
          `${product.name} ${product.description} ${product.categoryName} ${product.subcategoryName} ${product.brand} ${product.model} ${product.partNumber ?? ''} ${(product.keywords ?? []).join(' ')}`,
        );
        const hits = tokens.filter((token) => haystack.includes(token));
        const normalizedTexts = texts.map(normalizeRecognitionText);
        const exactPartNumber = Boolean(
          product.partNumber &&
          normalizedTexts.some(
            (text) => text === normalizeRecognitionText(product.partNumber),
          ),
        );
        return {
          productId: product.id,
          name: product.name,
          businessId: product.business?.id,
          score: exactPartNumber
            ? 0.94
            : Math.min(0.88, hits.length / Math.max(2, tokens.length)),
          matchReasons: exactPartNumber
            ? ['numero de pieza exacto', ...hits]
            : hits,
        };
      })
      .filter((entry) => entry.score >= 0.35)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
  }

  private async moderate(signals: any[], results: VisualRecognitionResult[]) {
    const exclusions = await this.exclusions.findBy({ isActive: true });
    const warnings: string[] = [];
    let blocked = false;
    for (const rule of exclusions) {
      if (
        signals.some(
          (signal) =>
            (rule.source === 'any' || rule.source === signal.source) &&
            normalizeRecognitionText(signal.value).includes(
              rule.normalizedText,
            ),
        )
      ) {
        blocked ||= rule.action === 'block';
        warnings.push('El contenido necesita revision antes de publicarse.');
      }
    }
    const severe = new Set(['LIKELY', 'VERY_LIKELY']);
    for (const safeSearch of results.map((result) => result.safeSearch)) {
      if (
        severe.has(safeSearch.adult) ||
        severe.has(safeSearch.violence) ||
        severe.has(safeSearch.racy)
      ) {
        blocked = true;
        warnings.push('La imagen fue retenida para una revision segura.');
      }
    }
    return { blocked, warnings: this.unique(warnings) };
  }

  private publicAnalysis(analysis: VisualRecognitionAnalysis) {
    return {
      id: analysis.id,
      status: analysis.status,
      provider: analysis.provider,
      barcode: analysis.localBarcode,
      localTexts: analysis.localTexts,
      result: analysis.normalizedResult,
      confirmedResult: analysis.confirmedResult,
      warnings: analysis.warnings,
      processingTimeMs: analysis.processingTimeMs,
      images: (analysis.images ?? []).map((image) => ({
        id: image.id,
        mimeType: image.mimeType,
        byteSize: image.byteSize,
        width: image.width,
        height: image.height,
        sortOrder: image.sortOrder,
        isPrimary: image.isPrimary,
      })),
      createdAt: analysis.createdAt,
      updatedAt: analysis.updatedAt,
    };
  }

  private async ownedAnalysis(customerId: string, id: string, images = false) {
    const analysis = await this.analyses.findOne({
      where: { id, customerId },
      ...(images ? { relations: { images: true } } : {}),
    });
    if (!analysis) throw new NotFoundException('Analisis no encontrado.');
    return analysis;
  }

  private async assertDailyLimit(customerId: string) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const count = await this.analyses.count({
      where: { customerId, createdAt: MoreThanOrEqual(start) },
    });
    const limit = Number(
      this.config.get<string>('VISION_DAILY_LIMIT_PER_USER', '20'),
    );
    if (count >= limit) {
      throw new ForbiddenException('Alcanzaste el limite diario de analisis.');
    }
  }

  private cleanBarcode(value: any) {
    const code = String(value?.value ?? '')
      .trim()
      .slice(0, 256);
    return code
      ? { value: code, format: String(value?.format ?? 'unknown').slice(0, 40) }
      : null;
  }

  private cleanLocalTexts(values: any) {
    return (Array.isArray(values) ? values : [])
      .slice(0, 100)
      .map((entry) => ({
        value: String(entry?.value ?? '')
          .trim()
          .slice(0, 2000),
        confidence: Number.isFinite(Number(entry?.confidence))
          ? Math.max(0, Math.min(1, Number(entry.confidence)))
          : undefined,
      }))
      .filter((entry) => entry.value);
  }

  private sanitizeConfirmedResult(value: any) {
    const allowed = [
      'barcode',
      'detectedTexts',
      'brand',
      'model',
      'partNumber',
      'title',
      'description',
      'categoryId',
      'categoryName',
      'subcategoryId',
      'subcategoryName',
      'attributes',
    ];
    return Object.fromEntries(
      Object.entries(value ?? {})
        .filter(([key]) => allowed.includes(key))
        .map(([key, entry]) => [key, entry]),
    );
  }

  private safeErrorCode(error: unknown) {
    const text = error instanceof Error ? error.message : '';
    if (text.startsWith('VISION_PROVIDER_ERROR')) return 'provider_failed';
    return 'processing_failed';
  }

  private unique(values: string[]) {
    return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  }

  private uniqueObjects(values: any[], key: string) {
    return [
      ...new Map(
        values
          .filter((value) => value?.[key])
          .map((value) => [normalizeRecognitionText(value[key]), value]),
      ).values(),
    ];
  }

  private ruleRepo(kind: string): any {
    if (kind === 'keyword') return this.keywords;
    if (kind === 'alias') return this.aliases;
    if (kind === 'exclusion') return this.exclusions;
    throw new BadRequestException('Tipo de regla invalido.');
  }

  private get analyses() {
    return this.dataSource.getRepository(VisualRecognitionAnalysis);
  }
  private get images() {
    return this.dataSource.getRepository(VisualRecognitionImage);
  }
  private get keywords() {
    return this.dataSource.getRepository(RecognitionKeywordRule);
  }
  private get aliases() {
    return this.dataSource.getRepository(CategoryRecognitionAlias);
  }
  private get exclusions() {
    return this.dataSource.getRepository(RecognitionExclusionRule);
  }
  private get fields() {
    return this.dataSource.getRepository(DynamicCategoryField);
  }
}
