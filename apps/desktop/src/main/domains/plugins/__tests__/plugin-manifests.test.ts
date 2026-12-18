import { describe, expect, it } from 'vitest';
import {
  SDK_API_VERSION,
  isCompatibleApiVersion,
  validatePluginManifest,
} from '@linetest/plugin-sdk';
import {
  BUILTIN_PLUGIN_MANIFESTS,
  COSMIC_SCIFI_PACK_PLUGIN_ID,
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  OPENAI_SPEECH_PLUGIN_ID,
  PEXELS_MEDIA_PLUGIN_ID,
  WIKIMEDIA_MEDIA_PLUGIN_ID,
  PluginHost,
} from '../index.js';

describe('内置插件声明式清单（dogfooding @linetest/plugin-sdk）', () => {
  it('全部内置插件均通过 PluginManifestSchema 与 SDK_API_VERSION 校验', () => {
    const host = new PluginHost();
    const manifests = host.manifests();
    expect(manifests).toBe(BUILTIN_PLUGIN_MANIFESTS);
    expect(manifests.map((m) => m.id)).toEqual([
      OPENAI_SPEECH_PLUGIN_ID,
      LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
      OPENAI_IMAGE_GEN_PLUGIN_ID,
      PEXELS_MEDIA_PLUGIN_ID,
      WIKIMEDIA_MEDIA_PLUGIN_ID,
      COSMIC_SCIFI_PACK_PLUGIN_ID,
    ]);
    for (const manifest of manifests) {
      expect(validatePluginManifest(manifest)).toEqual(manifest);
      expect(isCompatibleApiVersion(manifest.apiVersion, SDK_API_VERSION)).toBe(true);
    }
  });
});
