import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMove, createGame, forfeitGame, legalMoves } from '../src/engine/game';
import { LANGUAGES, browserLanguage, joinList, resolveLanguage, setTestLocale, t, type LangCode, type TranslationTable } from '../src/i18n';
import { formatEndExplanation, formatLogEvent } from '../src/i18n/format';
import { MAPS } from '../src/maps';
import { PALETTES } from '../src/maps/palettes';
import { wrapName } from '../src/ui/schematic';
import { OPPONENT_KINDS, THEMES } from '../src/ui/setupUrl';

const ROOT = path.resolve(__dirname, '..');
// Every file that can show text, so a new view can't be missed.
const SOURCE_FILES = [
  'src/main.ts',
  'src/i18n/index.ts',
  'src/i18n/format.ts',
  ...fs.readdirSync(path.join(ROOT, 'src/ui')).filter((f) => f.endsWith('.ts')).map((f) => `src/ui/${f}`),
];

function collectExpectedKeys(): Set<string> {
  const keys = new Set<string>();
  for (const rel of SOURCE_FILES) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of src.matchAll(/\bt\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g)) {
      const raw = (m[1] ?? m[2]).replace(/\\(.)/g, '$1');
      keys.add(raw);
    }
  }
  for (const m of MAPS) {
    keys.add(m.name);
    if (m.shortName) keys.add(m.shortName);
    keys.add(m.offshore.name);
    for (const fac of m.factions) keys.add(fac.name);
  }
  for (const p of PALETTES) keys.add(p.label);
  for (const th of THEMES) keys.add(th.label);
  for (const o of OPPONENT_KINDS) keys.add(o.label);
  return keys;
}

const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

describe('i18n', () => {
  afterEach(() => {
    setTestLocale('en', null);
  });

  it('supports all 14 Chill Flight languages', () => {
    expect(LANGUAGES).toEqual([
      'en',
      'zh-CN',
      'zh-TW',
      'ja',
      'ko',
      'es',
      'pt-BR',
      'de',
      'fr',
      'it',
      'pl',
      'tr',
      'uk',
      'id',
    ]);
  });

  it('resolves browser and URL language codes accurately', () => {
    expect(resolveLanguage('en-US')).toBe('en');
    expect(resolveLanguage('zh-TW')).toBe('zh-TW');
    expect(resolveLanguage('zh-HK')).toBe('zh-TW');
    expect(resolveLanguage('zh-Hant')).toBe('zh-TW');
    expect(resolveLanguage('zh-CN')).toBe('zh-CN');
    expect(resolveLanguage('zh')).toBe('zh-CN');
    expect(resolveLanguage('pt')).toBe('pt-BR');
    expect(resolveLanguage('pt-PT')).toBe('pt-BR');
    expect(resolveLanguage('ua')).toBe('uk');
    expect(resolveLanguage('in')).toBe('id');
    expect(resolveLanguage('es-MX')).toBe('es');
    expect(resolveLanguage('fr-CA')).toBe('fr');
    expect(resolveLanguage('xx')).toBeNull();
    expect(browserLanguage(['xx-YY', 'ja-JP', 'en-US'])).toBe('ja');
    expect(browserLanguage(['xx-YY'])).toBe('en');
  });

  it('wraps space-less CJK region names cleanly into two lines', () => {
    expect(wrapName('ロングアイランド', 5)).toEqual(['ロングア', 'イランド']);
    expect(wrapName('東京', 5)).toEqual(['東京']);
  });

  const expected = collectExpectedKeys();
  const nonEn = LANGUAGES.filter((l): l is Exclude<LangCode, 'en'> => l !== 'en');

  for (const lang of nonEn) {
    it(`has 100% key coverage, exact placeholders, and clean formatting for ${lang}`, async () => {
      const mod = (await import(`../src/i18n/locales/${lang}.ts`)) as { default: TranslationTable };
      const table = mod.default;

      const missing: string[] = [];
      const badPlaceholders: string[] = [];
      const empty: string[] = [];

      for (const key of expected) {
        if (!(key in table)) {
          missing.push(key);
          continue;
        }
        const val = table[key];
        if (!val || !val.trim()) empty.push(key);
        if (placeholders(key).join(',') !== placeholders(val).join(',')) {
          badPlaceholders.push(`${key} => ${val}`);
        }
      }
      const unused = Object.keys(table).filter((k) => !expected.has(k));

      expect(missing, `Missing keys in ${lang}`).toEqual([]);
      expect(unused, `Unused keys in ${lang}`).toEqual([]);
      expect(empty, `Empty translations in ${lang}`).toEqual([]);
      expect(badPlaceholders, `Mismatched placeholders in ${lang}`).toEqual([]);

      // Smoke-test live formatting of game logs, joinList, and end explanations.
      setTestLocale(lang, table);
      expect(joinList(['A', 'B', 'C'])).not.toContain('{');
      let s = createGame(MAPS[0], {
        players: [
          { name: 'You', bot: null },
          { name: 'Bot 1', bot: 'normal' },
          { name: 'Bot 2', bot: 'normal' },
        ],
        seed: 7,
      });
      for (let step = 0; step < 60 && !s.end; step++) {
        const moves = legalMoves(s);
        s = applyMove(s, moves[step % moves.length]);
      }
      expect(s.events?.length).toBe(s.log.length);
      for (const ev of s.events ?? []) {
        const line = formatLogEvent(s, ev);
        expect(line.length).toBeGreaterThan(0);
        expect(line).not.toMatch(/\{\w+\}/);
      }
      expect(formatEndExplanation(forfeitGame({ ...s, end: null }, 0))[0]).not.toMatch(/\{\w+\}/);
      if (s.end) {
        for (const line of formatEndExplanation(s)) {
          expect(line.length).toBeGreaterThan(0);
          expect(line).not.toMatch(/\{\w+\}/);
        }
      }
      expect(t('King of {map}', { map: t(MAPS[0].name) })).not.toMatch(/\{\w+\}/);
    });
  }
});
