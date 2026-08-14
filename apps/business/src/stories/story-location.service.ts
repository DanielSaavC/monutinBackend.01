import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SelectQueryBuilder } from 'typeorm';
import { BusinessStory } from './entities/story.entity';

export type StoryLocation = {
  latitude: number;
  longitude: number;
  maximumDistanceKm: number | null;
};

@Injectable()
export class StoryLocationService {
  readonly defaultRadiusKm: number;

  constructor(config: ConfigService) {
    this.defaultRadiusKm = this.radius(
      config.get<string>('STORY_DEFAULT_RADIUS_KM', '15'),
      15,
    );
  }

  parse(query: Record<string, unknown>): StoryLocation | null {
    const rawLatitude = query.latitude ?? query.lat;
    const rawLongitude = query.longitude ?? query.lng;
    const hasLatitude = this.hasValue(rawLatitude);
    const hasLongitude = this.hasValue(rawLongitude);
    const rawMaximum =
      query.maxDistanceKm ?? query.radiusKm ?? query.distanceKm;
    if (!hasLatitude && !hasLongitude) {
      if (this.hasValue(rawMaximum)) {
        throw new BadRequestException(
          'Se requiere latitude y longitude para filtrar historias por distancia.',
        );
      }
      return null;
    }
    if (!hasLatitude || !hasLongitude) {
      throw new BadRequestException(
        'latitude y longitude deben enviarse juntas.',
      );
    }
    const latitude = this.coordinate(rawLatitude, -90, 90, 'latitude');
    const longitude = this.coordinate(rawLongitude, -180, 180, 'longitude');
    const maximumDistanceKm = this.hasValue(rawMaximum)
      ? this.radius(rawMaximum, null)
      : null;
    return { latitude, longitude, maximumDistanceKm };
  }

  apply(
    qb: SelectQueryBuilder<BusinessStory>,
    location: StoryLocation,
    explicitBranchId: boolean,
  ): void {
    const currentDistance = this.distanceSql(
      'COALESCE(branch.latitude, business.latitude)',
      'COALESCE(branch.longitude, business.longitude)',
    );
    const effectiveRadius = this.effectiveRadiusSql(
      'COALESCE(story."branchId", story."businessId")',
    );
    qb.setParameters({
      storyLatitude: location.latitude,
      storyLongitude: location.longitude,
      storyDefaultRadiusKm: this.defaultRadiusKm,
    });
    qb.andWhere(`${currentDistance} <= ${effectiveRadius}`);
    if (location.maximumDistanceKm !== null) {
      qb.andWhere(`${currentDistance} <= :storyMaximumDistanceKm`, {
        storyMaximumDistanceKm: location.maximumDistanceKm,
      });
    }
    if (!explicitBranchId) {
      qb.andWhere(`(
        story."branchId" IS NULL
        OR story."branchId" = (
          SELECT candidate_story."branchId"
          FROM business_stories candidate_story
          INNER JOIN businesses candidate_branch
            ON candidate_branch.id = candidate_story."branchId"
          WHERE candidate_story."businessId" = story."businessId"
            AND candidate_story."branchId" IS NOT NULL
            AND candidate_story.status = :active
            AND candidate_story."publishedAt" <= :now
            AND candidate_story."expiresAt" > :now
            AND candidate_branch."isActive" = true
            AND candidate_branch."isApproved" = true
            AND ${this.distanceSql(
              'candidate_branch.latitude',
              'candidate_branch.longitude',
            )} <= ${this.effectiveRadiusSql('candidate_story."branchId"')}
            ${
              location.maximumDistanceKm === null
                ? ''
                : `AND ${this.distanceSql(
                    'candidate_branch.latitude',
                    'candidate_branch.longitude',
                  )} <= :storyMaximumDistanceKm`
            }
          ORDER BY ${this.distanceSql(
            'candidate_branch.latitude',
            'candidate_branch.longitude',
          )} ASC, candidate_story."branchId" ASC
          LIMIT 1
        )
      )`);
    }
  }

  distanceKm(
    latitude: number,
    longitude: number,
    targetLatitude: number,
    targetLongitude: number,
  ): number | null {
    if (
      ![latitude, longitude, targetLatitude, targetLongitude].every(
        Number.isFinite,
      )
    ) {
      return null;
    }
    const radians = (value: number) => (value * Math.PI) / 180;
    const dLat = radians(targetLatitude - latitude);
    const dLng = radians(targetLongitude - longitude);
    const start = radians(latitude);
    const end = radians(targetLatitude);
    const haversine =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(start) * Math.cos(end) * Math.sin(dLng / 2) ** 2;
    const value =
      6371 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, haversine))));
    return Math.round(value * 100) / 100;
  }

  private distanceSql(latitude: string, longitude: string): string {
    return `(6371 * 2 * ASIN(SQRT(LEAST(1, GREATEST(0,
      POWER(SIN(RADIANS(${latitude} - :storyLatitude) / 2), 2)
      + COS(RADIANS(:storyLatitude))
        * COS(RADIANS(${latitude}))
        * POWER(SIN(RADIANS(${longitude} - :storyLongitude) / 2), 2)
    )))))`;
  }

  private effectiveRadiusSql(businessId: string): string {
    return `COALESCE((
      SELECT MAX(story_specialty."coverageRadiusKm")
      FROM business_specialties story_specialty
      WHERE story_specialty."businessId" = ${businessId}
        AND story_specialty."isActive" = true
        AND story_specialty."deliveryAvailable" = true
    ), :storyDefaultRadiusKm)`;
  }

  private coordinate(
    value: unknown,
    minimum: number,
    maximum: number,
    field: string,
  ): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) {
      throw new BadRequestException(`${field} no es una coordenada valida.`);
    }
    return parsed;
  }

  private radius(value: unknown, fallback: number | null): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 500) {
      if (fallback !== null) return fallback;
      throw new BadRequestException(
        'La distancia maxima debe estar entre 0 y 500 km.',
      );
    }
    return parsed;
  }

  private hasValue(value: unknown): boolean {
    return value !== undefined && value !== null && value !== '';
  }
}
