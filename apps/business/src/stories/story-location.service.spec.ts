import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SelectQueryBuilder } from 'typeorm';
import { BusinessStory } from './entities/story.entity';
import { StoryLocationService } from './story-location.service';

describe('StoryLocationService', () => {
  const config = {
    get: jest.fn().mockReturnValue('12'),
  } as unknown as ConfigService;
  const service = new StoryLocationService(config);

  it('requires latitude and longitude together', () => {
    expect(() => service.parse({ latitude: -17.39 })).toThrow(
      BadRequestException,
    );
    expect(() => service.parse({ radiusKm: 5 })).toThrow(BadRequestException);
  });

  it('accepts coordinate aliases and an explicit maximum distance', () => {
    expect(
      service.parse({ lat: '-17.39', lng: '-66.16', radiusKm: '8' }),
    ).toEqual({
      latitude: -17.39,
      longitude: -66.16,
      maximumDistanceKm: 8,
    });
  });

  it('adds coverage and nearest-branch predicates in the same SQL query', () => {
    const queryBuilder = {
      setParameters: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
    };
    const qb = queryBuilder as unknown as SelectQueryBuilder<BusinessStory>;

    service.apply(
      qb,
      { latitude: -17.39, longitude: -66.16, maximumDistanceKm: null },
      false,
    );

    const conditions = queryBuilder.andWhere.mock.calls
      .map(([condition]) => String(condition))
      .join('\n');
    expect(queryBuilder.setParameters).toHaveBeenCalledWith({
      storyLatitude: -17.39,
      storyLongitude: -66.16,
      storyDefaultRadiusKm: 12,
    });
    expect(conditions).toContain('business_specialties');
    expect(conditions).toContain('candidate_story');
    expect(conditions).toContain('LIMIT 1');
  });

  it('honors an explicit branch without applying nearest-branch selection', () => {
    const queryBuilder = {
      setParameters: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
    };
    const qb = queryBuilder as unknown as SelectQueryBuilder<BusinessStory>;

    service.apply(
      qb,
      { latitude: -17.39, longitude: -66.16, maximumDistanceKm: 6 },
      true,
    );

    const conditions = queryBuilder.andWhere.mock.calls
      .map(([condition]) => String(condition))
      .join('\n');
    expect(conditions).not.toContain('candidate_story');
    expect(conditions).toContain(':storyMaximumDistanceKm');
  });

  it('calculates the response distance without another repository call', () => {
    expect(service.distanceKm(-17.39, -66.16, -17.39, -66.16)).toBe(0);
    expect(service.distanceKm(-17.39, -66.16, -17.4, -66.17)).toBeGreaterThan(
      0,
    );
  });
});
