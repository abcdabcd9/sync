import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('S-1: cinema.tsx handleSkipIntro broadcasts FORCE_SYNC supported by useCinema', () => {
  const cinemaSource = readFileSync(new URL('../../src/app/cinema.tsx', import.meta.url), 'utf8');
  const start = cinemaSource.indexOf('const handleSkipIntro = useCallback');
  assert.ok(start > 0, 'handleSkipIntro must exist');
  const body = cinemaSource.slice(start, cinemaSource.indexOf('const handleSkipOutro', start));
  assert.match(body, /if \(syncActive\) emitCommand\('FORCE_SYNC', target\)/);
  assert.doesNotMatch(body, /emitCommand\('SEEK'/);
});

test('R3-05: cinema.tsx resolves real room members via useRoomMembers and passes to CinemaOrdinaryPlayer', () => {
  const cinemaSource = readFileSync(new URL('../../src/app/cinema.tsx', import.meta.url), 'utf8');
  assert.match(cinemaSource, /import \{ useRoomMembers \} from '\.\.\/hooks\/cinema\/useRoomMembers';/);
  assert.match(cinemaSource, /const roomMembers = useRoomMembers\(\{/);
  assert.match(cinemaSource, /roomMembers=\{roomMembers\}/);

  const hookSource = readFileSync(new URL('../../src/hooks/cinema/useRoomMembers.ts', import.meta.url), 'utf8');
  assert.match(hookSource, /\.from\('profiles'\)/);
  assert.match(hookSource, /isOwnerKeyCurrent\(ownerSnapshot\)/);
  assert.match(hookSource, /remoteState\.ownerKey === ownerKey && remoteState\.roomId === roomId/);
});

test('FloatingPlayer uses Liquid Glass primitives and dynamic window dimensions', () => {
  const source = readFileSync(new URL('../../src/components/FloatingPlayer.tsx', import.meta.url), 'utf8');
  assert.match(source, /useWindowDimensions/);
  assert.match(source, /GlassSurface/);
  assert.match(source, /SemanticIcon/);
  assert.doesNotMatch(source, /Dimensions\.get\('window'\)/);
});

test('Cinema Home uses freshly downloaded local SVG assets without temporary Figma URLs', () => {
  const assetsSource = readFileSync(new URL('../../src/components/cinema/cinemaHomeAssets.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(assetsSource, /figma\.com\/api\/mcp\/asset/);
  for (const file of ['hero-phone.svg', 'thumb-1.svg', 'thumb-2.svg', 'thumb-3.svg']) {
    const content = readFileSync(new URL(`../../assets/cinema-home/${file}`, import.meta.url), 'utf8');
    assert.ok(content.trim().startsWith('<svg') && content.length > 100, `${file} must be a non-empty SVG`);
  }
});
