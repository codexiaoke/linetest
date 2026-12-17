import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import {
  DEFAULT_SPEECH_RECOGNITION_SUMMARY,
  type AssetRecord,
  type RecognitionTranscript,
} from '@linetest/contracts';
import {
  fixtureComposition,
  testFfmpeg,
} from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { GlobalAnalysisCache } from '../analysis/asset-analysis-global-cache.js';
import type { AssetAnalysisServiceOptions } from '../analysis/asset-analysis-types.js';
import { AssetAnalysisService } from '../analysis/asset-analysis-service.js';
import * as composition from '../engine/shot-composition.js';
import { hashFileHandle, openRegisteredAssetForRead } from '../ingest/asset-ingest.js';

export function createAnalysisTestHarness() {
  const roots: string[] = [];
  const active: { abort: AbortController; service: AssetAnalysisService }[] = [];

  function rootDir(parent = tmpdir()) {
    const root = mkdtempSync(join(parent, 'lt-asset-analysis-'));
    roots.push(root);
    return root;
  }

  function record(path: string, id: string, kind: AssetRecord['kind']): AssetRecord {
    return {
      id,
      kind,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
      location: { kind: 'external', path },
      licenseStatus: 'unconfirmed',
    };
  }

  function setup(
    root: string,
    binary = testFfmpeg,
    globalCache?: GlobalAnalysisCache,
    describeVisual?: AssetAnalysisServiceOptions['describeVisual'],
  ) {
    const compose = vi
      .spyOn(composition, 'analyzeShotComposition')
      .mockImplementation(fixtureComposition);
    const directory = join(root, 'work');
    mkdirSync(directory, { recursive: true });
    const config = DEFAULT_SPEECH_RECOGNITION_SUMMARY();
    const transcript: RecognitionTranscript = {
      protocol: 'linetest-asr/1',
      engine: { name: '测试引擎', model: '测试模型' },
      segments: [{ text: '合成台词', startTick: 0, endTick: 60000, words: [] }],
    };
    const transcribe = vi.fn(async () => transcript);
    const changed = vi.fn();
    const waitForProxies = vi.fn(async () => {});
    const abort = new AbortController();
    const ffmpegPath = vi.fn(() => binary);
    const service = new AssetAnalysisService({
      directory,
      ...(globalCache && { globalCache }),
      ...(describeVisual && { describeVisual }),
      signal: abort.signal,
      ffmpegPath,
      mediaSession: {
        async verifyAssetIdentity(asset, _identity, signal) {
          const source = await openRegisteredAssetForRead(directory, asset);
          try {
            return (await hashFileHandle(source.handle, signal)) === asset.sha256
              ? 'verified'
              : 'mismatch';
          } finally {
            await source.handle.close();
          }
        },
      },
      recognition: { summary: () => config, transcribe },
      dictionary: () => [{ id: 'p', term: '术语', reading: '读音' }],
      waitForProxies,
      changed,
    });
    active.push({ service, abort });
    return {
      directory,
      config,
      abort,
      transcribe,
      changed,
      service,
      ffmpegPath,
      waitForProxies,
      compose,
    };
  }

  function cacheFile(dir: string, asset: AssetRecord) {
    return join(dir, '.linetest', 'analysis', asset.sha256.slice(0, 16), 'understanding.json');
  }

  function sharedFixture(volume?: string) {
    const configDir = rootDir(volume);
    const global = new GlobalAnalysisCache(configDir);
    return {
      global,
      configDir,
      directory: join(configDir, 'cache', 'analysis'),
      work: () => setup(rootDir(), testFfmpeg, global),
    };
  }

  async function cleanup() {
    for (const { abort, service } of active.splice(0)) {
      abort.abort();
      await service.settled();
    }
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  }

  return { rootDir, record, setup, cacheFile, sharedFixture, cleanup };
}
