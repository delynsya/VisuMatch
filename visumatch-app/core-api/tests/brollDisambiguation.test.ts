import { describe, it, expect } from 'vitest';
import {
  detectGameTopic,
  getDisambiguation,
  matchesNegativeTerms,
} from '../src/services/queryDisambiguation.js';
import {
  assessBrollRelevance,
  assessGameTopicMatch,
  isRelevantBrollResult,
} from '../src/services/brollRelevance.js';

// Real tags of the Pixabay clip id 582 ("playing cards ... green screen") that
// was wrongly selected for a "minecraft" auto-generation.
const CARD_CLIP_TAGS = [
  'playing cards',
  'symbols',
  'greenscreen',
  'animation',
  'movement from left to right',
  'opening credits',
  'skat',
  'poker',
  'card game',
  'card values',
  'trumpf',
  'sting',
  'green-blue-screen-film',
  'green screen',
];

const GAMING_CLIP_TAGS = [
  'gamer',
  'video game',
  'gaming',
  'gameplay',
  'computer',
  'screen',
  'technology',
  'controller',
];

describe('Static disambiguation', () => {
  it('maps "game" to "video game" with card/casino negatives', () => {
    const result = getDisambiguation('game');
    expect(result.normalized).toBe('video game');
    expect(result.negatives).toEqual(
      expect.arrayContaining(['cards', 'poker', 'casino', 'dice', 'chess', 'board game', 'gambling']),
    );
    expect(result.isGameTopic).toBe(false);
  });

  it('detects a game-name topic and adds game negatives', () => {
    const result = getDisambiguation('Minecraft - chill building');
    expect(result.isGameTopic).toBe(true);
    expect(result.gameName).toBe('minecraft');
    expect(result.negatives).toEqual(expect.arrayContaining(['poker', 'casino', 'chess']));
    expect(detectGameTopic('fortnite montage')).toBe('fortnite');
  });

  it('matches negative terms as whole words', () => {
    expect(matchesNegativeTerms('playing cards, poker, green screen', ['poker'])).toBe(true);
    expect(matchesNegativeTerms('playing cards, poker, green screen', ['cards'])).toBe(true);
    expect(matchesNegativeTerms('card game, poker', ['card'])).toBe(true);
    expect(matchesNegativeTerms('video game gameplay', ['card', 'poker'])).toBe(false);
  });
});

describe('Stricter relevance (clip 582 regression)', () => {
  it('rejects the card/green-screen clip for a gaming query via negatives', () => {
    const { negatives } = getDisambiguation('game');
    const assessment = assessBrollRelevance(
      'playing video game on computer screen',
      { tags: CARD_CLIP_TAGS },
      { negatives },
    );
    expect(assessment.relevant).toBe(false);
    expect(assessment.matchType).toBe('none');
  });

  it('still accepts a genuine gaming clip for the same query', () => {
    const { negatives } = getDisambiguation('game');
    const assessment = assessBrollRelevance(
      'playing video game on computer screen',
      { tags: GAMING_CLIP_TAGS },
      { negatives },
    );
    expect(assessment.relevant).toBe(true);
    expect(assessment.matchType).toBe('direct');
  });

  it('requires two core matches for a multi-word query', () => {
    expect(isRelevantBrollResult('city night', { tags: ['city', 'street'] })).toBe(false);
    // B4: "man" is generic now, so the subject must be concrete ("cyclist").
    expect(
      isRelevantBrollResult('cyclist walking downtown', {
        tags: ['cyclist', 'walking', 'street'],
      }),
    ).toBe(true);
    expect(
      isRelevantBrollResult('cyclist walking downtown', {
        tags: ['man', 'walking', 'street'],
      }),
    ).toBe(false);
  });

  it('does not let generic words alone make a result relevant', () => {
    // "playing" and "screen" are generic; without "game" the clip is unrelated.
    expect(
      isRelevantBrollResult('playing screen computer', { tags: ['playing cards', 'screen'] }),
    ).toBe(false);
  });
});

describe('Game-topic tiering', () => {
  it('marks a clip that names the game as direct', () => {
    const result = assessGameTopicMatch('minecraft', {
      tags: ['panda', 'minecraft', 'block', 'game', 'pixel'],
    });
    expect(result.matchType).toBe('direct');
  });

  it('marks gameplay/voxel themes as metaphor (tema terdekat)', () => {
    const result = assessGameTopicMatch('minecraft', {
      tags: ['voxel', 'video game', 'block', 'pixel', 'sandbox'],
    });
    expect(result.matchType).toBe('metaphor');
  });

  it('rejects unrelated metaphors such as wooden toy blocks and sunsets', () => {
    expect(
      assessGameTopicMatch('minecraft', {
        tags: ['block', 'cube', 'brick', 'construction', 'business'],
      }).matchType,
    ).toBe('none');
    expect(
      assessGameTopicMatch('minecraft', { tags: ['sunset', 'nature', 'sky', 'dubai'] }).matchType,
    ).toBe('none');
  });

  it('rejects the card clip for the game topic via negatives', () => {
    const { negatives } = getDisambiguation('minecraft');
    expect(assessGameTopicMatch('minecraft', { tags: CARD_CLIP_TAGS }, negatives).matchType).toBe(
      'none',
    );
  });
});
