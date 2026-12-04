/**
 * Stock providers such as Pixabay/Pexels do not license footage of
 * copyrighted characters. Detect those queries so the API can return an
 * explicit, helpful message instead of unrelated "random" clips.
 */

interface CharacterEntry {
  name: string;
  aliases: string[];
  suggestions: string[];
}

const CHARACTERS: CharacterEntry[] = [
  {
    name: 'Spider-Man',
    aliases: ['spiderman', 'spider man', 'peter parker'],
    suggestions: ['superhero costume', 'man in red suit', 'city rooftop hero'],
  },
  {
    name: 'Batman',
    aliases: ['bruce wayne'],
    suggestions: ['superhero costume', 'dark knight silhouette', 'city rooftop night'],
  },
  {
    name: 'Superman',
    aliases: ['clark kent'],
    suggestions: ['superhero costume', 'flying hero cape', 'hero silhouette sky'],
  },
  {
    name: 'Naruto',
    aliases: ['naruto uzumaki'],
    suggestions: ['ninja costume', 'anime cosplay', 'martial arts training'],
  },
  {
    name: 'Goku',
    aliases: ['dragon ball', 'dragonball'],
    suggestions: ['anime cosplay', 'martial arts fighter', 'spiky hair cosplay'],
  },
  {
    name: 'Mickey Mouse',
    aliases: ['mickey'],
    suggestions: ['cartoon mascot costume', 'theme park mascot', 'amusement park'],
  },
  {
    name: 'Elsa',
    aliases: ['frozen disney', 'anna frozen'],
    suggestions: ['ice queen costume', 'winter princess cosplay', 'snow castle'],
  },
  {
    name: 'Harry Potter',
    aliases: ['hogwarts', 'hermione'],
    suggestions: ['wizard costume', 'magic school', 'young wizard cosplay'],
  },
  {
    name: 'Iron Man',
    aliases: ['ironman', 'tony stark'],
    suggestions: ['robot costume', 'futuristic armor', 'tech suit cosplay'],
  },
  {
    name: 'Darth Vader',
    aliases: ['star wars', 'jedi', 'sith'],
    suggestions: ['space warrior costume', 'sci-fi soldier', 'futuristic armor'],
  },
  {
    name: 'Pikachu',
    aliases: ['pokemon', 'pokémon'],
    suggestions: ['yellow mascot costume', 'anime cosplay', 'cute mascot'],
  },
  {
    name: 'Ultraman',
    aliases: ['ultra man'],
    suggestions: ['giant hero costume', 'sci-fi hero suit', 'tokusatsu cosplay'],
  },
];

const normalise = (value: string): string =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export interface CharacterQueryResult {
  detected: boolean;
  character?: string;
  suggestions: string[];
}

export function detectCopyrightCharacter(query: string): CharacterQueryResult {
  const normalised = normalise(query);
  if (!normalised) return { detected: false, suggestions: [] };

  const padded = ` ${normalised} `;
  for (const entry of CHARACTERS) {
    const names = [normalise(entry.name), ...entry.aliases];
    for (const alias of names) {
      if (alias && padded.includes(` ${alias} `)) {
        return {
          detected: true,
          character: entry.name,
          suggestions: entry.suggestions,
        };
      }
    }
  }

  return { detected: false, suggestions: [] };
}
