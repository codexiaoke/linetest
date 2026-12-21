import { BGM_PRESET_CATALOG, type BgmPresetId } from '@linetest/contracts';

// 修改卡归档路径只保留 WAV 指纹，手动插入和素材去重也可能复用同一文件。
// 反查已发布的指纹，避免按可改名的标题猜测，或在每次读取大纲时重新合成整套音乐。
const digests: Record<BgmPresetId, string> = {
  cosmic_pad: 'a5ea681353e24bd8e1dae75660bf86b3695fcc5d31d54245fc0bfb47a73fe07b',
  tech_pulse: 'feb5319c72f4dcf86bcce978563192c673818cd23bc9a4348ebfee7f1c206067',
  minimal_focus: '98c4b36e71d95688791a738614d3151fa4a27b8c12be9526eb617f6f15bc03ca',
  documentary_bass: '51bb43ca2e9e25abd135cde809963047c490746fab4ac87127c94b713268c25d',
  coastal_breeze: 'd40ccebeb3162eee76ccf315e9e7a24622abc101af5490f498c540d103f4689f',
  sunset_lofi: 'ba51a32f6a57a63e285f8a9b2aaba5d222c9607ffe96a2dd2833e4a7fe08e006',
  ocean_ambience: '8e1a1326a09f7267047998d2cd127a17d2b4a38a053d6ab4486153179e931013',
  pulse_investigation: '4e6365ad2c8b2fcade280d1081f64e0637743a1c32b3e71eb6746fa5d6c9f374',
  editorial_groove: '4bd61a1dd205d94ea4a08117433afe93d3e0d2ecdb3dba6003560be2303b241b',
};

/** 只识别与内置合成结果逐字节相同的素材。 */
export function bgmPresetForDigest(sha256: string) {
  return BGM_PRESET_CATALOG.find(({ id }) => digests[id] === sha256);
}
